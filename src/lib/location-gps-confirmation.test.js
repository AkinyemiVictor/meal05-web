import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { createResolvedLocationPreference, isReliableLocationAccuracy } from "./location-preferences.js";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");

test("GPS confirmation accepts only a sufficiently accurate device reading", () => {
  assert.equal(isReliableLocationAccuracy(25), true);
  assert.equal(isReliableLocationAccuracy(1000), true);
  assert.equal(isReliableLocationAccuracy(1001), false);
});

test("a confirmed GPS result preserves coordinates, resolved address and serviceability", () => {
  const preference = createResolvedLocationPreference({
    coordinates: { latitude: 7.401234, longitude: 3.912345 },
    zone: { id: "zone-1", name: "Meal05 Core" },
    address: "Ring Road, Ibadan",
    provider: "device",
    timestamp: 123,
  });

  assert.deepEqual(preference.coords, { latitude: 7.401234, longitude: 3.912345 });
  assert.equal(preference.line, "Ring Road, Ibadan");
  assert.equal(preference.serviceable, true);
  assert.equal(preference.requiresAddressConfirmation, false);
  assert.equal(preference.provider, "device");
});

test("the picker reverse-geocodes and validates GPS before persisting it, without mounting the map", () => {
  const picker = read("src/components/location-picker.js");

  assert.match(picker, /setSelectionMode\("gps"\)/);
  assert.match(picker, /mode: "reverse"/);
  assert.match(picker, /checkServiceability\(candidatePoint, resolvedAddress\)/);
  assert.match(picker, /saveConfirmedLocation\(data, candidatePoint, resolvedAddress, true\)/);
  assert.match(picker, /showManualControls = selectionMode === "manual"/);
  assert.match(picker, /Location confirmed/);
  assert.match(picker, /Search for an address/);
  assert.match(picker, /Choose on the map/);
});
