import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  createDeliveryAddressFingerprint,
  formatDeliveryAddress,
  markLocationPreferenceForReconfirmation,
} from "./location-preferences.js";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");

test("address fingerprints include the delivery details that identify the pin", () => {
  const address = {
    houseNumber: "  8  ",
    address: "  Oluyole Estate, Ibadan ",
    landmark: " Blue gate ",
  };

  assert.equal(formatDeliveryAddress(address), "8, Oluyole Estate, Ibadan, Blue gate");
  assert.equal(createDeliveryAddressFingerprint(address), "8, oluyole estate, ibadan, blue gate");
});

test("checkout invalidates a pin after address edits and requires reconfirmation", () => {
  const form = read("src/components/checkout-form.js");
  const preferences = read("src/lib/location-preferences.js");

  assert.match(form, /markLocationPreferenceForReconfirmation\(nextFormState\)/);
  assert.match(form, /Your address changed\. Reconfirm the delivery pin on the map\./);
  assert.match(preferences, /requiresAddressConfirmation: true/);
  assert.match(preferences, /serviceable: false/);
});

test("address edits retain map coordinates only for reconfirmation, never for a quote or order", () => {
  const savedWindow = globalThis.window;
  const savedCustomEvent = globalThis.CustomEvent;
  const store = new Map();
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, options) {
      this.type = type;
      this.detail = options?.detail;
    }
  };
  globalThis.window = {
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
      removeItem: (key) => store.delete(key),
    },
    dispatchEvent: () => true,
  };

  try {
    store.set("meal05_location_preference", JSON.stringify({
      serviceable: true,
      line: "Former delivery address",
      coords: { latitude: 7.4, longitude: 3.9 },
    }));
    const preference = markLocationPreferenceForReconfirmation({
      houseNumber: "8",
      address: "Oluyole Estate, Ibadan",
      landmark: "Blue gate",
    });

    assert.equal(preference.serviceable, false);
    assert.equal(preference.requiresAddressConfirmation, true);
    assert.deepEqual(preference.coords, { latitude: 7.4, longitude: 3.9 });
    assert.equal(preference.pendingAddress.label, "8, Oluyole Estate, Ibadan, Blue gate");
  } finally {
    globalThis.window = savedWindow;
    globalThis.CustomEvent = savedCustomEvent;
  }
});

test("a confirmed pin remains the source of truth when the legacy LGA is inconsistent", () => {
  const form = read("src/components/checkout-form.js");
  const summary = read("src/components/checkout-summary.js");
  const fulfillment = read("src/app/api/fulfillment/options/route.js");
  const orders = read("src/app/api/orders/route.js");

  assert.match(form, /!resolvedArea\.available && !checkoutLocation\?\.serviceable/);
  assert.match(summary, /!deliveryArea\.available && !deliveryLocation\?\.serviceable/);
  assert.match(fulfillment, /resolve_delivery_zone[\s\S]*p_lat: parsed\.data\.latitude/);
  assert.match(orders, /resolve_delivery_zone[\s\S]*p_lat: parsed\.data\.deliveryLatitude/);
});

test("map reconfirmation restores the previous pin and clears its stale state", () => {
  const picker = read("src/components/location-picker.js");
  const preferences = read("src/lib/location-preferences.js");
  const experience = read("src/components/checkout-experience.js");

  assert.match(picker, /preference\?\.pendingAddress\?\.label/);
  assert.match(preferences, /requiresAddressConfirmation: false/);
  assert.match(experience, /location\?\.requiresAddressConfirmation/);
});
