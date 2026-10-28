// Runs the actual migration SQL in an ephemeral PostgreSQL engine. No network,
// .env file, production credentials or persistent database is used.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const user = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const account = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const otherAccount = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const oldId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
let checks = 0;
const check = (value, expected) => { assert.deepEqual(value, expected); checks++; };
const scalar = async (sql, params = []) => (await db.query(sql, params)).rows[0].value;
const revision = () => scalar("select trade_revision::integer as value from public.trading_accounts where id=$1", [account]);
const rpc = (expected, changes, removals = [], target = account) => db.query(
  "select public.apply_trade_import($1::uuid,$2::bigint,$3::jsonb,$4::jsonb)",
  [target, expected, JSON.stringify(changes), JSON.stringify(removals)],
);
const denied = async (work, code) => {
  await assert.rejects(work, (error) => error.code === code);
  checks++;
};

try {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated,anon;
  `);
  const folder = new URL("../supabase/migrations/", import.meta.url);
  const migrations = (await readdir(folder)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of migrations.filter((f) => f < "20261027000000")) await db.exec(await readFile(new URL(file, folder), "utf8"));
  await db.query("insert into auth.users(id) values($1),($2)", [user, other]);
  await db.query("insert into public.licenses(email,license_key,user_id) values('one@example.test','TN-TEST-AAAA-1111',$1),('two@example.test','TN-TEST-BBBB-2222',$2)", [user, other]);
  await db.query("insert into public.trading_accounts(id,user_id,name) values($1,$2,'A'),($3,$4,'B')", [account, user, otherAccount, other]);
  await db.query(`insert into public.trades(id,user_id,account_id,symbol,direction,status,entry_price,exit_price,quantity,pnl,opened_at,closed_at,source,ticket,import_fingerprint,notes)
    values($1,$2,$3,'XAUUSD','long','closed',2650,2651,0.1,10,'2026-10-22T09:00:00+07','2026-10-22T09:10:00+07','broker_report','1002','T:1002','Keep my note')`, [oldId, user, account]);
  await db.exec("insert into public.payment_events(source,event_id,event_name,payload,processed_at,result) values('lynk','old-config-error','payment.received','{}',now(),'ignored_no_product_filter')");
  for (const file of migrations.filter((f) => f >= "20261027000000")) await db.exec(await readFile(new URL(file, folder), "utf8"));
  check(await scalar("select tags @> array['sl-unknown'] as value from public.trades where id=$1", [oldId]), true);
  check(await scalar("select processed_at is null as value from public.payment_events where event_id='old-config-error'"), true);

  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  await denied(() => rpc(0, [], [], otherAccount), "42501");
  const initial = await revision();
  const current = (await db.query("select updated_at::text from public.trades where id=$1", [oldId])).rows[0];
  const row = {
    symbol: "XAUUSD", market: "commodities", direction: "long", status: "closed",
    entry_price: 2650, exit_price: 2652, quantity: 0.2, pnl: 40, fees: 0, swap: 0,
    opened_at: "2026-10-22T09:00:00+07:00", closed_at: "2026-10-22T09:20:00+07:00",
    stop_loss: null, take_profit: null, tags: ["sl-unknown"], source: "broker_report",
    ticket: "2001", import_fingerprint: "T:2001",
    import_metadata: { version: 1, aliases: ["T:2001", "T:1002"], components: [], snapshot: null },
  };
  await rpc(initial, [{ id: oldId, expected_updated_at: current.updated_at, row }]);
  check(await scalar("select pnl::float8 as value from public.trades where id=$1", [oldId]), 40);
  check(await scalar("select notes as value from public.trades where id=$1", [oldId]), "Keep my note");
  check(await scalar("select count(*)::integer as value from public.trade_import_archive"), 1);
  check(await scalar("select (record->>'pnl')::float8 as value from public.trade_import_archive"), 10);
  check(await revision(), initial + 1);

  // Different fingerprint, stale account snapshot: unique indexes alone cannot
  // catch this. The account revision must reject it before an insert.
  await denied(() => rpc(initial, [{ id: null, expected_updated_at: null, row: { ...row, ticket: null, import_fingerprint: "S|same-trade-other-source" } }]), "40001");
  check(await scalar("select count(*)::integer as value from public.trades"), 1);
  // Entire batch rolls back on a later failure, including revision and archive.
  const before = await revision();
  await denied(() => rpc(before, [
    { id: null, expected_updated_at: null, row: { ...row, ticket: "3001", import_fingerprint: "T:3001" } },
    { id: null, expected_updated_at: null, row: { ...row, quantity: -1, import_fingerprint: "T:bad" } },
  ]), "23514");
  check(await revision(), before);
  check(await scalar("select count(*)::integer as value from public.trades"), 1);
  check(await scalar("select count(*)::integer as value from public.trade_import_archive"), 1);

  // Editing/deleting through the normal table also invalidates import plans.
  await db.query("update public.trades set notes='Edited' where id=$1", [oldId]);
  check(await revision(), before + 1);
  await denied(() => rpc(before, []), "40001");

  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  check(await scalar("select count(*)::integer as value from public.trades"), 0);
  check(await scalar("select count(*)::integer as value from public.trade_import_archive"), 0);
  await denied(() => rpc(0, [], [], account), "42501");
  await db.exec("reset role");
  await db.query("update public.licenses set status='revoked' where user_id=$1", [user]);
  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  await denied(() => rpc(0, []), "42501");
  await db.exec("reset role; set role anon");
  await denied(() => rpc(0, []), "42501");
  console.log(`PostgreSQL verification passed: ${migrations.length} migrations, ${checks} integrity/access/rollback checks.`);
} finally {
  await db.close();
}
