-- Licenses (access gate), trader settings, and columns for MT5 imports.
-- Run after 20261025000000_create_trades.sql.

-- ---------------------------------------------------------------------------
-- Licenses: who has paid. Only the server (service role key) reads or writes
-- this table. Users never see it directly.
-- ---------------------------------------------------------------------------
create table public.licenses (
  id            uuid primary key default gen_random_uuid(),
  email         text not null check (email = lower(trim(email)) and position('@' in email) > 1),
  license_key   text not null unique check (char_length(license_key) >= 12),
  status        text not null default 'active' check (status in ('active', 'revoked')),
  user_id       uuid references auth.users (id) on delete set null,
  source        text not null default 'manual',   -- 'manual' or the payment platform name
  order_id      text,
  product       text,
  raw_payload   jsonb,                            -- webhook body, kept for support
  created_at    timestamptz not null default now(),
  activated_at  timestamptz,
  last_login_at timestamptz,
  constraint licenses_order_unique unique (source, order_id)
);

create index licenses_email_idx on public.licenses (email);
create index licenses_user_idx on public.licenses (user_id);

alter table public.licenses enable row level security;
-- No policies on purpose: only the service role can touch this table.
revoke all on public.licenses from anon, authenticated;

-- True when the signed-in user has at least one active license.
create or replace function public.has_active_license()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.licenses
    where user_id = (select auth.uid()) and status = 'active'
  );
$$;

revoke execute on function public.has_active_license() from public, anon;
grant execute on function public.has_active_license() to authenticated;

-- ---------------------------------------------------------------------------
-- Trades: require an active license, and add import columns.
-- ---------------------------------------------------------------------------
drop policy "Users can read their own trades" on public.trades;
drop policy "Users can add their own trades" on public.trades;
drop policy "Users can edit their own trades" on public.trades;
drop policy "Users can delete their own trades" on public.trades;

create policy "Licensed users can read their own trades"
  on public.trades for select to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()));

create policy "Licensed users can add their own trades"
  on public.trades for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.has_active_license()));

create policy "Licensed users can edit their own trades"
  on public.trades for update to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()))
  with check ((select auth.uid()) = user_id and (select public.has_active_license()));

create policy "Licensed users can delete their own trades"
  on public.trades for delete to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()));

alter table public.trades
  add column source text not null default 'manual'
    check (source in ('manual', 'screenshot', 'broker_report')),
  -- MT5 position ID, when the screenshot or report shows it.
  add column ticket text,
  -- Overnight swap in account currency (can be negative).
  add column swap numeric(20, 2) not null default 0,
  -- Identifies an imported trade so the same trade from overlapping
  -- screenshots is saved only once. Null for manual trades.
  add column import_fingerprint text;

create unique index trades_user_fingerprint_idx
  on public.trades (user_id, import_fingerprint);

-- ---------------------------------------------------------------------------
-- Trader settings: one row per user, for risk rules and the lot calculator.
-- ---------------------------------------------------------------------------
create table public.trader_settings (
  user_id             uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  account_currency    text not null default 'USD' check (account_currency in ('USD', 'USC')),
  starting_balance    numeric(20, 2) check (starting_balance >= 0),
  risk_per_trade_pct  numeric(5, 2) not null default 1 check (risk_per_trade_pct > 0 and risk_per_trade_pct <= 100),
  max_daily_loss      numeric(20, 2) check (max_daily_loss > 0),
  max_trades_per_day  integer check (max_trades_per_day > 0),
  checklist           text[] not null default array[
                        'Sudah cek kalender berita high-impact hari ini',
                        'Entry sesuai setup di trading plan',
                        'Stop loss sudah ditentukan sebelum entry',
                        'Lot sesuai kalkulator risiko',
                        'Tidak sedang kesal atau buru-buru balas rugi'
                      ],
  updated_at          timestamptz not null default now()
);

create trigger trader_settings_set_updated_at
  before update on public.trader_settings
  for each row execute function public.set_updated_at();

alter table public.trader_settings enable row level security;

create policy "Licensed users can read their own settings"
  on public.trader_settings for select to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()));

create policy "Licensed users can add their own settings"
  on public.trader_settings for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.has_active_license()));

create policy "Licensed users can edit their own settings"
  on public.trader_settings for update to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()))
  with check ((select auth.uid()) = user_id and (select public.has_active_license()));

revoke all on public.trader_settings from anon;
grant select, insert, update on public.trader_settings to authenticated;
