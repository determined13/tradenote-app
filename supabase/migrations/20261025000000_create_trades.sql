-- Trades: one row per trade in a user's journal.
-- Run this in the Supabase dashboard (SQL Editor) or with `supabase db push`.

create table public.trades (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,

  symbol        text not null check (char_length(trim(symbol)) between 1 and 32),
  market        text not null default 'forex'
                check (market in ('forex', 'crypto', 'stocks', 'indices', 'commodities', 'futures', 'options', 'other')),
  direction     text not null check (direction in ('long', 'short')),
  status        text not null default 'open' check (status in ('open', 'closed', 'cancelled')),

  entry_price   numeric(20, 8) not null check (entry_price > 0),
  exit_price    numeric(20, 8) check (exit_price > 0),
  -- Lots, shares or units, whatever the market uses.
  quantity      numeric(20, 8) not null check (quantity > 0),
  stop_loss     numeric(20, 8) check (stop_loss > 0),
  take_profit   numeric(20, 8) check (take_profit > 0),
  fees          numeric(20, 8) not null default 0 check (fees >= 0),
  -- Realized profit/loss in account currency, after fees. Entered by the user
  -- or the app, because lot sizes differ per market and broker.
  pnl           numeric(20, 2),

  -- Result measured in units of risk. The same formula works for long and
  -- short: (exit - entry) / (entry - stop).
  r_multiple    numeric(10, 2) generated always as (
                  case
                    when exit_price is null or stop_loss is null or entry_price = stop_loss then null
                    else round((exit_price - entry_price) / (entry_price - stop_loss), 2)
                  end
                ) stored,

  opened_at     timestamptz not null default now(),
  closed_at     timestamptz,

  setup         text,             -- e.g. "Breakout", "Pullback to EMA"
  timeframe     text,             -- e.g. "M15", "H4"
  tags          text[] not null default '{}',
  notes         text,
  screenshot_urls text[] not null default '{}',

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  constraint closed_trade_has_exit
    check (status <> 'closed' or (exit_price is not null and closed_at is not null)),
  constraint closed_after_opened
    check (closed_at is null or closed_at >= opened_at)
);

comment on table public.trades is 'Trading journal entries, one row per trade.';

create index trades_user_opened_idx on public.trades (user_id, opened_at desc);
create index trades_user_symbol_idx on public.trades (user_id, symbol);

-- Keep updated_at current on every edit.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger trades_set_updated_at
  before update on public.trades
  for each row execute function public.set_updated_at();

-- Row Level Security: each signed-in user sees and changes only their own trades.
-- Visitors who are not signed in get nothing.
alter table public.trades enable row level security;

create policy "Users can read their own trades"
  on public.trades for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can add their own trades"
  on public.trades for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can edit their own trades"
  on public.trades for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own trades"
  on public.trades for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Make the table reachable through the Supabase API for signed-in users only.
revoke all on public.trades from anon;
grant select, insert, update, delete on public.trades to authenticated;
