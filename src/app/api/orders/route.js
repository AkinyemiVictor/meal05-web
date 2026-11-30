import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSupabaseRouteClient } from "@/lib/supabase/route-client";
import { getSupabaseAdminClient } from "@/lib/supabase/server-client";
import { checkRateLimit, applyRateLimitHeaders } from "@/lib/api/rate-limit";
import { withNoStore } from "@/lib/api/no-store";
import { getOriginTrustContext, getVerifiedBearerUser } from "@/lib/api/request-origin";
import { logAdminError, logAdminEvent } from "@/lib/api/log";
import {
  buildOrderRequestFingerprint,
  checkExistingOrderIdempotency,
  completeOrderIdempotencyKey,
  normalizeIdempotencyKey,
  releaseOrderIdempotencyKey,
  reserveOrderIdempotencyKey,
} from "@/lib/api/order-idempotency";
import { sendAdminOrderAlertEmail, sendOrderConfirmationEmail } from "@/lib/notify";
import { resolveProductImage } from "@/lib/product-image";
import { applyPromoToOrderSummary, computeOrderSummary } from "@/lib/order-pricing";
import {
  MAX_FIRST_ORDER_DELIVERY_CREDIT,
  getDeliverySummaryConfig,
  getFirstOrderDeliveryPricing,
} from "@/lib/delivery-settings";
import { loadDeliverySettings } from "@/lib/delivery-settings-server";
import { isMissingPromoCodeSchemaError, validatePromoCode } from "@/lib/promo-codes";
import { insertOrderStatusHistory } from "@/lib/order-status-history";
import { loadMarketCatalog } from "@/lib/market-catalog-server";
import { toCategorySlug } from "@/lib/categories-server";
import { normalizeProviderCode, requireUsableProvider } from "@/lib/payments/provider-settings";
import { expireManualPaymentIfNeeded } from "@/lib/payments/manual-payment-server";
import { loadWalletSettings } from "@/lib/wallet/server";
import { decimalPlaces, formatQuantity, roundQuantity, validateVariantQuantity } from "@/lib/purchase-quantities";
import { calculateOrderCapacity } from "@/lib/order-capacity";
import { loadPublicOrderSettings } from "@/lib/order-settings";
import { normalizeAvailabilityMode, normalizeSelectionMode, normalizeSizePreference, SELECTION_MODE_FLEXIBLE } from "@/lib/commerce-options";
import { getTagBatchVariant, PROCUREMENT_TAG, normalizeProcurementMode } from "@/lib/tag-buy";
import { loadTagBatch } from "@/lib/tag-buy-server";
import { calculateAccessibilitySurcharge, calculateDistanceBandDeliveryFee } from "@/lib/delivery-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowedMethodsHeader = { Allow: "GET, POST" };
  const tooManyRequests = (rl) => applyRateLimitHeaders(NextResponse.json({ error: "Too many requests" }, { status: 429 }), rl);
const reconciliationResponse = (body, status, rl) =>
  applyRateLimitHeaders(withNoStore(NextResponse.json(body, { status })), rl);
const ORDER_SELECT_CANDIDATES = [
  "id, total, subtotal, packaging_fee, handling_fee, delivery_fee, accessibility_surcharge, item_discount, delivery_discount, discount_total, promo_code, promo_description, status, payment_status, procurement_mode, tag_acknowledged_at, delivery_slot, delivery_address, delivery_house_number, delivery_street, delivery_landmark, delivery_address_label, delivery_contact_name, delivery_contact_phone, delivery_contact_email, delivery_city, fulfillment_type, pickup_location_id, delivery_latitude, delivery_longitude, delivery_zone_id, delivery_zone_name, delivery_partner_id, partner_cost, delivery_subsidy, created_at",
  "id, total, subtotal, packaging_fee, handling_fee, delivery_fee, item_discount, delivery_discount, discount_total, promo_code, promo_description, status, payment_status, delivery_slot, delivery_address, delivery_house_number, delivery_street, delivery_landmark, delivery_address_label, delivery_contact_name, delivery_contact_phone, fulfillment_type, pickup_location_id, delivery_latitude, delivery_longitude, delivery_zone_id, delivery_zone_name, delivery_partner_id, partner_cost, delivery_subsidy, created_at",
  "id, total, subtotal, packaging_fee, delivery_fee, item_discount, delivery_discount, discount_total, promo_code, promo_description, status, payment_status, delivery_slot, delivery_address, delivery_house_number, delivery_street, delivery_landmark, delivery_address_label, delivery_contact_name, delivery_contact_phone, fulfillment_type, pickup_location_id, delivery_latitude, delivery_longitude, delivery_zone_id, delivery_zone_name, delivery_partner_id, partner_cost, delivery_subsidy, created_at",
  "id, total, subtotal, delivery_fee, item_discount, delivery_discount, discount_total, promo_code, promo_description, status, payment_status, delivery_slot, delivery_address, delivery_house_number, delivery_street, delivery_landmark, delivery_address_label, delivery_contact_name, delivery_contact_phone, fulfillment_type, pickup_location_id, delivery_latitude, delivery_longitude, delivery_zone_id, delivery_zone_name, delivery_partner_id, partner_cost, delivery_subsidy, created_at",
];
const isUnknownColumnError = (message) => {
  const errorText = String(message || "");
  return (
    /schema cache/i.test(errorText) ||
    /column .* does not exist/i.test(errorText) ||
    /could not find the .* column/i.test(errorText) ||
    /relation .* does not exist/i.test(errorText)
  );
};

const replayIdempotentResponse = (body, status, rl) => {
  const response = applyRateLimitHeaders(NextResponse.json(body, { status }), rl);
  response.headers.set("Idempotency-Replayed", "true");
  return response;
};

const normalizeNigerianPhone = (value) => {
  const compact = String(value || "").replace(/[\s()-]/g, "");

  if (/^0[789][01]\d{8}$/.test(compact)) {
    return `+234${compact.slice(1)}`;
  }

  if (/^\+234[789][01]\d{8}$/.test(compact)) {
    return compact;
  }

  if (/^234[789][01]\d{8}$/.test(compact)) {
    return `+${compact}`;
  }

  return null;
};

