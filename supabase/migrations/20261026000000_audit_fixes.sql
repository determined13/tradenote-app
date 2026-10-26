-- Fixes from the 26 October 2026 audit. Safe to run more than once; keeps all data.

-- 1. Imported trades are unique per trading account: two accounts (for example at
--    different brokers) can have the same ticket number.
create unique index if not exists trades_account_fingerprint_idx
  on public.trades (user_id, account_id, import_fingerprint);
drop index if exists public.trades_user_fingerprint_idx;

-- 2. The same login number can exist at different brokers. Broker names are compared
--    like the app does ("HF Markets" = "hf-markets"), and an empty broker counts as one
--    value, so a number without a broker cannot be saved twice. Accounts without a
--    number (screenshots only) stay unlimited.
alter table public.trading_accounts drop constraint if exists trading_accounts_number_unique;
create unique index if not exists trading_accounts_broker_number_idx
  on public.trading_accounts (user_id, (lower(regexp_replace(coalesce(broker, ''), '[^a-zA-Z0-9]', '', 'g'))), account_number)
  where account_number is not null;
