import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");
const page = read("src/app/admin/(secure)/orders/page.js");
const adminData = read("src/lib/admin-dashboard-data.js");
const payload = read("src/lib/checkout-payload.js");
const ordersRoute = read("src/app/api/orders/route.js");
const layout = read("src/app/admin/(secure)/layout.js");
const migration = read("supabase/migrations/20261129120000_order_contact_city_snapshots.sql");

test("admin order details use the order-time contact snapshot", () => {
  assert.match(page, /Customer contact/);
  assert.match(page, /Order-time name/);
  assert.match(page, /order\.contactName \|\| order\.customer/);
  assert.match(page, /order\.contactPhone/);
  assert.match(page, /order\.contactEmail/);
});

test("delivery location components, selected partner, and secure map action are available only in order detail", () => {
  assert.match(page, /House \/ building/);
  assert.match(page, /Street \/ estate \/ area/);
  assert.match(page, /City \/ LGA/);
  assert.match(page, /Landmark \/ directions/);
  assert.match(page, /Checkout delivery partner/);
  assert.match(page, /Open confirmed delivery pin in Maps/);
  assert.match(adminData, /ORDER_DETAIL_SELECT_CANDIDATES/);
  const orderCard = page.slice(page.indexOf("function OrderCard"), page.indexOf("export default async function AdminOrdersPage"));
  assert.doesNotMatch(orderCard, /deliveryLatitude|deliveryLongitude/);
});

test("checkout city and email are retained as order-time snapshots", () => {
  assert.match(payload, /deliveryContactEmail/);
  assert.match(ordersRoute, /deliveryContactEmail/);
  assert.match(ordersRoute, /delivery_city: isPickup \? null : parsed\.data\.deliveryCity/);
  assert.match(ordersRoute, /city: parsed\.data\.deliveryCity/);
  assert.match(migration, /add column if not exists delivery_city text/);
  assert.match(migration, /add column if not exists delivery_contact_email text/);
});

test("requested customer timing remains distinct from operational scheduling", () => {
  assert.match(page, /Customer-requested window/);
  assert.match(page, /Confirmed operational schedule/);
  assert.match(adminData, /planned_start_time/);
  assert.match(adminData, /delivery_window_start/);
});

test("pickup and Tag Buy order details load their actual supporting records", () => {
  assert.match(page, /Pickup station/);
  assert.match(page, /Collection instructions/);
  assert.match(adminData, /from\("pickup_locations"\)/);
  assert.match(page, /Tag Buy information/);
  assert.match(page, /Customer acknowledgement/);
  assert.match(adminData, /tag_batch_id, tag_price_snapshot, tag_closes_at_snapshot, expected_procurement_at_snapshot/);
});

test("historical optional fields and access controls remain safe", () => {
  assert.match(page, /Not recorded for this historical order/);
  assert.match(page, /No confirmed coordinates were saved for this historical order/);
  assert.match(layout, /hasAdminAccess\(\{ userId: user\.id, email: user\.email \}\)/);
  assert.match(layout, /redirect\("\/admin\/login\?forbidden=1"\)/);
});