export async function POST(request) {
  let rl = await checkRateLimit({ request, id: "orders:create:ip", limit: 30, windowMs: 60_000 });
  if (!rl.allowed) return tooManyRequests(rl);
  const admin = getSupabaseAdminClient();
  const originTrust = await getOriginTrustContext(request, admin);
  if (!originTrust.trusted) {
    return applyRateLimitHeaders(NextResponse.json({ error: "Forbidden origin" }, { status: 403 }), rl);
  }

  const auth = getSupabaseRouteClient(await cookies());
  const { data: { user: cookieUser }, error: authErr } = await auth.auth.getUser();
  let user = originTrust.bearerUser || cookieUser || null;
  if (authErr && !user) return applyRateLimitHeaders(NextResponse.json({ error: authErr.message }, { status: 401 }), rl);
  if (!user) return applyRateLimitHeaders(NextResponse.json({ error: "Not authenticated" }, { status: 401 }), rl);

  const idempotencyHeader = request.headers.get("Idempotency-Key") || request.headers.get("idempotency-key") || "";
  const idempotencyKeyResult = normalizeIdempotencyKey(idempotencyHeader);
  if (idempotencyKeyResult?.error) {
    return applyRateLimitHeaders(NextResponse.json({ error: idempotencyKeyResult.error }, { status: 400 }), rl);
  }
  const idempotencyKey = idempotencyKeyResult?.key || null;

  const userRl = await checkRateLimit({
    request,
    id: `orders:create:user:${user.id}`,
    limit: 8,
    windowMs: 60_000,
  });
  if (!userRl.allowed) return tooManyRequests(userRl);
  rl = userRl;

  let payload;
  try {
    payload = await request.json();
  } catch {
    return applyRateLimitHeaders(NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 }), rl);
  }

  const schema = z.object({
    deliveryAddress: z.string().max(500).optional().default(""),
    deliveryHouseNumber: z.string().trim().max(80).optional().default(""),
    deliveryStreet: z.string().trim().max(500).optional().default(""),
    deliveryLandmark: z.string().trim().max(300).optional().default(""),
    deliveryAddressLabel: z.string().trim().max(40).optional().default("Home"),
    deliveryContactName: z.string().trim().max(120).optional().default(""),
    deliveryContactPhone: z.string().trim().max(30).optional().default(""),
    deliveryContactEmail: z.union([z.literal(""), z.string().trim().email().max(254)]).optional().default(""),
    deliveryCity: z.string().trim().max(120).optional().default(""),
    deliverySlot: z.enum(["delivery-24-hours", "delivery-48-hours"]).default("delivery-24-hours"),
    deliveryLatitude: z.number().finite().min(-90).max(90).optional(),
    deliveryLongitude: z.number().finite().min(-180).max(180).optional(),
    fulfillmentType: z.enum(["delivery", "pickup"]).default("delivery"),
    deliveryPartnerId: z.string().uuid().optional(),
    pickupLocationId: z.coerce.number().int().positive().optional(),
    note: z.string().max(500).optional(),
    paymentMethod: z.string().max(64).optional().default("opay_transfer"),
    preview: z.boolean().optional().default(false),
    promo_code: z.string().trim().max(64).optional(),
    tagAcknowledged: z.boolean().optional().default(false),
    accessibilitySurchargeRequested: z.boolean().optional().default(false),
    items: z
      .array(
        z.object({
          product_id: z.union([z.string(), z.number()]).optional(),
          variant_id: z.union([z.string(), z.number()]).optional(),
          quantity: z
            .number()
            .finite()
            .positive()
            .max(9999)
            .refine((value) => decimalPlaces(value) <= 3, "Quantity may use no more than three decimal places")
            .optional(),
          unit_price_at_add: z.number().nonnegative().optional(),
          variant_name: z.string().max(200).optional(),
          product_name: z.string().max(200).optional(),
        })
      )
      .optional(),
  });
  const parsed = schema.safeParse(payload || {});
  if (!parsed.success) {
    return applyRateLimitHeaders(NextResponse.json({ error: "Validation failed", issues: parsed.error.issues }, { status: 400 }), rl);
  }

  const normalizedContactPhone = normalizeNigerianPhone(parsed.data.deliveryContactPhone);
  if (!normalizedContactPhone) {
    return applyRateLimitHeaders(NextResponse.json({ error: "Enter a valid Nigerian phone number." }, { status: 400 }), rl);
  }
  parsed.data.deliveryContactPhone = normalizedContactPhone;

  const isPreview = parsed.data.preview === true;
  const idempotencyFingerprint = idempotencyKey && !isPreview ? buildOrderRequestFingerprint(parsed.data) : null;
  if (idempotencyKey && !isPreview) {
    const existingIdempotency = await checkExistingOrderIdempotency(admin, {
      userId: user.id,
      key: idempotencyKey,
      fingerprint: idempotencyFingerprint,
    });
    if (existingIdempotency.kind === "replay") {
      return replayIdempotentResponse(existingIdempotency.body, existingIdempotency.status, rl);
    }
    if (existingIdempotency.kind === "conflict" || existingIdempotency.kind === "processing") {
      return applyRateLimitHeaders(NextResponse.json(existingIdempotency.body, { status: existingIdempotency.status }), rl);
    }
  } else if (!isPreview) {
    await logAdminEvent({
      route: "/api/orders",
      stage: "missing_idempotency_key",
      user_id: user.id,
    });
  }

  const parseAvailableStock = (row) => {
    if (!row) return undefined;
    const availableStock = Number(row.stock_count);
    if (Number.isFinite(availableStock)) {
      return Math.max(0, availableStock);
    }
    return undefined; // unknown/undocumented treated as unavailable
  };

  const normalizePayloadCartItems = (rawItems) => {
    if (!Array.isArray(rawItems)) return [];
    return rawItems
      .map((item, index) => {
        if (!item || typeof item !== "object") return null;
        const productId = item.product_id ?? item.productId ?? null;
        const variantId = item.variant_id ?? item.variantId ?? null;
        const qtyRaw = Number(item.quantity);
        const quantity = Number.isFinite(qtyRaw) && qtyRaw > 0 ? roundQuantity(qtyRaw) : 1;
        if (productId == null && variantId == null) return null;
        return {
          id: item.id ?? `payload-${index + 1}`,
          product_id: productId != null ? String(productId) : null,
          variant_id: variantId != null ? String(variantId) : null,
          quantity,
          unit_price_at_add:
            item.unit_price_at_add != null && Number.isFinite(Number(item.unit_price_at_add))
              ? Number(item.unit_price_at_add)
              : null,
          variant_name: item.variant_name || item.variantName || null,
          product_name: item.product_name || item.productName || null,
        };
      })
      .filter(Boolean);
  };

  // 1) Fetch cart items with schema fallbacks
  const cartSelectCandidates = [
    {
      select: "id, product_id, variant_id, quantity, unit_price_at_add, variant_name, product_name, size_preference, procurement_mode, tag_batch_id, tag_price_at_add",
      hasVariant: true,
    },
    {
      select: "id, product_id, variant_id, quantity, unit_price_at_add, product_name",
      hasVariant: true,
    },
    {
      select: "id, product_id, variant_id, quantity, unit_price_at_add",
      hasVariant: true,
    },
    {
      select: "id, product_id, quantity, unit_price_at_add, product_name",
      hasVariant: false,
    },
    {
      select: "id, product_id, quantity, unit_price_at_add",
      hasVariant: false,
    },
    {
      select: "id, product_id, quantity, product_name",
      hasVariant: false,
    },
    {
      select: "id, product_id, quantity",
      hasVariant: false,
    },
  ];
  const payloadCartItems = normalizePayloadCartItems(parsed.data.items);
  let cart = [];
  let cartErr = null;
  for (const candidate of cartSelectCandidates) {
    const result = await admin.from("cart_items").select(candidate.select).eq("user_id", user.id);
    if (!result.error) {
      cart = Array.isArray(result.data) ? result.data : [];
      cartErr = null;
      break;
    }
    cartErr = result.error;
    if (isUnknownColumnError(result.error.message)) continue;
    break;
  }
  if (cartErr) return applyRateLimitHeaders(NextResponse.json({ error: cartErr.message }, { status: 400 }), rl);
  if (cart.length === 0) {
    return applyRateLimitHeaders(NextResponse.json({ error: "Cart is empty" }, { status: 400 }), rl);
  }

  if (payloadCartItems.length) {
    const submittedQuantities = new Map(
      payloadCartItems.map((item) => [String(item.variant_id || ""), roundQuantity(item.quantity)])
    );
    const serverQuantities = new Map(
      cart.map((item) => [String(item.variant_id || ""), roundQuantity(item.quantity)])
    );
    const cartMatches = submittedQuantities.size === serverQuantities.size
      && [...serverQuantities].every(([variantId, quantity]) => submittedQuantities.get(variantId) === quantity);
    if (!cartMatches) {
      return applyRateLimitHeaders(
        NextResponse.json(
          {
            error: "Your cart changed. Review it before continuing to payment.",
            code: "CART_CHANGED",
            cartChanged: true,
            cart,
          },
          { status: 409 }
        ),
        rl
      );
    }
  }

  const cartModes = new Set(cart.map((item) => normalizeProcurementMode(item?.procurement_mode)));
  if (cartModes.size !== 1) {
    return applyRateLimitHeaders(NextResponse.json({ error: "Standard and Tag Buy items require separate checkouts.", code: "PROCUREMENT_MODE_CONFLICT" }, { status: 409 }), rl);
  }
  const procurementMode = [...cartModes][0] || "standard";
  const tagBatchIds = [...new Set(cart.map((item) => String(item?.tag_batch_id || "").trim()).filter(Boolean))];
  if (procurementMode === PROCUREMENT_TAG && (!parsed.data.tagAcknowledged || tagBatchIds.length !== 1 || !idempotencyKey)) {
    return applyRateLimitHeaders(NextResponse.json({
      error: !parsed.data.tagAcknowledged
        ? "Confirm the Tag Buy timing and failure policy before checkout."
        : "This Tag Buy cart is invalid. Refresh your cart and try again.",
      code: "TAG_ACKNOWLEDGEMENT_REQUIRED",
    }, { status: 409 }), rl);
  }
  if (procurementMode !== PROCUREMENT_TAG && tagBatchIds.length) {
    return applyRateLimitHeaders(NextResponse.json({ error: "Standard cart contains invalid Tag Buy metadata.", code: "PROCUREMENT_MODE_CONFLICT" }, { status: 409 }), rl);
  }

  const tagBatch = procurementMode === PROCUREMENT_TAG
    ? await loadTagBatch(tagBatchIds[0], { adminClient: admin, requireOpen: true })
    : null;
  if (procurementMode === PROCUREMENT_TAG && !tagBatch) {
    return applyRateLimitHeaders(NextResponse.json({ error: "This Tag Buy has closed or reached capacity.", code: "TAG_BATCH_CLOSED" }, { status: 409 }), rl);
  }

  const catalog = await loadMarketCatalog(admin);

  const productIds = Array.from(
    new Set(
      cart
        .map((row) => row?.product_id)
        .filter((id) => id != null)
        .map((id) => String(id))
    )
  );
  const payloadVariantIds = Array.from(
    new Set(
      cart
        .map((row) => row?.variant_id)
        .filter((id) => id != null)
        .map((id) => String(id))
    )
  );
  const hasMissingVariantIds = cart.some((row) => row?.variant_id == null);
  let productNameIndex = new Map();
  let productMetaIndex = new Map();
  let eligibleProductIds = new Set();
  let variantRows = [];
  if (payloadVariantIds.length || productIds.length) {
    const query = !hasMissingVariantIds && payloadVariantIds.length
      ? admin
          .from("product_variants")
          .select("id, product_id, name, price, unit, stock_count, is_default, is_active, market_id, currency_code, purchase_mode, min_quantity, max_quantity, step_quantity, base_unit, base_quantity, weight_min, weight_max, weight_unit, volume_min, volume_max, volume_unit, option_role, availability_mode, inventory_tracking_mode")
          .in("id", payloadVariantIds)
      : admin
          .from("product_variants")
          .select("id, product_id, name, price, unit, stock_count, is_default, is_active, market_id, currency_code, purchase_mode, min_quantity, max_quantity, step_quantity, base_unit, base_quantity, weight_min, weight_max, weight_unit, volume_min, volume_max, volume_unit, option_role, availability_mode, inventory_tracking_mode")
          .in("product_id", productIds);
    const result = await query.eq("market_id", catalog.market.id);
    if (result.error) {
      return applyRateLimitHeaders(NextResponse.json({ error: result.error.message }, { status: 400 }), rl);
    }
    variantRows = Array.isArray(result.data) ? result.data : [];
  }

  const resolvedProductIds = Array.from(
    new Set([...productIds, ...variantRows.map((row) => String(row.product_id)).filter(Boolean)])
  );
  if (resolvedProductIds.length) {
    const [productResult, eligibilityResult] = await Promise.all([
      admin
        .from("products")
        .select("id, name, category_id, selection_model, main_image_url")
        .in("id", resolvedProductIds),
      admin
        .from("product_card_catalog")
        .select("product_id")
        .eq("market_id", catalog.market.id)
        .in("product_id", resolvedProductIds),
    ]);
    if (productResult.error || eligibilityResult.error) {
      return applyRateLimitHeaders(
        NextResponse.json(
          { error: productResult.error?.message || eligibilityResult.error?.message || "Unable to validate products" },
          { status: 400 }
        ),
        rl
      );
    }
    const productRows = productResult.data;
    eligibleProductIds = new Set(
      (Array.isArray(eligibilityResult.data) ? eligibilityResult.data : [])
        .map((row) => String(row.product_id))
    );
    const categoryIds = Array.from(
      new Set(
        (Array.isArray(productRows) ? productRows : [])
          .map((row) => row?.category_id)
          .filter((id) => id != null)
      )
    );
    let categoryMetaIndex = new Map();
    if (categoryIds.length) {
      const { data: categoryRows } = await admin
        .from("product_categories")
        .select("id, name, slug")
        .in("id", categoryIds);
      categoryMetaIndex = new Map(
        (Array.isArray(categoryRows) ? categoryRows : []).map((row) => {
          const categoryName = String(row?.name || "").trim();
          return [
            String(row.id),
            {
              category: categoryName,
              categorySlug: toCategorySlug(row?.slug || categoryName),
            },
          ];
        })
      );
    }
    productNameIndex = new Map(
      (Array.isArray(productRows) ? productRows : []).map((row) => {
        const listing = catalog.listings.get(String(row.id));
        return [String(row.id), listing?.local_name || row?.name || ""];
      })
    );
    productMetaIndex = new Map(
      (Array.isArray(productRows) ? productRows : []).map((row) => [
        String(row.id),
        {
          categoryId: row?.category_id ?? null,
          selectionModel: normalizeSelectionMode(row?.selection_model),
          imageUrl: String(row?.main_image_url || "").trim(),
          ...(categoryMetaIndex.get(String(row?.category_id ?? "")) || {}),
        },
      ])
    );
  }
  const variantIndex = new Map(variantRows.map((row) => [String(row.id), row]));
  const variantsByProduct = new Map();
  variantRows.forEach((row) => {
    const productId = row?.product_id;
    if (productId == null) return;
    const key = String(productId);
    if (!variantsByProduct.has(key)) variantsByProduct.set(key, []);
    variantsByProduct.get(key).push(row);
  });
  const pickPreferredVariant = (rows = []) => {
    if (!Array.isArray(rows) || !rows.length) return null;
    const defaults = rows.filter((row) => row?.is_default === true);
    if (defaults.length) return defaults[0];
    const priced = rows
      .filter((row) => Number.isFinite(Number(row?.price)))
      .sort((a, b) => Number(a.price) - Number(b.price));
    if (priced.length) return priced[0];
    return rows[0] || null;
  };
  const preferredVariantByProduct = new Map();
  variantsByProduct.forEach((rows, productId) => {
    const preferred = pickPreferredVariant(rows);
    if (preferred) preferredVariantByProduct.set(String(productId), preferred);
  });
  const resolveCartVariant = (row) => {
    const variantId = row?.variant_id != null ? String(row.variant_id) : "";
    if (variantId && variantIndex.has(variantId)) return variantIndex.get(variantId);
    const productId = row?.product_id != null ? String(row.product_id) : "";
    if (productId && preferredVariantByProduct.has(productId)) return preferredVariantByProduct.get(productId);
    return null;
  };

  const resolveCartItemName = (row) => {
    const productId = row?.product_id != null ? String(row.product_id) : "";
    const variant = resolveCartVariant(row);
    return variant?.name || productNameIndex.get(String(variant?.product_id ?? productId)) || "";
  };
  const resolveCartProductDisplayName = (row) => {
    const productId = row?.product_id != null ? String(row.product_id) : "";
    const variant = resolveCartVariant(row);
    return (
      String(row?.product_name || row?.productName || "").trim() ||
      productNameIndex.get(String(variant?.product_id ?? productId)) ||
      resolveCartItemName(row) ||
      "this item"
    );
  };
  const cartVariantNames = new Map();
  const cartProductNames = new Map();
  cart.forEach((row) => {
    const variant = resolveCartVariant(row);
    const variantId = variant?.id;
    const productId = row?.product_id;
    const name = resolveCartItemName(row);
    if (variantId != null && name && !cartVariantNames.has(String(variantId))) {
      cartVariantNames.set(String(variantId), name);
    }
    const productName = (variant?.product_id != null ? productNameIndex.get(String(variant.product_id)) : "") || name;
    if (productId != null && productName && !cartProductNames.has(String(productId))) {
      cartProductNames.set(String(productId), productName);
    }
  });

  // 1b) Aggregate quantities per variant for stock validation
  const variantQuantities = new Map();
  const issues = [];
  cart.forEach((row) => {
      const qty = Number(row?.quantity) || 0;
      if (qty <= 0) {
        issues.push({ message: "Cart contains an invalid quantity" });
        return;
      }
      const variant = resolveCartVariant(row);
      const variantId = variant?.id != null ? String(variant.id) : "";
      if (!variantId) {
        issues.push({ variantId: row?.variant_id ?? null, message: "Product option is unavailable in this market" });
        return;
      }
      const suppliedProductId = row?.product_id != null ? String(row.product_id) : "";
      if (suppliedProductId && suppliedProductId !== String(variant.product_id)) {
        issues.push({ variantId, productId: suppliedProductId, message: "Product and variant do not match" });
        return;
      }
      if (!catalog.listings.has(String(variant.product_id))) {
        issues.push({ variantId, productId: variant.product_id, message: "Product is not listed in this market" });
        return;
      }
      if (!eligibleProductIds.has(String(variant.product_id))) {
        issues.push({ variantId, productId: variant.product_id, message: "Product is currently unavailable" });
        return;
      }
      if (variant.is_active === false || variant.currency_code !== catalog.market.currencyCode) {
        issues.push({ variantId, productId: variant.product_id, message: "Product option is unavailable in this market" });
        return;
      }
      const availabilityMode = normalizeAvailabilityMode(variant.availability_mode);
      const tagMember = procurementMode === PROCUREMENT_TAG
        ? getTagBatchVariant(tagBatch, variant.id)
        : null;
      if (procurementMode === PROCUREMENT_TAG && (
        String(row?.tag_batch_id || "") !== tagBatch.id ||
        !tagMember ||
        String(variant.product_id) !== tagBatch.productId
      )) {
        issues.push({ variantId, productId: variant.product_id, message: "Tag Buy no longer matches this product option", code: "TAG_BATCH_CHANGED" });
        return;
      }
      if (availabilityMode === "request") {
        issues.push({
          variantId,
          productId: variant.product_id,
          product: resolveCartProductDisplayName(row),
          message: "Availability confirmation is required before payment",
          code: "AVAILABILITY_CONFIRMATION_REQUIRED",
        });
        return;
      }
      if (availabilityMode === "unavailable") {
        issues.push({ variantId, productId: variant.product_id, message: "Product option is unavailable" });
        return;
      }
      const productMeta = productMetaIndex.get(String(variant.product_id));
      const preference = normalizeSizePreference(row?.size_preference, productMeta?.selectionModel);
      if (productMeta?.selectionModel === SELECTION_MODE_FLEXIBLE && !preference) {
        issues.push({ variantId, productId: variant.product_id, message: "Choose a valid size preference" });
        return;
      }
      if (productMeta?.selectionModel !== SELECTION_MODE_FLEXIBLE && row?.size_preference != null) {
        issues.push({ variantId, productId: variant.product_id, message: "This product does not accept a size preference" });
        return;
      }
      variantQuantities.set(variantId, roundQuantity((variantQuantities.get(variantId) || 0) + qty));
  });
  if (variantQuantities.size) {
    variantQuantities.forEach((requested, variantId) => {
      const row = variantIndex.get(variantId);
      if (!row) {
        issues.push({
          variantId,
          error: "Variant missing",
          product: cartVariantNames.get(variantId) || "",
        });
        return;
      }
      const label =
        resolveCartProductDisplayName(row) ||
        (row?.product_id != null ? cartProductNames.get(String(row.product_id)) : "") ||
        "";
      const quantityValidation = validateVariantQuantity(row, requested);
      if (!quantityValidation.ok) {
        issues.push({
          variantId,
          productId: row?.product_id ?? null,
          requested: formatQuantity(requested),
          product: label,
          message: quantityValidation.error,
        });
        return;
      }
      if (procurementMode === PROCUREMENT_TAG || String(row.inventory_tracking_mode || "tracked") === "supplier") return;
      const availableRaw = parseAvailableStock(row);
      if (availableRaw === undefined) {
        issues.push({
          variantId,
          productId: row?.product_id ?? null,
          requested: formatQuantity(requested),
          available: null,
          product: label,
          message: "Stock data unavailable",
        });
        return;
      }
      if (availableRaw === null) {
        return;
      }
      const available = Number(availableRaw) || 0;
      if (available <= 0) {
        issues.push({
          variantId,
          productId: row?.product_id ?? null,
          requested: formatQuantity(requested),
          available,
          product: label,
          message: "Out of stock",
        });
      }
      if (available > 0 && requested > available) {
        issues.push({
          variantId,
          productId: row?.product_id ?? null,
          requested: formatQuantity(requested),
          available,
          product: label,
          message: `Not enough stock: requested ${formatQuantity(requested)}, available ${formatQuantity(available)}`,
        });
      }
    });
  }

  if (issues.length) {
    const primary = issues[0] || {};
    const rawMessage = String(primary.message || "");
    const isQuantityRule =
      /^(minimum is|maximum is|quantity must|fixed packs)/i.test(rawMessage) ||
      /product option|variant/i.test(rawMessage);
    const primaryMessage = isQuantityRule
      ? `Adjust cart quantity${primary.product ? ` for ${primary.product}` : ""}.`
      : rawMessage || "Insufficient stock for one or more items";
    const availabilityRequired = issues.some((issue) => issue.code === "AVAILABILITY_CONFIRMATION_REQUIRED");
    return applyRateLimitHeaders(
      NextResponse.json(
        {
          error: primaryMessage,
          available: primary.available,
          requested: primary.requested,
          product: primary.product,
          productId: primary.productId,
          variantId: primary.variantId,
          issues,
          ...(availabilityRequired ? { code: "AVAILABILITY_CONFIRMATION_REQUIRED" } : {}),
        },
        { status: 409 }
      ),
      rl
    );
  }

  const resolveUnitPrice = (row) => {
    const variant = resolveCartVariant(row);
    if (procurementMode === PROCUREMENT_TAG && tagBatch) {
      return Number(getTagBatchVariant(tagBatch, variant?.id)?.tagPrice || 0);
    }
    const price = Number(variant?.price);
    return Number.isFinite(price) && price >= 0 ? price : 0;
  };

  const resolveItemName = (row) => {
    const variant = resolveCartVariant(row);
    return variant?.name || productNameIndex.get(String(variant?.product_id || "")) || "";
  };

  const resolveUnit = (row) => {
    const variant = resolveCartVariant(row);
    if (variant?.unit) return variant.unit;
    return "";
  };
  const resolveProductName = (row) => {
    const productId = row?.product_id != null ? String(row.product_id) : "";
    const variant = resolveCartVariant(row);
    return (
      String(row?.product_name || "").trim() ||
      productNameIndex.get(String(variant?.product_id || productId)) ||
      ""
    );
  };
  const resolveVariantName = (row) => {
    const variant = resolveCartVariant(row);
    return String(row?.variant_name || variant?.name || "").trim();
  };
  const resolveProductMeta = (row) => {
    const variant = resolveCartVariant(row);
    const productId = variant?.product_id ?? row?.product_id;
    return productMetaIndex.get(String(productId ?? "")) || null;
  };
  const resolvePackaging = (row) => {
    const productMeta = resolveProductMeta(row);
    return String(
      row?.packaging ||
        row?.packaging_material_type ||
        productMeta?.packaging ||
        ""
    ).trim();
  };
  const resolveCategory = (row) => {
    const productMeta = resolveProductMeta(row);
    return String(row?.category || row?.category_name || productMeta?.category || "").trim();
  };
  const resolveCategorySlug = (row) => {
    const productMeta = resolveProductMeta(row);
    return String(row?.categorySlug || row?.category_slug || productMeta?.categorySlug || "").trim();
  };
  const resolveVariantIdForOrderItem = (row) => {
    const variant = resolveCartVariant(row);
    return variant?.id ?? null;
  };
  const resolvedVariantIds = Array.from(
    new Set(
      cart
        .map((row) => resolveVariantIdForOrderItem(row))
        .filter((id) => id != null)
        .map((id) => String(id))
    )
  );
  const toPriceCents = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number * 100) : null;
  };
  const priceChanges = cart
    .map((row) => {
      if (row?.unit_price_at_add == null) return null;
      const submittedPrice = Number(row.unit_price_at_add);
      const currentPrice = resolveUnitPrice(row);
      const submittedCents = toPriceCents(submittedPrice);
      const currentCents = toPriceCents(currentPrice);
      if (submittedCents == null || currentCents == null || submittedCents === currentCents) return null;
      const variant = resolveCartVariant(row);
      return {
        productId: variant?.product_id ?? row?.product_id ?? null,
        variantId: resolveVariantIdForOrderItem(row),
        productName: resolveProductName(row),
        variantName: resolveVariantName(row),
        submittedPrice: Math.round(submittedPrice),
        currentPrice: Math.round(currentPrice),
      };
    })
    .filter(Boolean);

  if (priceChanges.length) {
    return applyRateLimitHeaders(
      NextResponse.json(
        {
          error: "Some prices changed. Review your cart before payment.",
          code: "PRICE_CHANGED",
          priceChanged: true,
          items: priceChanges,
        },
        { status: 409 }
      ),
      rl
    );
  }

  const orderSettings = await loadPublicOrderSettings(admin);
  const capacityLines = cart.map((row) => {
    const variant = resolveCartVariant(row);
    const productName = resolveProductName(row);
    return {
      ...variant,
      productId: variant?.product_id ?? row?.product_id,
      product_id: variant?.product_id ?? row?.product_id,
      variantId: variant?.id ?? row?.variant_id,
      variant_id: variant?.id ?? row?.variant_id,
      productName,
      product_name: productName,
      name: productName || variant?.name || "",
      quantity: Number(row?.quantity || 0),
    };
  });
  const capacity = calculateOrderCapacity(capacityLines, orderSettings.standardCheckout);
  if (capacity.unknownLines.length) {
    await logAdminEvent({
      route: "/api/orders",
      stage: "capacity:unknown_lines",
      user_id: user.id,
      unknown_lines: capacity.unknownLines,
    });
  }
  if (orderSettings.bulkOrder.enabled && capacity.requiresBulk) {
    return applyRateLimitHeaders(
      NextResponse.json(
        {
          error: "BULK_ORDER_REQUIRED",
          bulkOrderRequired: true,
          capacity: {
            weightKg: capacity.weightKg,
            maxWeightKg: orderSettings.standardCheckout.maxWeightKg,
            liquidLiters: capacity.liquidLiters,
            maxLiquidLiters: orderSettings.standardCheckout.maxLiquidLiters,
          },
          heading: orderSettings.bulkOrder.heading,
          message: orderSettings.bulkOrder.message,
          channels: orderSettings.bulkOrder.channels,
        },
        { status: 409 }
      ),
      rl
    );
  }

  const deliverySettings = await loadDeliverySettings();
  const isPickup = parsed.data.fulfillmentType === "pickup";
  let pickupLocation = null;
  let deliveryArea = null;
  let dispatchOption = null;
  let partnerCost = 0;
  let calculatedDeliveryFee = 0;
  if (isPickup) {
    if (!parsed.data.pickupLocationId) return applyRateLimitHeaders(NextResponse.json({ error: "Select a pickup location." }, { status: 400 }), rl);
    const { data, error } = await admin.from("pickup_locations").select("id,name,address,hours").eq("id", parsed.data.pickupLocationId).eq("market_id", catalog.market.id).eq("is_active", true).maybeSingle();
    if (error || !data) return applyRateLimitHeaders(NextResponse.json({ error: "That pickup location is unavailable." }, { status: 400 }), rl);
    pickupLocation = data;
  } else {
  if (!parsed.data.deliveryHouseNumber || !parsed.data.deliveryStreet || !parsed.data.deliveryContactPhone) return applyRateLimitHeaders(NextResponse.json({ error: "House number, street address and contact phone are required for delivery." }, { status: 400 }), rl);
  if (!parsed.data.deliveryContactEmail) return applyRateLimitHeaders(NextResponse.json({ error: "A delivery contact email is required." }, { status: 400 }), rl);
  if (!parsed.data.deliveryCity) return applyRateLimitHeaders(NextResponse.json({ error: "Select your delivery city or LGA." }, { status: 400 }), rl);
  if (parsed.data.deliveryLatitude == null || parsed.data.deliveryLongitude == null) return applyRateLimitHeaders(NextResponse.json({ error: "Confirm a delivery location." }, { status: 400 }), rl);
  const { data: resolvedZones, error: zoneError } = await admin.rpc("resolve_delivery_zone", {
    p_lat: parsed.data.deliveryLatitude,
    p_lng: parsed.data.deliveryLongitude,
    p_market_id: catalog.market.id,
  });
  if (zoneError) {
    await logAdminError(zoneError, { route: "/api/orders", stage: "resolve_delivery_zone", user_id: user.id });
    return applyRateLimitHeaders(NextResponse.json({ error: "Delivery-zone validation is unavailable.", code: "delivery_zone_error" }, { status: 503 }), rl);
  }
  deliveryArea = Array.isArray(resolvedZones) ? resolvedZones[0] : null;
  if (!deliveryArea) {
    return applyRateLimitHeaders(
      NextResponse.json(
        {
          error: "We could not assign this location for delivery. Secure the pin again or contact support.",
          code: "delivery_area_unavailable",
        },
        { status: 400 }
      ),
      rl
    );
  }
  calculatedDeliveryFee = calculateDistanceBandDeliveryFee(deliveryArea.distance_m);
  if (calculatedDeliveryFee == null) {
    return applyRateLimitHeaders(NextResponse.json({ error: "Delivery pricing could not be calculated for this location.", code: "delivery_pricing_error" }, { status: 503 }), rl);
  }
  if (!parsed.data.deliveryPartnerId) return applyRateLimitHeaders(NextResponse.json({ error: "Select a delivery partner." }, { status: 400 }), rl);
  const { data: service, error: serviceError } = await admin.from("delivery_partner_services")
    .select("base_fee,eta_note,partner_id,delivery_partners!inner(id,name,status,market_id)")
    .eq("zone_id", deliveryArea.zone_id).eq("partner_id", parsed.data.deliveryPartnerId).eq("is_active", true)
    .eq("delivery_partners.status", "active").eq("delivery_partners.market_id", catalog.market.id).maybeSingle();
  if (serviceError || !service) return applyRateLimitHeaders(NextResponse.json({ error: "That delivery partner is unavailable for this location." }, { status: 400 }), rl);
  partnerCost = Number(service.base_fee || 0);
  dispatchOption = { id: service.partner_id, name: service.delivery_partners.name, fee: calculatedDeliveryFee, partnerCost, eta: service.eta_note || "Timing confirmed after booking" };
  }
  const { data: priorOrders, error: priorOrdersError } = await admin
    .from("orders")
    .select("id")
    .eq("user_id", user.id)
    .neq("status", "cancelled")
    .limit(1);
  if (priorOrdersError) await logAdminError(priorOrdersError, { route: "/api/orders", stage: "first_order_check", user_id: user.id });
  const firstOrderFreeDelivery = !priorOrdersError && !(priorOrders || []).length;
  const firstOrderDeliveryPricing = getFirstOrderDeliveryPricing(
    isPickup ? 0 : calculatedDeliveryFee,
    firstOrderFreeDelivery
  );
  const deliverySummaryConfig = {
    ...getDeliverySummaryConfig(deliverySettings, "Ibadan"),
    deliveryFee: firstOrderDeliveryPricing.customerFee,
    accessibilitySurcharge: calculateAccessibilitySurcharge({
      requested: parsed.data.accessibilitySurchargeRequested,
      fulfillmentType: parsed.data.fulfillmentType,
      configuredAmount: deliverySettings.accessibilitySurcharge,
    }),
  };
  const pricingItems = cart.map((row) => ({
    quantity: Number(row?.quantity || 0),
    unit_price_at_add: resolveUnitPrice(row),
    name: resolveProductName(row),
    variantName: resolveVariantName(row),
    unit: resolveUnit(row),
    packaging: resolvePackaging(row),
    category: resolveCategory(row),
    categorySlug: resolveCategorySlug(row),
    packagingMode: String(row?.packagingMode || row?.packaging_mode || "").trim(),
    isHandled: row?.isHandled === true || row?.is_handled === true,
    isPackable:
      row?.isPackable === true ||
      row?.is_packable === true ||
      row?.isHandled === false ||
      row?.is_handled === false,
  }));
  const baseSummary = computeOrderSummary(pricingItems, deliverySummaryConfig);
  const promoCode = String(parsed.data.promo_code || "").trim().toUpperCase();
  let promoValidation = null;
  if (promoCode) {
    try {
      promoValidation = await validatePromoCode({
        admin,
        code: promoCode,
        subtotal: baseSummary.subtotal,
        itemsCount: baseSummary.itemsCount,
        deliveryFee: baseSummary.deliveryFee,
        marketId: catalog.market.id,
      });
    } catch (promoError) {
      const schemaMissing = isMissingPromoCodeSchemaError(promoError?.message);
      return applyRateLimitHeaders(
        NextResponse.json(
          {
            error: schemaMissing
              ? "Promo code system is not available yet."
              : promoError?.message || "Unable to validate promo code.",
            schemaMissing,
          },
          { status: schemaMissing ? 503 : 500 }
        ),
        rl
      );
    }

    if (!promoValidation?.ok) {
      return applyRateLimitHeaders(
        NextResponse.json(
          {
            error: promoValidation?.error || "Promo code could not be applied.",
            promo: promoValidation?.promo || null,
          },
          { status: promoValidation?.status || 409 }
        ),
        rl
      );
    }
    const discountType = String(promoValidation?.promo?.discountType ?? promoValidation?.promo?.discount_type ?? "").toLowerCase();
    if (procurementMode === PROCUREMENT_TAG && discountType !== "delivery") {
      return applyRateLimitHeaders(NextResponse.json({
        error: "Item promo codes cannot be combined with Tag Buy pricing.",
        code: "TAG_PROMO_CONFLICT",
      }, { status: 409 }), rl);
    }
  }

  const finalSummary = promoValidation?.ok ? applyPromoToOrderSummary(baseSummary, promoValidation) : baseSummary;
  const orderTotal = finalSummary.total;
  const requestedPaymentMethod = normalizeProviderCode(parsed.data.paymentMethod || "opay_transfer");
  if (requestedPaymentMethod === "wallet") {
    const { settings, error: walletSettingsError } = await loadWalletSettings(admin);
    if (walletSettingsError) {
      return applyRateLimitHeaders(
        NextResponse.json({ error: "Meal05 Balance settings could not be loaded." }, { status: 503 }),
        rl
      );
    }
    if (!settings.walletEnabled || !settings.walletPaymentEnabled) {
      return applyRateLimitHeaders(
        NextResponse.json({ error: "Meal05 Balance payments are not enabled yet." }, { status: 403 }),
        rl
      );
    }
  } else {
    try {
      await requireUsableProvider(admin, requestedPaymentMethod, "checkout");
    } catch (error) {
      return applyRateLimitHeaders(
        NextResponse.json(
          { error: error.message || "This payment method is currently unavailable.", code: error.code || "PAYMENT_METHOD_DISABLED" },
          { status: error.status || 503 }
        ),
        rl
      );
    }
  }

  if (isPreview) {
    const previewItems = cart.map((c) => ({
      product_id: resolveCartVariant(c)?.product_id,
      variant_id: resolveVariantIdForOrderItem(c),
      quantity: c.quantity,
      price: resolveUnitPrice(c),
      currency_code: catalog.market.currencyCode,
    }));
    return applyRateLimitHeaders(
      NextResponse.json(
        {
          preview: true,
          order: null,
          items: previewItems,
          summary: {
            total: Math.round(finalSummary.total),
            subtotal: Math.round(finalSummary.subtotal),
            packagingFee: Math.round(finalSummary.packagingFee),
            handlingFee: Math.round(finalSummary.handlingFee),
            deliveryFee: Math.round(finalSummary.deliveryFee),
            accessibilitySurcharge: Math.round(finalSummary.accessibilitySurcharge),
            itemDiscount: Math.round(finalSummary.itemDiscount),
            deliveryDiscount: Math.round(finalSummary.deliveryDiscount),
            discountTotal: Math.round(finalSummary.discountTotal),
            discount: Math.round(finalSummary.discountTotal),
            promoCode: finalSummary.promoCode || "",
            promoDescription: finalSummary.promoDescription || "",
            firstOrderFreeDelivery,
            deliveryPromoCoverage: firstOrderDeliveryPricing.credit,
            dispatchPartner: dispatchOption,
          },
          fulfillment: {
            type: parsed.data.fulfillmentType,
            pickupLocation: pickupLocation
              ? {
                  id: pickupLocation.id,
                  name: pickupLocation.name,
                  address: pickupLocation.address,
                  hours: pickupLocation.hours || "",
                }
              : null,
            deliveryPartner: dispatchOption,
          },
          promo: promoValidation?.promo || null,
        },
        { status: 200 }
      ),
      rl
    );
  }

  let idempotencyReservation = null;
  if (idempotencyKey) {
    const reservation = await reserveOrderIdempotencyKey(admin, {
      userId: user.id,
      key: idempotencyKey,
      fingerprint: idempotencyFingerprint,
    });
    if (reservation.kind === "replay") {
      return replayIdempotentResponse(reservation.body, reservation.status, rl);
    }
    if (reservation.kind === "conflict" || reservation.kind === "processing") {
      return applyRateLimitHeaders(NextResponse.json(reservation.body, { status: reservation.status }), rl);
    }
    idempotencyReservation = reservation.record;
  }

  const tagReservationKey = procurementMode === PROCUREMENT_TAG ? `tag:${idempotencyFingerprint}` : null;
  const cancelUnboundTagReservation = async () => {
    if (!tagReservationKey || !tagBatch) return;
    await admin.from("tag_commitments").update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("tag_batch_id", tagBatch.id).eq("user_id", user.id).eq("reservation_key", tagReservationKey).eq("status", "reserved");
  };
  if (procurementMode === PROCUREMENT_TAG) {
    const { error } = await admin.rpc("reserve_tag_capacity_v2", {
      p_batch_id: tagBatch.id,
      p_user_id: user.id,
      p_lines: cart.map((row) => ({
        variant_id: Number(resolveCartVariant(row)?.id),
        quantity: Number(row.quantity),
      })),
      p_reservation_key: tagReservationKey,
      p_hold_minutes: 20,
    });
    if (error) {
      await releaseOrderIdempotencyKey(admin, { recordId: idempotencyReservation?.id });
      return applyRateLimitHeaders(NextResponse.json({ error: error.message || "Unable to reserve Tag Buy capacity.", code: "TAG_CAPACITY_UNAVAILABLE" }, { status: 409 }), rl);
    }
  }

  // 2) Create order row
  const orderRowBase = {
    user_id: user.id,
    total: orderTotal,
    subtotal: finalSummary.subtotal,
    delivery_fee: finalSummary.deliveryFee,
    item_discount: finalSummary.itemDiscount,
    delivery_discount: finalSummary.deliveryDiscount,
    discount_total: finalSummary.discountTotal,
    promo_code: finalSummary.promoCode || null,
    promo_description: finalSummary.promoDescription || null,
    status: "pending",
    // A transfer has not been made just because an order was created. Keep the
    // order visible to the customer, but do not let it enter fulfilment yet.
    payment_status: requestedPaymentMethod === "wallet" ? "pending" : "awaiting_payment",
    payment_method: requestedPaymentMethod,
    procurement_mode: procurementMode,
    tag_acknowledged_at: procurementMode === PROCUREMENT_TAG ? new Date().toISOString() : null,
    market_id: catalog.market.id,
    currency_code: catalog.market.currencyCode,
    delivery_address: isPickup ? pickupLocation.address : [parsed.data.deliveryHouseNumber, parsed.data.deliveryStreet].filter(Boolean).join(", "),
    delivery_house_number: isPickup ? null : parsed.data.deliveryHouseNumber,
    delivery_street: isPickup ? null : parsed.data.deliveryStreet,
    delivery_landmark: isPickup ? null : parsed.data.deliveryLandmark || null,
    delivery_address_label: isPickup ? null : parsed.data.deliveryAddressLabel || "Home",
    delivery_contact_name: parsed.data.deliveryContactName || null,
    delivery_contact_phone: parsed.data.deliveryContactPhone || null,
    delivery_slot: parsed.data.deliverySlot,
    fulfillment_type: parsed.data.fulfillmentType,
    pickup_location_id: pickupLocation?.id || null,
    delivery_latitude: isPickup ? null : parsed.data.deliveryLatitude,
    delivery_longitude: isPickup ? null : parsed.data.deliveryLongitude,
    delivery_zone_id: deliveryArea?.zone_id || null,
    delivery_zone_name: deliveryArea?.zone_name || null,
    delivery_partner_id: dispatchOption?.id || null,
    partner_cost: isPickup ? 0 : partnerCost,
    delivery_subsidy: Math.max(0, partnerCost - finalSummary.deliveryFee),
    customer_note: parsed.data.note || null,
    delivery_instructions: isPickup ? `Pickup: ${pickupLocation.name} - ${pickupLocation.hours || "Time confirmed after payment"}` : parsed.data.deliveryLandmark || "Call the customer when outside.",
  };
  let orderIns = null;
  let orderErr = null;
  for (const select of ORDER_SELECT_CANDIDATES) {
    const includePackagingFee = select.includes("packaging_fee");
    const includeHandlingFee = select.includes("handling_fee");
    const includeAccessibilitySurcharge = select.includes("accessibility_surcharge");
    const orderRow = {
      ...orderRowBase,
      ...(select.includes("delivery_contact_email") ? { delivery_contact_email: parsed.data.deliveryContactEmail || null } : {}),
      ...(select.includes("delivery_city") ? { delivery_city: isPickup ? null : parsed.data.deliveryCity } : {}),
      ...(includePackagingFee ? { packaging_fee: finalSummary.packagingFee } : {}),
      ...(includeHandlingFee ? { handling_fee: finalSummary.handlingFee } : {}),
      ...(includeAccessibilitySurcharge ? { accessibility_surcharge: finalSummary.accessibilitySurcharge } : {}),
    };
    const result = await admin.from("orders").insert(orderRow).select(select).single();
    if (!result.error) {
      orderIns = result.data;
      orderErr = null;
      break;
    }
    orderErr = result.error;
    if (isUnknownColumnError(result.error.message)) continue;
    break;
  }
  if (orderErr) {
    await cancelUnboundTagReservation();
    await releaseOrderIdempotencyKey(admin, { recordId: idempotencyReservation?.id });
    return applyRateLimitHeaders(NextResponse.json({ error: orderErr.message }, { status: 400 }), rl);
  }

  // 3) Insert order_items
  const orderId = orderIns.id;
  const orderItemsWithVariant = cart.map((c) => ({
    order_id: orderId,
    product_id: resolveCartVariant(c)?.product_id,
    variant_id: resolveVariantIdForOrderItem(c),
    product_name: resolveProductName(c) || "Archived product",
    variant_name: resolveVariantName(c) || null,
    unit: resolveUnit(c) || null,
    image_url: resolveProductMeta(c)?.imageUrl || null,
    quantity: c.quantity,
    price: resolveUnitPrice(c),
    currency_code: catalog.market.currencyCode,
    size_preference: c.size_preference || null,
    procurement_mode: procurementMode,
    tag_batch_id: procurementMode === PROCUREMENT_TAG ? tagBatch.id : null,
    tag_price_snapshot: procurementMode === PROCUREMENT_TAG
      ? Number(getTagBatchVariant(tagBatch, resolveVariantIdForOrderItem(c))?.tagPrice || 0)
      : null,
    tag_closes_at_snapshot: procurementMode === PROCUREMENT_TAG ? tagBatch.closesAt : null,
    expected_procurement_at_snapshot: procurementMode === PROCUREMENT_TAG ? tagBatch.expectedProcurementAt : null,
  }));
  let orderItems = orderItemsWithVariant;
  const { data: insertedOrderItems, error: oiErr } = await admin
    .from("order_items")
    .insert(orderItemsWithVariant)
    .select("id, order_id, product_id, variant_id, product_name, variant_name, unit, image_url, quantity, price, currency_code, size_preference, procurement_mode, tag_batch_id, tag_price_snapshot, tag_closes_at_snapshot, expected_procurement_at_snapshot");
  if (oiErr) {
    // Roll back the order row when items fail (e.g., stock trigger)
    try { await admin.from("orders").delete().eq("id", orderId); } catch {}
    await cancelUnboundTagReservation();
    await releaseOrderIdempotencyKey(admin, { recordId: idempotencyReservation?.id });
    await logAdminError(oiErr, { route: "/api/orders", stage: "insert:order_items", order_id: orderId, user_id: user.id });
    return applyRateLimitHeaders(NextResponse.json({ error: oiErr.message }, { status: 400 }), rl);
  }
  orderItems = insertedOrderItems || orderItemsWithVariant;

  if (procurementMode === PROCUREMENT_TAG) {
    const { error: bindError } = await admin.rpc("bind_tag_commitment_to_order_v2", {
      p_batch_id: tagBatch.id,
      p_user_id: user.id,
      p_reservation_key: tagReservationKey,
      p_order_id: Number(orderId),
    });
    if (bindError) {
      try { await admin.from("order_items").delete().eq("order_id", orderId); } catch {}
      try { await admin.from("orders").delete().eq("id", orderId); } catch {}
      await cancelUnboundTagReservation();
      await releaseOrderIdempotencyKey(admin, { recordId: idempotencyReservation?.id });
      return applyRateLimitHeaders(NextResponse.json({ error: bindError.message || "Unable to attach Tag Buy reservation.", code: "TAG_RESERVATION_FAILED" }, { status: 409 }), rl);
    }
  }

  if (!isPickup) {
    try {
      const addressRecord = {
        label: parsed.data.deliveryAddressLabel || "Home",
        full_name: parsed.data.deliveryContactName || null,
        phone: parsed.data.deliveryContactPhone || null,
        line1: parsed.data.deliveryStreet,
        line2: parsed.data.deliveryLandmark || null,
        house_number: parsed.data.deliveryHouseNumber,
        landmark: parsed.data.deliveryLandmark || null,
        city: parsed.data.deliveryCity,
        state: "Oyo",
        country: "Nigeria",
        latitude: parsed.data.deliveryLatitude,
        longitude: parsed.data.deliveryLongitude,
        formatted_address: [parsed.data.deliveryHouseNumber, parsed.data.deliveryStreet].filter(Boolean).join(", "),
        delivery_zone_id: deliveryArea.zone_id,
        geocoding_provider: "customer-confirmed",
        location_validated_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const { data: savedAddress } = await admin.from("user_addresses").select("id").eq("user_id", user.id).eq("line1", parsed.data.deliveryStreet).limit(1).maybeSingle();
      if (savedAddress?.id) await admin.from("user_addresses").update(addressRecord).eq("id", savedAddress.id).throwOnError();
      else await admin.from("user_addresses").insert({ ...addressRecord, user_id: user.id }).throwOnError();
    } catch (addressError) {
      await logAdminError(addressError, { route: "/api/orders", stage: "save:user_address", order_id: orderId, user_id: user.id });
    }
  }

  const statusHistoryRes = await insertOrderStatusHistory(admin, {
    orderId,
    fromStatus: null,
    toStatus: orderRowBase.status,
    changedBy: user.id,
    note: "Order created",
  });
  if (statusHistoryRes.error) {
    await logAdminError(statusHistoryRes.error, {
      route: "/api/orders",
      stage: "insert:order_status_history",
      order_id: orderId,
      user_id: user.id,
    });
  }

  if (promoValidation?.ok && promoValidation?.promo?.id != null) {
    const nextUsageCount = Number(promoValidation.promo.usageCount || 0) + 1;
    const { error: promoUseErr } = await admin
      .from("promo_codes")
      .update({ usage_count: nextUsageCount })
      .eq("id", promoValidation.promo.id);
    if (promoUseErr) {
      await logAdminError(promoUseErr, {
        route: "/api/orders",
        stage: "update:promo-usage",
        order_id: orderId,
        promo_code: finalSummary.promoCode || undefined,
        user_id: user.id,
      });
    }
  }

  if (requestedPaymentMethod === "wallet") {
    const walletPaymentKey = idempotencyKey ? `order:${orderId}:${idempotencyKey}` : `order:${orderId}:wallet`;
    const { data: walletPaymentResult, error: walletPaymentError } = await admin.rpc("debit_wallet_for_order", {
      p_order_id: Number(orderId),
      p_user_id: user.id,
      p_idempotency_key: walletPaymentKey,
    });
    if (walletPaymentError) {
      const insufficientWalletBalance = /insufficient/i.test(walletPaymentError.message || "");
      if (procurementMode === PROCUREMENT_TAG) {
        try { await admin.rpc("release_tag_commitments_for_order", { p_order_id: Number(orderId), p_reason: "wallet payment failed" }); } catch {}
      }
      try { await admin.from("order_items").delete().eq("order_id", orderId); } catch {}
      try { await admin.from("orders").delete().eq("id", orderId); } catch {}
      await releaseOrderIdempotencyKey(admin, { recordId: idempotencyReservation?.id });
      await logAdminError(walletPaymentError, { route: "/api/orders", stage: "wallet_payment", order_id: orderId, user_id: user.id });
      return applyRateLimitHeaders(
        NextResponse.json(
          { error: insufficientWalletBalance ? "Payment unsuccessful. Insufficient wallet balance." : walletPaymentError.message || "Unable to pay with Meal05 Balance." },
          { status: insufficientWalletBalance ? 402 : 409 }
        ),
        rl
      );
    }
    orderIns = {
      ...orderIns,
      payment_status: "paid",
      status: "processing",
      payment_reference: walletPaymentResult?.payment_reference || orderIns.payment_reference,
    };
  }

  // 4) Clear cart only for payment methods that complete at order creation.
  // Manual transfers keep the cart until the customer submits the payment for verification.
  if (requestedPaymentMethod === "wallet") {
    const { error: clearErr } = await admin.from("cart_items").delete().eq("user_id", user.id);
    if (clearErr) {
      await logAdminError(clearErr, { route: "/api/orders", stage: "clear:cart", order_id: orderId, user_id: user.id });
      // Not fatal: return success but inform caller
    }
  }

  await logAdminEvent({
    route: "/api/orders",
    stage: "created",
    request_id: request.headers.get("x-request-id") || null,
    order_id: orderId,
    user_id: user.id,
    total: orderTotal,
    subtotal: finalSummary.subtotal,
    packaging_fee: finalSummary.packagingFee,
    delivery_fee: finalSummary.deliveryFee,
    accessibility_surcharge: finalSummary.accessibilitySurcharge,
      discount_total: finalSummary.discountTotal,
      promo_code: finalSummary.promoCode || undefined,
      dispatch_partner: dispatchOption?.name || null,
      dispatch_option_id: dispatchOption?.id || null,
      dispatch_fee: finalSummary.deliveryFee,
    });

  // Fire-and-forget order notifications (if configured)
  try {
    const email = user?.email || null;
    const customerName = parsed.data.deliveryContactName || null;
    const normalized = {
      orderId: String(orderIns.id),
      createdAt: orderIns.created_at,
      paymentMethod: requestedPaymentMethod,
      fullName: customerName || "",
      email: email || "",
      address: orderRowBase.delivery_address || "",
      summary: {
        total: Math.round(orderIns.total ?? finalSummary.total),
        subtotal: Math.round(orderIns.subtotal ?? finalSummary.subtotal),
        packagingFee: Math.round(orderIns.packaging_fee ?? finalSummary.packagingFee),
        handlingFee: Math.round(orderIns.handling_fee ?? finalSummary.handlingFee),
        deliveryFee: Math.round(orderIns.delivery_fee ?? finalSummary.deliveryFee),
        accessibilitySurcharge: Math.round(orderIns.accessibility_surcharge ?? finalSummary.accessibilitySurcharge),
        itemDiscount: Math.round(orderIns.item_discount ?? finalSummary.itemDiscount),
        deliveryDiscount: Math.round(orderIns.delivery_discount ?? finalSummary.deliveryDiscount),
        discountTotal: Math.round(orderIns.discount_total ?? finalSummary.discountTotal),
        discount: Math.round(orderIns.discount_total ?? finalSummary.discountTotal),
        promoCode: orderIns.promo_code ?? finalSummary.promoCode ?? "",
        promoDescription: orderIns.promo_description ?? finalSummary.promoDescription ?? "",
        firstOrderFreeDelivery,
        deliveryPromoCoverage: firstOrderDeliveryPricing.credit,
        dispatchPartner: dispatchOption,
      },
      items: cart.map((c) => ({
        name: resolveItemName(c) || `Product ${c.product_id}`,
        unit: resolveUnit(c),
        quantity: Number(c?.quantity) || 0,
        price: Math.round(resolveUnitPrice(c) || 0),
      })),
      user: {
        name: customerName || "",
        email,
        address: orderRowBase.delivery_address || "",
      },
    };
    if (email) {
      sendOrderConfirmationEmail({ to: email, order: normalized }).catch(() => {});
    }
    sendAdminOrderAlertEmail({ order: normalized }).catch(() => {});
  } catch {}

  // 6) Return updated stock snapshot for affected products
  let updatedStock = [];
  if (resolvedVariantIds.length) {
    try {
      const { data: refreshed } = await admin
        .from("product_variants")
        .select("id, product_id, stock_count")
        .in("id", resolvedVariantIds);
      updatedStock = Array.isArray(refreshed) ? refreshed : [];
    } catch {}
  }

  const responseBody = {
    order: orderIns,
    items: orderItems,
    stock: updatedStock,
      summary: {
        total: Math.round(orderIns.total ?? finalSummary.total),
        subtotal: Math.round(orderIns.subtotal ?? finalSummary.subtotal),
        packagingFee: Math.round(orderIns.packaging_fee ?? finalSummary.packagingFee),
        handlingFee: Math.round(orderIns.handling_fee ?? finalSummary.handlingFee),
        deliveryFee: Math.round(orderIns.delivery_fee ?? finalSummary.deliveryFee),
        accessibilitySurcharge: Math.round(orderIns.accessibility_surcharge ?? finalSummary.accessibilitySurcharge),
        itemDiscount: Math.round(orderIns.item_discount ?? finalSummary.itemDiscount),
        deliveryDiscount: Math.round(orderIns.delivery_discount ?? finalSummary.deliveryDiscount),
          discountTotal: Math.round(orderIns.discount_total ?? finalSummary.discountTotal),
          discount: Math.round(orderIns.discount_total ?? finalSummary.discountTotal),
          promoCode: orderIns.promo_code ?? finalSummary.promoCode ?? "",
          promoDescription: orderIns.promo_description ?? finalSummary.promoDescription ?? "",
          dispatchPartner: dispatchOption,
        },
        promo: promoValidation?.promo || null,
      };

  if (idempotencyReservation?.id) {
    try {
      await completeOrderIdempotencyKey(admin, {
        recordId: idempotencyReservation.id,
        orderId,
        responseStatus: 201,
        responseBody,
      });
    } catch (idempotencyError) {
      await logAdminError(idempotencyError, {
        route: "/api/orders",
        stage: "complete:idempotency",
        order_id: orderId,
        user_id: user.id,
      });
    }
  }

  return applyRateLimitHeaders(NextResponse.json(responseBody, { status: 201 }), rl);
}

