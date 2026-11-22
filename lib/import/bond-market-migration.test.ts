import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Runs every migration on an isolated Postgres (PGlite) and checks that the
// trades table accepts the new "bonds" market, and still rejects unknown ones.
describe("bond market migration", () => {
  it("accepts bonds after the migration, and is safe to run twice", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    try {
      await db.exec(`create role anon; create role authenticated; create schema auth;
        create table auth.users(id uuid primary key);
        create function auth.uid() returns uuid language sql stable as
          $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
        grant usage on schema auth to authenticated,anon;`);
      const folder = new URL("../../supabase/migrations/", import.meta.url);
      const files = readdirSync(folder).filter((f) => f.endsWith(".sql")).sort();
      for (const file of files) await db.exec(readFileSync(new URL(file, folder), "utf8"));
      // Running the newest migration again must not fail.
      await db.exec(readFileSync(new URL("20261122000000_bond_market.sql", folder), "utf8"));

      const owner = "11111111-1111-4111-8111-111111111111", account = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      await db.query("insert into auth.users(id) values($1)", [owner]);
      await db.query("insert into public.trading_accounts(id,user_id,name) values($1,$2,'Bonds')", [account, owner]);
      const insert = (market: string) =>
        db.query(
          `insert into public.trades(user_id, account_id, symbol, market, direction, status, entry_price, exit_price, quantity, pnl, opened_at, closed_at)
           values($1,$2,'US10Y',$3,'long','closed',4.1,4.2,1,10,now(),now())`,
          [owner, account, market],
        );
      await expect(insert("bonds")).resolves.toBeTruthy();
      await expect(insert("stocks")).resolves.toBeTruthy();
      await expect(insert("shares")).rejects.toThrow(/trades_market_check/);
    } finally {
      await db.close();
    }
  }, 60_000);
});
