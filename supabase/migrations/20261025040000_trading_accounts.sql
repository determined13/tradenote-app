-- Trading accounts: one journal per MT5 account (each with its own currency).
-- Existing trades move into an account called "Akun utama".

create table public.trading_accounts (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name              text not null check (char_length(trim(name)) between 1 and 60),
  broker            text,
  account_number    text,
  currency          text not null default 'USD' check (currency in ('USD', 'USC', 'IDR')),
  starting_balance  numeric(20, 2) check (starting_balance >= 0),
  max_daily_loss    numeric(20, 2) check (max_daily_loss > 0),
  created_at        timestamptz not null default now(),
  -- The same MT5 account is added only once per user (null numbers are allowed many times).
  constraint trading_accounts_number_unique unique (user_id, account_number)
);

create index trading_accounts_user_idx on public.trading_accounts (user_id, created_at);

alter table public.trading_accounts enable row level security;

create policy "Licensed users can read their own accounts"
  on public.trading_accounts for select to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()));

create policy "Licensed users can add their own accounts"
  on public.trading_accounts for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.has_active_license()));

create policy "Licensed users can edit their own accounts"
  on public.trading_accounts for update to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()))
  with check ((select auth.uid()) = user_id and (select public.has_active_license()));

create policy "Licensed users can delete their own accounts"
  on public.trading_accounts for delete to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()));

revoke all on public.trading_accounts from anon;
grant select, insert, update, delete on public.trading_accounts to authenticated;

-- Every trade belongs to one account. Deleting an account deletes its trades.
alter table public.trades
  add column account_id uuid references public.trading_accounts (id) on delete cascade;

-- Move existing trades into "Akun utama", using the currency and balance from settings.
insert into public.trading_accounts (user_id, name, currency, starting_balance, max_daily_loss)
select u.user_id, 'Akun utama', coalesce(s.account_currency, 'USD'), s.starting_balance, s.max_daily_loss
from (select distinct user_id from public.trades) u
left join public.trader_settings s on s.user_id = u.user_id;

update public.trades t
set account_id = a.id
from public.trading_accounts a
where t.account_id is null and a.user_id = t.user_id and a.name = 'Akun utama';

alter table public.trades alter column account_id set not null;

create index trades_account_opened_idx on public.trades (account_id, opened_at);

-- A trade may only be put into an account of the same user.
create or replace function public.owns_trading_account(account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.trading_accounts
    where id = account and user_id = (select auth.uid())
  );
$$;

revoke execute on function public.owns_trading_account(uuid) from public, anon;
grant execute on function public.owns_trading_account(uuid) to authenticated;

drop policy "Licensed users can add their own trades" on public.trades;
drop policy "Licensed users can edit their own trades" on public.trades;

create policy "Licensed users can add their own trades"
  on public.trades for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and (select public.has_active_license())
    and public.owns_trading_account(account_id)
  );

create policy "Licensed users can edit their own trades"
  on public.trades for update to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_license()))
  with check (
    (select auth.uid()) = user_id
    and (select public.has_active_license())
    and public.owns_trading_account(account_id)
  );
