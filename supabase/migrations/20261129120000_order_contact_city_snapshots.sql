-- Preserve the contact and locality values supplied at checkout as immutable
-- order-time snapshots. Existing orders intentionally remain nullable.
alter table public.orders
  add column if not exists delivery_city text,
  add column if not exists delivery_contact_email text;

comment on column public.orders.delivery_city is
  'Customer-selected city or LGA at the time the delivery order was placed.';
comment on column public.orders.delivery_contact_email is
  'Customer-provided delivery contact email at the time the order was placed.';

notify pgrst, 'reload schema';