export async function GET(request) {
  const rl = await checkRateLimit({ request, id: "orders:list", limit: 60, windowMs: 60_000 });
  if (!rl.allowed) return tooManyRequests(rl);
  const admin = getSupabaseAdminClient();
  const auth = getSupabaseRouteClient(await cookies());
  const { data: { user: cookieUser }, error: authErr } = await auth.auth.getUser();
  const bearerUser = await getVerifiedBearerUser(request, admin);
  const user = bearerUser || cookieUser || null;
  if (authErr && !user) return applyRateLimitHeaders(NextResponse.json({ error: authErr.message }, { status: 401 }), rl);
  if (!user) return applyRateLimitHeaders(NextResponse.json({ error: "Not authenticated" }, { status: 401 }), rl);

  const searchParams = new URL(request.url).searchParams;
  const reconciliationKey = searchParams.get("idempotencyKey");
  if (reconciliationKey) {
    const normalizedKey = normalizeIdempotencyKey(reconciliationKey);
    if (normalizedKey?.error || !normalizedKey?.key) {
      return reconciliationResponse({ error: normalizedKey?.error || "Invalid idempotency key" }, 400, rl);
    }
    const { data: record, error: reconciliationError } = await admin
      .from("order_idempotency_keys")
      .select("order_id, status, response_status, response_body, updated_at")
      .eq("user_id", user.id)
      .eq("idempotency_key", normalizedKey.key)
      .maybeSingle();
    if (reconciliationError) {
      await logAdminError(reconciliationError, {
        route: "/api/orders",
        stage: "reconcile:idempotency",
        user_id: user.id,
        request_id: request.headers.get("x-request-id") || null,
      });
      return reconciliationResponse({ error: "Unable to check the order request." }, 503, rl);
    }
    if (!record) {
      return reconciliationResponse({ state: "not_found" }, 404, rl);
    }
    if (record.status === "completed" && record.response_body) {
      return reconciliationResponse({
        state: "completed",
        orderId: record.order_id || record.response_body?.order?.id || null,
        responseStatus: record.response_status || 201,
        response: record.response_body,
      }, 200, rl);
    }
    if (record.status === "failed") {
      return reconciliationResponse({ state: "failed" }, 409, rl);
    }
    return reconciliationResponse({ state: "processing", orderId: record.order_id || null }, 202, rl);
  }

  if (searchParams.get("deliveryPromo") === "1") {
    const { data: priorOrders, error: priorOrdersError } = await admin
      .from("orders")
      .select("id")
      .eq("user_id", user.id)
      .neq("status", "cancelled")
      .limit(1);
    if (priorOrdersError) {
      await logAdminError(priorOrdersError, { route: "/api/orders", stage: "delivery_promo_check", user_id: user.id });
      return applyRateLimitHeaders(NextResponse.json({ error: "Unable to confirm delivery promotion." }, { status: 503 }), rl);
    }
    return applyRateLimitHeaders(
      NextResponse.json({
        eligible: !(priorOrders || []).length,
        maximumCredit: MAX_FIRST_ORDER_DELIVERY_CREDIT,
      }, { status: 200 }),
      rl
    );
  }

  const orderSelects = [
    "id, order_reference, total, status, payment_status, payment_method, payment_reference, procurement_mode, tag_acknowledged_at, delivery_status, delivery_slot, delivery_address, created_at, availability_request_id, order_items:order_items(order_id, product_id, variant_id, product_name, variant_name, unit, image_url, quantity, price, size_preference, fulfillment_note, procurement_mode, tag_batch_id, tag_price_snapshot, tag_closes_at_snapshot, expected_procurement_at_snapshot)",
    "id, order_reference, total, status, payment_status, payment_method, payment_reference, delivery_status, delivery_slot, delivery_address, created_at, availability_request_id, order_items:order_items(order_id, product_id, variant_id, product_name, variant_name, unit, image_url, quantity, price, size_preference, fulfillment_note)",
    "id, order_reference, total, status, payment_status, payment_method, payment_reference, delivery_status, delivery_slot, delivery_address, created_at, availability_request_id, order_items:order_items(order_id, product_id, variant_id, quantity, price, size_preference, fulfillment_note)",
    "id, total, status, payment_status, payment_method, payment_reference, delivery_status, delivery_slot, delivery_address, created_at, order_items:order_items(order_id, product_id, variant_id, quantity, price)",
  ];
  let data = [];
  let error = null;
  for (const select of orderSelects) {
    // Authentication was already verified above. Keep the privileged read
    // constrained to that exact user so order history does not depend on a
    // second Cloudflare cookie/session handoff and cannot cross account bounds.
    const result = await admin
      .from("orders")
      .select(select)
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    if (!result.error) {
      data = result.data;
      error = null;
      break;
    }
    error = result.error;
    if (!isUnknownColumnError(result.error.message)) break;
  }
  if (error) return applyRateLimitHeaders(NextResponse.json({ error: error.message }, { status: 400 }), rl);

  const rows = Array.isArray(data) ? data : [];
  const orderIds = rows.map((row) => row?.id).filter((id) => id != null);
  const latestPaymentByOrder = new Map();
  if (orderIds.length) {
    const { data: activePayments, error: activePaymentsError } = await admin
      .from("payments")
      .select("id")
      .eq("user_id", user.id)
      .eq("purpose", "order_payment")
      .in("order_id", orderIds)
      .in("status", ["pending", "awaiting_transfer", "submitted", "processing"]);
    if (activePaymentsError) {
      await logAdminError(activePaymentsError, { route: "/api/orders", stage: "list:expire_payments", user_id: user.id });
    } else {
      await Promise.all(
        (activePayments || []).map((payment) =>
          expireManualPaymentIfNeeded(admin, payment.id, user.id).catch((error) =>
            logAdminError(error, { route: "/api/orders", stage: "list:expire_payment", payment_id: payment.id, user_id: user.id })
          )
        )
      );
    }

    const { data: paymentAttempts, error: paymentAttemptsError } = await admin
      .from("payments")
      .select("order_id, status, rejection_reason, expires_at, created_at")
      .eq("user_id", user.id)
      .eq("purpose", "order_payment")
      .in("order_id", orderIds)
      .order("created_at", { ascending: false });
    if (paymentAttemptsError) {
      await logAdminError(paymentAttemptsError, { route: "/api/orders", stage: "list:payment_attempts", user_id: user.id });
    } else {
      for (const attempt of paymentAttempts || []) {
        const key = String(attempt.order_id);
        if (!latestPaymentByOrder.has(key)) latestPaymentByOrder.set(key, attempt);
      }
    }
  }
  const orderItems = rows.flatMap((row) => (Array.isArray(row?.order_items) ? row.order_items : []));
  const tagBatchIds = [...new Set(
    orderItems
      .map((item) => item?.tag_batch_id)
      .filter(Boolean)
  )];
  const productIds = [...new Set(
    orderItems
      .filter((item) => !String(item?.product_name || "").trim() || !String(item?.image_url || "").trim())
      .map((item) => item?.product_id)
      .filter((id) => id != null)
  )];
  const variantIds = [...new Set(
    orderItems
      .filter((item) => !String(item?.variant_name || "").trim() || !String(item?.unit || "").trim())
      .map((item) => item?.variant_id)
      .filter((id) => id != null)
  )];
  const [productsResult, variantsResult, tagBatchesResult] = await Promise.all([
    productIds.length
      ? admin.from("products").select("id, name, main_image_url").in("id", productIds)
      : Promise.resolve({ data: [], error: null }),
    variantIds.length
      ? admin.from("product_variants").select("id, name, display_label, size, unit").in("id", variantIds)
      : Promise.resolve({ data: [], error: null }),
    tagBatchIds.length
      ? admin.from("tag_batches").select("id, status, closes_at, expected_procurement_at").in("id", tagBatchIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (productsResult.error) {
    await logAdminError(productsResult.error, { route: "/api/orders", stage: "list:products", user_id: user.id });
  }
  if (variantsResult.error) {
    await logAdminError(variantsResult.error, { route: "/api/orders", stage: "list:variants", user_id: user.id });
  }
  if (tagBatchesResult.error) {
    await logAdminError(tagBatchesResult.error, { route: "/api/orders", stage: "list:tag_batches", user_id: user.id });
  }
  const productsById = new Map(
    (Array.isArray(productsResult.data) ? productsResult.data : []).map((product) => [String(product.id), product])
  );
  const variantsById = new Map(
    (Array.isArray(variantsResult.data) ? variantsResult.data : []).map((variant) => [String(variant.id), variant])
  );
  const tagBatchesById = new Map(
    (Array.isArray(tagBatchesResult.data) ? tagBatchesResult.data : []).map((batch) => [String(batch.id), batch])
  );
  const normalize = (row) => {
    const items = Array.isArray(row?.order_items) ? row.order_items : [];
    return {
      id: row.id,
      orderReference: row.order_reference || String(row.id),
      total: Number(row.total) || 0,
      status: row.status || "processing",
      paymentStatus: row.payment_status || "pending",
      paymentMethod: row.payment_method || "",
      paymentReference: row.payment_reference || "",
      procurementMode: row.procurement_mode || "standard",
      tagAcknowledgedAt: row.tag_acknowledged_at || null,
      deliveryStatus: row.delivery_status || "",
      deliverySlot: row.delivery_slot || "",
      deliveryAddress: row.delivery_address || "",
      createdAt: row.created_at,
      availabilityRequestId: row.availability_request_id || null,
      latestPayment: latestPaymentByOrder.get(String(row.id)) || null,
      items: items.map((it) => {
        const unit = Number(it?.price ?? it?.unit_price) || 0;
        const qty = Number(it?.quantity) || 0;
        const prod = productsById.get(String(it?.product_id)) || {};
        const variant = variantsById.get(String(it?.variant_id)) || {};
        const currentTagBatch = tagBatchesById.get(String(it?.tag_batch_id)) || {};
        return {
          orderId: it.order_id,
          productId: it.product_id,
          variantId: it.variant_id ?? null,
          quantity: qty,
          unitPrice: unit,
          lineTotal: unit * qty,
          sizePreference: it.size_preference || null,
          fulfillmentNote: it.fulfillment_note || null,
          procurementMode: it.procurement_mode || "standard",
          tagBatchId: it.tag_batch_id || null,
          tagBatchStatus: currentTagBatch.status || null,
          tagPriceSnapshot: it.tag_price_snapshot == null ? null : Number(it.tag_price_snapshot),
          tagClosesAt: currentTagBatch.closes_at || it.tag_closes_at_snapshot || null,
          expectedProcurementAt: currentTagBatch.expected_procurement_at || it.expected_procurement_at_snapshot || null,
          variantName: it.variant_name || variant?.display_label || variant?.name || variant?.size || "",
          product: {
            name: it.product_name || prod?.name || "Archived product",
            title: it.product_name || prod?.name || "Archived product",
            unit: it.unit || variant?.unit || "",
            image: resolveProductImage(it.image_url, prod?.main_image_url),
          },
        };
      }),
    };
  };
  // Pending payments are real orders in a manual-transfer flow. Hiding them
  // made customers think their order had disappeared while staff reviewed it.
  const orders = rows.map(normalize);
  return applyRateLimitHeaders(NextResponse.json({ orders }, { status: 200 }), rl);
}

export function OPTIONS() {
  return NextResponse.json({}, { status: 200, headers: allowedMethodsHeader });
}
