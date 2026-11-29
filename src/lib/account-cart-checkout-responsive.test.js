import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");

test("account exposes an explicit route back to shopping without replacing account back navigation", () => {
  const account = read("src/app/account/page.js");
  const styles = read("src/app/account/account.module.css");
  const mobileNavigation = read("src/components/mobile-bottom-nav.js");

  assert.match(account, /<Link href="\/home" className=\{styles\.backToShopping\}>/);
  assert.match(account, /<Link href="\/account" className=\{styles\.sectionBackLink\}>/);
  assert.match(styles, /\.backToShopping/);
  assert.match(mobileNavigation, /label: "Home"[\s\S]*href: "\/home"/);
});

test("only cart and checkout opt out of the shared small-screen scaler", () => {
  const scaler = read("src/components/page-scaler.js");

  assert.match(scaler, /pathname === "\/cart" \|\| pathname\?\.startsWith\("\/checkout"\)/);
  assert.doesNotMatch(scaler, /pathname\?\.startsWith\("\/home"\)/);
});

test("cart and checkout retain dedicated narrow-screen constraints", () => {
  const cart = read("src/app/cart/cart.module.css");
  const checkout = read("src/styles/checkout.css");

  assert.match(cart, /@media \(max-width: 480px\)[\s\S]*\.cartThumbnail[\s\S]*width: 82px/);
  assert.match(cart, /\.cartInfo h3,[\s\S]*\.cartWarning[\s\S]*overflow-wrap: anywhere/);
  assert.match(checkout, /@media \(max-width: 420px\)[\s\S]*\.checkout-summary__thumb[\s\S]*width: 3rem/);
  assert.match(checkout, /\.checkout-summary__price[\s\S]*min-width: max-content/);
});
