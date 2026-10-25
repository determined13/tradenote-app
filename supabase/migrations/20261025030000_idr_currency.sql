-- Allow Indonesian Rupiah (IDR) as the account currency.
alter table public.trader_settings
  drop constraint if exists trader_settings_account_currency_check;

alter table public.trader_settings
  add constraint trader_settings_account_currency_check
  check (account_currency in ('USD', 'USC', 'IDR'));
