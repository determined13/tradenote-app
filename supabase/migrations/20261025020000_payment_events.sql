-- Webhook inbox for payment platforms, and tracking of license emails.
-- Run after 20261025010000_licenses_settings_imports.sql.

-- Every webhook event received, stored once per platform event ID.
-- Scalev sends the products of an order only in order.created, so this table
-- also lets a later payment.received look up what was bought.
create table public.payment_events (
  id            uuid primary key default gen_random_uuid(),
  source        text not null,               -- 'scalev', 'lynk', ...
  event_id      text not null,               -- the platform's unique event ID
  event_name    text not null,
  order_id      text,
  payload       jsonb not null,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  result        text,                        -- what the app did, for support
  constraint payment_events_unique unique (source, event_id)
);

create index payment_events_order_idx on public.payment_events (source, order_id, event_name);

alter table public.payment_events enable row level security;
-- No policies: only the server (service role) uses this table.
revoke all on public.payment_events from anon, authenticated;

-- When the license key email was sent. Null means it still has to be sent,
-- so a failed send is retried on the next webhook or with the CLI.
alter table public.licenses add column key_emailed_at timestamptz;
