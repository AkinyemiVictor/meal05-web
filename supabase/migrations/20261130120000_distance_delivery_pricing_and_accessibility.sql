-- Distance travel charges remain calculated in application code from the
-- resolver's Haversine distance. These columns retain the separate,
-- order-time accessibility charge and its configurable default.
alter table public.delivery_settings
  add column if not exists accessibility_surcharge numeric(12,2) not null default 100
  check (accessibility_surcharge >= 0);

alter table public.orders
  add column if not exists accessibility_surcharge numeric(12,2) not null default 0
  check (accessibility_surcharge >= 0);

comment on column public.delivery_settings.accessibility_surcharge is
  'Configurable charge for customer-declared difficult delivery access; never automatically applied from coordinates.';
comment on column public.orders.accessibility_surcharge is
  'Order-time snapshot of the separate accessibility surcharge. Pickup orders use zero.';
