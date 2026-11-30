import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
    return {
      shortCircuit: true,
      url: pathToFileURL(resolve(process.cwd(), "src", `${specifier.slice(2)}.js`)).href,
    };
  },
});

const {
  calculateAccessibilitySurcharge,
  calculateDistanceBandDeliveryFee,
} = await import("./delivery-pricing.js");
const { computeOrderSummary } = await import("./order-pricing.js");

test("distance travel charge uses ₦600 for every started 5 km band", () => {
  const cases = [
    [0, 600],
    [4_999, 600],
    [5_000, 600],
    [5_001, 1200],
    [10_000, 1200],
    [10_001, 1800],
    [15_000, 1800],
    [15_001, 2400],
    [20_000, 2400],
    [20_001, 3000],
    [25_000, 3000],
    [25_001, 3600],
  ];

  for (const [metres, fee] of cases) {
    assert.equal(calculateDistanceBandDeliveryFee(metres), fee, `${metres} metres`);
  }
});

test("invalid coordinates or distance data cannot produce a delivery fee", () => {
  assert.equal(calculateDistanceBandDeliveryFee(null), null);
  assert.equal(calculateDistanceBandDeliveryFee(undefined), null);
  assert.equal(calculateDistanceBandDeliveryFee(-1), null);
  assert.equal(calculateDistanceBandDeliveryFee("not-a-distance"), null);
});

test("accessibility surcharge is a separate configured charge and pickup remains exempt", () => {
  assert.equal(calculateAccessibilitySurcharge({ requested: false, configuredAmount: 100 }), 0);
  assert.equal(calculateAccessibilitySurcharge({ requested: true, configuredAmount: 125 }), 125);
  assert.equal(calculateAccessibilitySurcharge({ requested: true, fulfillmentType: "pickup", configuredAmount: 125 }), 0);
});

test("order total retains separate delivery and accessibility snapshots", () => {
  const summary = computeOrderSummary(
    [{ quantity: 1, price: 1000 }],
    { freeDeliveryThreshold: 99_999, deliveryFee: 1200, accessibilitySurcharge: 100, packagingFee: 0 }
  );
  assert.equal(summary.deliveryFee, 1200);
  assert.equal(summary.accessibilitySurcharge, 100);
  assert.equal(summary.total, 2300);
});

test("server-side order creation derives the fee from the resolved pin distance", () => {
  const route = readFileSync(resolve(process.cwd(), "src/app/api/orders/route.js"), "utf8");
  assert.match(route, /calculateDistanceBandDeliveryFee\(deliveryArea\.distance_m\)/);
  assert.match(route, /deliveryFee: firstOrderDeliveryPricing\.customerFee/);
  assert.match(route, /accessibilitySurcharge: calculateAccessibilitySurcharge/);
  assert.doesNotMatch(route, /parsed\.data\.deliveryFee/);
});
