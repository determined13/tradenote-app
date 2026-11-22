-- Bonds as their own market (US Treasuries, bond CFDs and Treasury ETFs).
-- Safe to run more than once; keeps all data.
alter table public.trades drop constraint if exists trades_market_check;
alter table public.trades
  add constraint trades_market_check
  check (market in ('forex', 'crypto', 'stocks', 'indices', 'commodities', 'futures', 'options', 'bonds', 'other'));
