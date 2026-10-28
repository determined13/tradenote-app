-- Schema only. Apply before deploying the matching application.
-- Rollback: redeploy only a version that understands import_metadata; preserve
-- this additive schema and archive. Do not restore the old ignoring-updates path.
alter table public.trades add column if not exists import_metadata jsonb;
alter table public.trading_accounts add column if not exists broker_utc_offset_minutes integer
  check (broker_utc_offset_minutes between -720 and 840 and broker_utc_offset_minutes % 15 = 0);
alter table public.trading_accounts add column if not exists trade_revision bigint not null default 0;

-- Every write, including edits/deletes outside importing, invalidates pre-read
-- import plans for this account. This closes races across different aliases.
create or replace function public.bump_trade_revision()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if TG_OP <> 'INSERT' then
    update public.trading_accounts set trade_revision = trade_revision + 1 where id = old.account_id;
  end if;
  if TG_OP = 'INSERT' or (TG_OP = 'UPDATE' and new.account_id is distinct from old.account_id) then
    update public.trading_accounts set trade_revision = trade_revision + 1 where id = new.account_id;
  end if;
  return null;
end;
$$;
create trigger trades_bump_import_revision after insert or update or delete on public.trades
  for each row execute function public.bump_trade_revision();

create table if not exists public.trade_import_archive (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  account_id uuid not null references public.trading_accounts(id) on delete cascade,
  trade_id uuid not null,
  record jsonb not null,
  reason text not null,
  archived_at timestamptz not null default now()
);
alter table public.trade_import_archive enable row level security;
create policy "Licensed owners can read import archives"
  on public.trade_import_archive for select to authenticated
  using (user_id = (select auth.uid()) and (select public.has_active_license()));
create policy "Licensed owners can archive their imports"
  on public.trade_import_archive for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.has_active_license()) and public.owns_trading_account(account_id));
revoke all on public.trade_import_archive from public, anon, authenticated;
grant select, insert on public.trade_import_archive to authenticated;

-- Atomic compare-and-swap. Every edited/replaced record is archived first.
-- The account row serialises imports; expected timestamps detect plans computed
-- from an older state. Concurrent inserts hit the unique index and are retried
-- with a fresh read by the Server Action. This function never bypasses RLS.
create or replace function public.apply_trade_import(account uuid, expected_revision bigint, changes jsonb, removals jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  item jsonb;
  fields jsonb;
  saved public.trades%rowtype;
  target uuid;
  affected integer;
  revision bigint;
begin
  if auth.uid() is null or not public.has_active_license() then
    raise exception 'Active license required' using errcode = '42501';
  end if;
  select trade_revision into revision from public.trading_accounts a where a.id = account and a.user_id = auth.uid() for update;
  if not found then raise exception 'Account not found' using errcode = '42501'; end if;
  if revision is distinct from expected_revision then
    raise exception 'Account changed; re-read import history' using errcode = '40001';
  end if;
  if jsonb_typeof(changes) is distinct from 'array' or jsonb_typeof(removals) is distinct from 'array'
     or jsonb_array_length(changes) > 2000 or jsonb_array_length(removals) > 10000 then
    raise exception 'Invalid import plan' using errcode = '22023';
  end if;
  -- Require the per-account unique index. Never fall back to the unsafe old one.
  if to_regclass('public.trades_account_fingerprint_idx') is null then
    raise exception 'Apply the per-account import migration first' using errcode = '55000';
  end if;

  for item in select value from jsonb_array_elements(removals) loop
    select * into saved from public.trades t
      where t.id = (item->>'id')::uuid and t.account_id = account and t.user_id = auth.uid()
      for update;
    if not found or saved.updated_at is distinct from (item->>'expected_updated_at')::timestamptz
       or saved.source = 'manual' then
      raise exception 'Import changed; retry' using errcode = '40001';
    end if;
    insert into public.trade_import_archive(user_id, account_id, trade_id, record, reason)
      values (auth.uid(), account, saved.id, to_jsonb(saved), 'consolidated_legacy_import');
    delete from public.trades where id = saved.id;
  end loop;

  for item in select value from jsonb_array_elements(changes) loop
    fields := item->'row';
    if fields->>'source' not in ('screenshot', 'broker_report') or fields->>'status' is distinct from 'closed'
       or nullif(fields->>'import_fingerprint', '') is null
       or (fields->'import_metadata'->>'version')::integer is distinct from 1 then
      raise exception 'Invalid imported row' using errcode = '22023';
    end if;
    target := (item->>'id')::uuid;
    if target is not null then
      select * into saved from public.trades t
        where t.id = target and t.account_id = account and t.user_id = auth.uid() for update;
      if not found or saved.updated_at is distinct from (item->>'expected_updated_at')::timestamptz
         or saved.source = 'manual' then
        raise exception 'Import changed; retry' using errcode = '40001';
      end if;
      insert into public.trade_import_archive(user_id, account_id, trade_id, record, reason)
        values (auth.uid(), account, saved.id, to_jsonb(saved), 'updated_import_evidence');
      update public.trades set
        symbol = fields->>'symbol', market = fields->>'market', direction = fields->>'direction', status = 'closed',
        entry_price = (fields->>'entry_price')::numeric, exit_price = (fields->>'exit_price')::numeric,
        quantity = (fields->>'quantity')::numeric, fees = (fields->>'fees')::numeric,
        pnl = (fields->>'pnl')::numeric, swap = (fields->>'swap')::numeric,
        opened_at = (fields->>'opened_at')::timestamptz, closed_at = (fields->>'closed_at')::timestamptz,
        stop_loss = (fields->>'stop_loss')::numeric, take_profit = (fields->>'take_profit')::numeric,
        tags = array(select jsonb_array_elements_text(fields->'tags')),
        ticket = fields->>'ticket', source = fields->>'source',
        import_fingerprint = fields->>'import_fingerprint', import_metadata = fields->'import_metadata'
        where id = target;
      get diagnostics affected = row_count;
      if affected <> 1 then raise exception 'Import changed; retry' using errcode = '40001'; end if;
    else
      insert into public.trades(user_id, account_id, symbol, market, direction, status,
        entry_price, exit_price, quantity, fees, pnl, swap, opened_at, closed_at,
        stop_loss, take_profit, tags, ticket, source, import_fingerprint, import_metadata)
      values (auth.uid(), account, fields->>'symbol', fields->>'market', fields->>'direction', 'closed',
        (fields->>'entry_price')::numeric, (fields->>'exit_price')::numeric,
        (fields->>'quantity')::numeric, (fields->>'fees')::numeric, (fields->>'pnl')::numeric,
        (fields->>'swap')::numeric, (fields->>'opened_at')::timestamptz, (fields->>'closed_at')::timestamptz,
        (fields->>'stop_loss')::numeric, (fields->>'take_profit')::numeric,
        array(select jsonb_array_elements_text(fields->'tags')), fields->>'ticket', fields->>'source',
        fields->>'import_fingerprint', fields->'import_metadata');
    end if;
  end loop;
  return jsonb_build_object('ok', true);
end;
$$;
revoke execute on function public.apply_trade_import(uuid, bigint, jsonb, jsonb) from public, anon;
grant execute on function public.apply_trade_import(uuid, bigint, jsonb, jsonb) to authenticated;

-- Also refresh the API schema when applying this migration in the SQL Editor.
notify pgrst, 'reload schema';
