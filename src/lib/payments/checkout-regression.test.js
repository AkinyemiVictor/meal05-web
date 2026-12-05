import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolve } from "node:path";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");

test("empty cart keeps chrome and renders a useful state", () => {
  const cartPage = read("src/app/cart/page.js");
  const header = read("src/components/meal05-header.js");
  const mobileNav = read("src/components/mobile-bottom-nav.js");
  const mainCss = read("src/styles/main.css");

  assert.doesNotMatch(mainCss, /body\.cart-is-empty[\s\S]*display:\s*none/i);
  assert.doesNotMatch(header, /useCartHasItems/);
  assert.doesNotMatch(mobileNav, /useCartHasItems/);
  assert.match(cartPage, /empty-cart\.svg/);
  assert.match(cartPage, /Your cart is empty\./);
  assert.match(cartPage, /Start shopping/);
  assert.doesNotMatch(cartPage, />EMPTY CART</);
});

test("cart summary does not show delivery fees or returns copy", () => {
  const cartPage = read("src/app/cart/page.js");

  assert.match(cartPage, /deliveryFee:\s*0/);
  assert.doesNotMatch(cartPage, />Delivery fee</);
  assert.doesNotMatch(cartPage, /Free returns/i);
});

test("cart quantity updates stay responsive while preserving rollback and server persistence hooks", () => {
  const cartPage = read("src/app/cart/page.js");

  assert.match(cartPage, /cartUpdateState/);
  assert.match(cartPage, /aria-busy=\{lineBusy\}/);
  assert.match(cartPage, /pendingQuantitySyncRef/);
  assert.match(cartPage, /queueQuantitySync\(id\)/);
  assert.match(cartPage, /fetch\(`\/api\/cart\/\$\{encodeURIComponent\(job\.cartItemId\)\}`/);
  assert.match(cartPage, /fetchCanonicalCart\(\{ persist: false \}\)/);
  assert.match(cartPage, /setCartItems\(job\.previousItems\)/);
  assert.match(cartPage, /skipAnalytics:\s*true/);
  assert.match(cartPage, /Unable to update cart quantity/);
});

test("Favorites use the authenticated per-user favorites API", () => {
  const favoritesRoute = read("src/app/api/favorites/route.js");
  const accountPage = read("src/app/account/page.js");
  const productDetail = read("src/components/product-detail-client.js");
  const headerActions = read("src/components/meal05-header-actions.js");

  assert.match(favoritesRoute, /from\("favorites"\)/);
  assert.match(favoritesRoute, /\.eq\("user_id", user\.id\)/);
  assert.match(favoritesRoute, /onConflict: "user_id,product_id"/);
  assert.match(accountPage, /label: "Favorites"/);
  assert.match(productDetail, /Save to Favorites/);
  assert.match(headerActions, /href: protect\("\/account\/favorites"\)/);
});

test("payment status modal is a fixed body portal with dialog accessibility", () => {
  const checkoutForm = read("src/components/checkout-form.js");
  const checkoutCss = read("src/styles/checkout.css");

  assert.match(checkoutForm, /createPortal/);
  assert.match(checkoutForm, /role="alertdialog"/);
  assert.match(checkoutForm, /aria-modal="true"/);
  assert.match(checkoutForm, /document\.body\.style\.overflow = "hidden"/);
  assert.match(checkoutForm, /event\.key === "Escape"/);
  assert.match(checkoutCss, /\.checkout-status-overlay\s*\{[\s\S]*position:\s*fixed/);
  assert.match(checkoutCss, /z-index:\s*10000/);
});

test("wallet and quantity errors use flow-specific messages", () => {
  const checkoutForm = read("src/components/checkout-form.js");
  const orderRoute = read("src/app/api/orders/route.js");
  const walletRoute = read("src/app/api/orders/[orderId]/pay-with-wallet/route.js");

  assert.match(checkoutForm, /Payment unsuccessful\. Insufficient wallet balance\./);
  assert.match(checkoutForm, /Adjust cart quantity before continuing to payment\./);
  assert.match(checkoutForm, /product option/);
  assert.match(orderRoute, /Payment unsuccessful\. Insufficient wallet balance\./);
  assert.match(orderRoute, /Adjust cart quantity/);
  assert.match(walletRoute, /Payment successful\. Your Meal05 Wallet has been charged\./);
  assert.doesNotMatch(checkoutForm, /Maximum is 10/);
});

test("checkout routes through OPay details without requesting payer bank details", () => {
  const checkoutForm = read("src/components/checkout-form.js");
  const paymentPage = read("src/app/checkout/payment/page.js");
  const providerPage = read("src/app/checkout/payment/[providerCode]/page.js");
  const confirmationPage = read("src/app/checkout/payment/[providerCode]/confirm/page.js");

  assert.match(checkoutForm, /router\.push\("\/checkout\/payment\/opay_transfer"\)/);
  assert.doesNotMatch(checkoutForm, /payment\/\$\{providerCode\}\/confirm/);
  assert.match(checkoutForm, /router\.replace\("\/account\/orders\?payment=pending"\)/);
  assert.match(paymentPage, /redirect\("\/checkout\/payment\/opay_transfer"\)/);
  assert.doesNotMatch(paymentPage, /Moniepoint|radiogroup|Choose payment method/);
  assert.match(providerPage, /available:\s*false/);
  assert.match(providerPage, /aria-label="Copy payment amount"/);
  assert.match(providerPage, /copyToClipboard/);
  assert.match(providerPage, /checkout-transfer-screen__amount-button/);
  assert.match(providerPage, /Tap amount to copy/);
  assert.doesNotMatch(providerPage, /fa-regular fa-copy/);
  assert.doesNotMatch(providerPage, /copied \? "fa-solid fa-check"/);
  assert.match(providerPage, /router\.replace\("\/account\/orders\?payment=pending"\)/);
  assert.match(providerPage, /awaiting_transfer for authorised staff to verify/);
  assert.doesNotMatch(providerPage, /persistManualTransferConfirmation/);
  assert.match(confirmationPage, /router\.replace\("\/account\/orders\?payment=pending"\)/);
  assert.doesNotMatch(confirmationPage, /ManualTransferConfirmationForm/);
  assert.doesNotMatch(confirmationPage, /\/api\/payments\/bank-transfer\/submit/);
  assert.match(providerPage, /IconBuildingBank/);
  assert.match(providerPage, />\s*Secured\s*</);
  assert.match(providerPage, /opay logo\.svg/);
  assert.match(providerPage, /alt="OPay"/);
  assert.match(providerPage, /Loading payment gateway\.\.\./);
  assert.doesNotMatch(providerPage, /Preparing your OPay transfer/);
  assert.doesNotMatch(providerPage, /Moniepoint|Sterling|Before you make this transfer/);
});

test("checkout chrome leaves the page-level back-to-cart control as the only back action", () => {
  const shell = read("src/components/checkout-layout-shell.js");
  const checkoutPage = read("src/app/checkout/page.js");

  assert.doesNotMatch(shell, /Back to cart|IconArrowLeft|href="\/cart"/);
  assert.match(checkoutPage, /href="\/cart"/);
  assert.match(checkoutPage, /copy\.checkout\.backToCart/);
});

test("first delivery promo is server-authorized and visible in checkout summary", () => {
  const orderRoute = read("src/app/api/orders/route.js");
  const checkoutSummary = read("src/components/checkout-summary.js");
  const checkoutForm = read("src/components/checkout-form.js");

  assert.match(orderRoute, /firstOrderFreeDelivery/);
  assert.match(orderRoute, /getFirstOrderDeliveryPricing/);
  assert.match(orderRoute, /maximumCredit:\s*MAX_FIRST_ORDER_DELIVERY_CREDIT/);
  assert.match(orderRoute, /deliveryPromoCoverage/);
  assert.match(orderRoute, /searchParams\.get\("deliveryPromo"\) === "1"/);
  assert.match(checkoutSummary, /first-order delivery credit/);
  assert.match(checkoutSummary, /checkout-summary__processing/);
  assert.doesNotMatch(checkoutForm, /checkout-alert--processing/);
});

test("checkout uses the supported money-transfer icon", () => {
  const checkoutCopy = read("src/data/copy.js");
  const fontAwesomeSubset = read("src/styles/fontawesome-subset.css");

  assert.match(checkoutCopy, /fa-solid fa-money-bill-transfer/);
  assert.match(fontAwesomeSubset, /\.fa-money-bill-transfer\s*\{\s*--fa:\s*"\\e528"/);
});

test("bank transfer acknowledgement and OPay webhook fail closed", () => {
  const submitRoute = read("src/app/api/payments/bank-transfer/submit/route.js");
  const opayWebhook = read("src/app/api/payments/opay/webhook/route.js");
  const migration = read("supabase/migrations/20260730111500_activate_opay_transfer_when_configured.sql");

  assert.match(submitRoute, /Please confirm that you transferred the exact amount\./);
  assert.match(opayWebhook, /createHmac\("sha3-512"/);
  assert.match(opayWebhook, /buildOpayCallbackSignaturePayload/);
  assert.match(opayWebhook, /Payment update count mismatch/);
  assert.match(opayWebhook, /The verified currency does not match this order\./);
  assert.match(opayWebhook, /The verified amount does not match this order\./);
  assert.match(migration, /where code = 'opay_transfer'/);
  assert.match(migration, /coalesce\(account_number/);
});

test("authenticated cart additions merge matching variants and checkout retries reuse one order key", () => {
  const cartRoute = read("src/app/api/cart/route.js");
  const cartMigration = read("supabase/migrations/20260801101233_canonical_authenticated_cart.sql");
  const checkoutForm = read("src/components/checkout-form.js");
  const providerPage = read("src/app/checkout/payment/[providerCode]/page.js");

  assert.match(cartRoute, /\.eq\("variant_id", variantKey\)/);
  assert.match(cartRoute, /onConflict:\s*"user_id,variant_id"/);
  assert.match(cartMigration, /sum\(quantity\)/);
  assert.match(cartMigration, /unique index cart_items_user_variant_unique_idx/);
  assert.match(checkoutForm, /orderIdempotencyKey:\s*createCheckoutIdempotencyKey\(\)/);
  assert.match(providerPage, /pending\.orderIdempotencyKey \|\| orderRequestKeyRef\.current \|\| createIdempotencyKey/);
  assert.match(providerPage, /orderRequestKeyRef\.current = orderIdempotencyKey/);
});

test("wallet checkout is atomically idempotent and submitted transfers clear the cart pending verification", () => {
  const orderRoute = read("src/app/api/orders/route.js");
  const walletMigration = read("supabase/migrations/20260719173638_meal05_balance_foundation.sql");
  const transferRoute = read("src/app/api/payments/bank-transfer/initialize/route.js");
  const transferSubmitRoute = read("src/app/api/payments/bank-transfer/submit/route.js");
  const hardeningMigration = read("supabase/migrations/20260826090620_harden_checkout_manual_payments.sql");

  assert.match(orderRoute, /rpc\("debit_wallet_for_order"/);
  assert.match(orderRoute, /p_idempotency_key:\s*walletPaymentKey/);
  assert.match(orderRoute, /requestedPaymentMethod === "wallet"[\s\S]*from\("cart_items"\)\.delete/);
  assert.match(walletMigration, /create or replace function public\.debit_wallet_for_order/);
  assert.match(walletMigration, /insufficient.*balance/i);
  assert.match(transferRoute, /\.eq\("order_id", order\.id\)/);
  assert.match(transferRoute, /if \(!payment\)/);
  assert.match(transferSubmitRoute, /rpc\("submit_manual_payment"/);
  assert.match(hardeningMigration, /delete from public\.cart_items where user_id = p_user_id/);
  assert.match(orderRoute, /status:\s*"pending"[\s\S]*payment_status:\s*requestedPaymentMethod === "wallet" \? "pending"/);
});
