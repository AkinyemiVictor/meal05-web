"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import copy from "@/data/copy";
import { formatProductPrice } from "@/lib/catalogue";
import {
  CHECKOUT_PROMO_UPDATED_EVENT,
  applyStoredPromoToSummary,
  computeCartSummary,
  readStoredCart,
  readStoredPromo,
} from "@/lib/checkout";
import {
  getDeliverySummaryConfig,
  getFirstOrderDeliveryPricing,
  resolveDeliveryArea,
} from "@/lib/delivery-settings";
import { resolveProductImage } from "@/lib/product-image";
import { useProductsByIds } from "@/lib/use-catalog-products";
import { formatQuantity } from "@/lib/purchase-quantities";
import { getLiveCartProductImageUrl, normalizeCartItems } from "@/lib/cart-items";

export default function CheckoutSummary({
  deliverySettings,
  deliveryCity,
  selectedDispatchOptionId = "",
  dispatchOptions = [],
  deliveryLocation = null,
  fulfillmentType = "delivery",
  firstOrderDeliveryPromo = false,
  accessibilitySurchargeRequested = false,
  isProcessing = false,
  submitFormId,
  validationIssues = [],
}) {
  const [items, setItems] = useState(() => normalizeCartItems(readStoredCart()));
  const [promoState, setPromoState] = useState(() => readStoredPromo());
  const [lastCheckout, setLastCheckout] = useState(null);
  const lookupIds = useMemo(
    () => items.map((item) => String(item?.productId ?? item?.id ?? "").trim()).filter(Boolean),
    [items]
  );
  const { index: productIndex } = useProductsByIds(lookupIds);

  const deliveryArea = useMemo(
    () => resolveDeliveryArea(deliverySettings, deliveryCity),
    [deliverySettings, deliveryCity]
  );
  const summaryConfig = useMemo(
    () => {
      const config = getDeliverySummaryConfig(deliverySettings, deliveryCity);
      if (String(deliveryCity || "").trim() && !deliveryArea.available && !deliveryLocation?.serviceable) {
        return { ...config, deliveryFee: 0 };
      }
      if (fulfillmentType === "pickup") return { ...config, deliveryFee: 0 };
      const dispatchOption = dispatchOptions.find(option => String(option.id) === String(selectedDispatchOptionId));
      const pricing = getFirstOrderDeliveryPricing(dispatchOption?.fee, firstOrderDeliveryPromo);
      return {
        ...config,
        deliveryFee: pricing.customerFee,
        accessibilitySurcharge: accessibilitySurchargeRequested
          ? Number(deliverySettings?.accessibilitySurcharge || 0)
          : 0,
      };
    },
    [deliveryArea, deliverySettings, deliveryCity, selectedDispatchOptionId, dispatchOptions, fulfillmentType, firstOrderDeliveryPromo, deliveryLocation, accessibilitySurchargeRequested]
  );
  const selectedDispatchOption = useMemo(
    () => dispatchOptions.find(option => String(option.id) === String(selectedDispatchOptionId)) || null,
    [dispatchOptions, selectedDispatchOptionId]
  );
  const deliveryUnavailable = Boolean(String(deliveryCity || "").trim()) && !deliveryArea.available && !deliveryLocation?.serviceable;

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleCartUpdated = () => {
      const updated = normalizeCartItems(readStoredCart());
      setItems(updated);
      if (updated.length) {
        setLastCheckout(null);
      }
    };
    const handlePromoUpdated = (event) => {
      setPromoState(event?.detail?.promo ?? readStoredPromo());
      setLastCheckout(null);
    };

    const handleCheckoutCompleted = (event) => {
      const detail = event?.detail || {};
      const completedItems = Array.isArray(detail.items) ? detail.items : [];
      const summary = detail.summary ?? computeCartSummary(completedItems, summaryConfig);
      setLastCheckout({
        items: completedItems,
        summary,
      });
    };

    window.addEventListener("storage", handleCartUpdated);
    window.addEventListener("cart-updated", handleCartUpdated);
    window.addEventListener(CHECKOUT_PROMO_UPDATED_EVENT, handlePromoUpdated);
    window.addEventListener("checkout-completed", handleCheckoutCompleted);

    return () => {
      window.removeEventListener("storage", handleCartUpdated);
      window.removeEventListener("cart-updated", handleCartUpdated);
      window.removeEventListener(CHECKOUT_PROMO_UPDATED_EVENT, handlePromoUpdated);
      window.removeEventListener("checkout-completed", handleCheckoutCompleted);
    };
  }, [summaryConfig]);

  const itemsToRender = useMemo(() => {
    if (lastCheckout?.items?.length) {
      return lastCheckout.items;
    }
    return items;
  }, [items, lastCheckout]);

  const summary = useMemo(() => {
    if (lastCheckout?.summary) {
      return lastCheckout.summary;
    }
    const pricingItems = items.map((item) => {
      const product = productIndex?.get(String(item?.productId ?? item?.id ?? ""));
      return {
        ...item,
        category: item?.category || product?.category || "",
        categorySlug: item?.categorySlug || product?.categorySlug || "",
        packaging: item?.packaging || product?.packaging || "",
      };
    });
    const baseSummary = computeCartSummary(pricingItems, summaryConfig);
    return applyStoredPromoToSummary(baseSummary, promoState);
  }, [items, lastCheckout, productIndex, promoState, summaryConfig]);

  return (
    <aside
      className={`checkout-summary${lastCheckout ? " checkout-summary--completed" : ""}`}
      aria-labelledby="checkout-summary-heading"
    >
      <h2 id="checkout-summary-heading">{copy.checkout.summaryHeading}</h2>
      <ul className="checkout-summary__list">
        {itemsToRender.length ? (
          itemsToRender.map((item, index) => {
            const key = item?.id != null ? String(item.id) : `${item?.name ?? "item"}-${index}`;
            const product = productIndex?.get(String(item?.productId ?? item?.id ?? ""));
            const price = Number(item?.price) || Number(product?.price) || 0;
            const quantity = Number(item?.quantity) || Number(item?.orderCount) || Number(item?.orderSize) || 1;
            const lineTotal = Number(item?.lineTotal) || price * quantity;
            const image = resolveProductImage(
              getLiveCartProductImageUrl(item?.productId ?? item?.product_id ?? product?.id, "thumb"),
              product?.thumbImageUrl,
              product?.cardImageUrl,
              product?.image,
              item?.image
            );
            const unit = item?.unit || product?.unit || "item";
            const variantLabel = item?.variantName && !String(item?.name || "").toLowerCase().includes(String(item.variantName).toLowerCase())
              ? item.variantName
              : "";
            return (
              <li key={key}>
                <div className="checkout-summary__item">
                  <span className="checkout-summary__thumb">
                    <Image
                      src={image}
                      alt=""
                      width={56}
                      height={56}
                      sizes="56px"
                      loading="lazy"
                    />
                  </span>
                  <span>
                    <span className="checkout-summary__name">{item?.name || "Product"}</span>
                    {variantLabel ? <span className="checkout-summary__variant">{variantLabel}</span> : null}
                    <span className="checkout-summary__unit">
                      {formatQuantity(quantity)} {unit}
                    </span>
                  </span>
                </div>
                <span className="checkout-summary__price">
                  <strong>{formatProductPrice(lineTotal)}</strong>
                  <small>{formatProductPrice(price, unit)}</small>
                </span>
              </li>
            );
          })
        ) : (
          <li className="checkout-summary__empty">{copy.checkout.emptyDescription}</li>
        )}
      </ul>

      <div className="checkout-summary__totals">
        <div>
          <span>{copy.checkout.labels.subtotal}</span>
          <span>{formatProductPrice(summary.subtotal)}</span>
        </div>
        {Number(summary.accessibilitySurcharge || 0) > 0 ? (
          <div>
            <span>Accessibility surcharge<small className="checkout-summary__dispatch">Extra access support</small></span>
            <span>{formatProductPrice(summary.accessibilitySurcharge)}</span>
          </div>
        ) : null}
        <div>
          <span>{copy.checkout.labels.packaging}</span>
          <span>{Number(summary.packagingFee || 0) === 0 ? copy.checkout.freeDeliveryLabel : formatProductPrice(summary.packagingFee)}</span>
        </div>
        <div>
          <span>
            {copy.checkout.labels.delivery}
            {fulfillmentType === "pickup" ? <small className="checkout-summary__dispatch">Customer pickup</small> : deliveryUnavailable ? null : (
              <small className="checkout-summary__dispatch">{selectedDispatchOption?.name || "Select a partner"}</small>
            )}
          </span>
          <span>
            {fulfillmentType === "pickup" ? formatProductPrice(0) : deliveryUnavailable
              ? "Unavailable"
              : firstOrderDeliveryPromo
              ? <><strong>{summary.deliveryFee === 0 ? copy.checkout.freeDeliveryLabel : formatProductPrice(summary.deliveryFee)}</strong><small className="checkout-summary__promo-coverage">Up to ₦1,500 first-order delivery credit</small></>
              : summary.deliveryFee === 0
              ? copy.checkout.freeDeliveryLabel
              : formatProductPrice(summary.deliveryFee)}
          </span>
        </div>
        {summary.discountTotal > 0 ? (
          <div className="checkout-summary__savings">
            <span>{summary.promoCode ? `Discount (${summary.promoCode})` : "Discount"}</span>
            <span>-{formatProductPrice(summary.discountTotal)}</span>
          </div>
        ) : null}
        <div className="checkout-summary__totals--strong">
          <span>{copy.checkout.labels.total}</span>
          <span>{formatProductPrice(summary.total)}</span>
        </div>
      </div>

      {isProcessing ? (
        <div className="checkout-alert checkout-alert--processing checkout-summary__processing" role="status" aria-live="assertive">
          <span className="checkout-alert__spinner" aria-hidden="true" />
          <p>{copy.checkout.status.processingSubtitle}</p>
        </div>
      ) : null}

      {validationIssues.length ? (
        <section className="checkout-validation-summary" role="alert" aria-labelledby="checkout-validation-summary-heading">
          <h3 id="checkout-validation-summary-heading">Before you can continue</h3>
          <p>Complete the following to proceed to payment:</p>
          <ul>
            {validationIssues.map((issue, index) => (
              <li key={`${issue.field || "issue"}-${index}`}>{issue.message}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {submitFormId ? (
        <div className="checkout-summary__actions">
          <button type="submit" form={submitFormId} className="checkout-submit">
            <i className="fa-solid fa-lock" aria-hidden="true" />
            {copy.checkout.completeOrder}
          </button>
        </div>
      ) : null}

      <details className="checkout-summary__policy">
        <summary>
          <span>Delivery policy</span>
          <i className="fa-solid fa-chevron-down" aria-hidden="true" />
        </summary>
        <div className="checkout-summary__policy-body">
          <p>
            Meal05 uses your secured delivery pin to calculate straight-line distance from the fulfilment centre. Delivery is ₦600 for each started 5 km band, with the exact fee shown before payment.
          </p>
          <p>
            Choose either <strong>24-hour</strong> or <strong>48-hour</strong> delivery at checkout. Both options use a
            target delivery window of <strong>4:00 PM to 6:00 PM</strong> on the scheduled day.
          </p>
          <p>
            Delivery and packaging fees are shown separately at checkout. If an item becomes unavailable during
            sourcing, we may offer a replacement or refund the affected item.
          </p>
          <p>
            Accurate pins and complete address details help avoid an accessibility surcharge. Difficult vehicle access or a substantial walk-in may require extra access support; any such charge is shown separately before payment.
          </p>
          <p>
            Pickup from an official Meal05 pickup station is free. Collection from informal meeting points is not
            promised unless Meal05 lists that point at checkout.
          </p>
          <p>
            Review the full <Link href="/delivery-policy">Delivery Policy</Link>.
          </p>
        </div>
      </details>
    </aside>
  );
}
