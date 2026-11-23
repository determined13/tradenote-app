import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Trade } from "@/lib/types/trade";
import { extractedTradeSchema, toTradeRows, type ExtractedTrade } from "./mt5";
import { ImportConflictError, planTradeImport, type ImportPlan, type PlanOptions } from "./reconcile";

// Runs "replace the old reading" end to end through the real apply_trade_import
// function on an isolated Postgres (PGlite) with every migration applied.

const shot = (over: Record<string, unknown>) =>
  extractedTradeSchema.parse({
    symbol: "XAUUSD", side: "sell", volume: 0.02, open_price: 4045.2, close_price: 4040.1,
    open_time: null, close_time: "2026.11.16 09:30:00", ticket: null, stop_loss: null, take_profit: null, image: 1,
    ...over,
  });
const keyOf = (t: ExtractedTrade) => toTradeRows([t], "screenshot").rows[0].import_fingerprint!;

describe("replacing an old reading in the database", () => {
  it("updates the same trade in place, keeps its stop loss, archives the old version, and leaves split legs alone", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    try {
      await db.exec(`create role anon; create role authenticated; create schema auth;
        create table auth.users(id uuid primary key);
        create function auth.uid() returns uuid language sql stable as
          $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
        grant usage on schema auth to authenticated,anon;`);
      const folder = new URL("../../supabase/migrations/", import.meta.url);
      for (const file of readdirSync(folder).filter((f) => f.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(new URL(file, folder), "utf8"));
      }
      const owner = "11111111-1111-4111-8111-111111111111", account = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      await db.query("insert into auth.users(id) values($1)", [owner]);
      await db.query("insert into public.licenses(email,license_key,user_id) values('fixture@example.test','TN-REPLACE-FIXTURE-KEY',$1)", [owner]);
      await db.query("insert into public.trading_accounts(id,user_id,name,currency) values($1,$2,'Akun IDR','IDR')", [account, owner]);
      await db.exec("set role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);

      const persisted = async () =>
        (await db.query<{ record: Trade }>("select to_jsonb(t) as record from public.trades t order by closed_at, id")).rows.map((r) => r.record);
      const apply = async (plan: ImportPlan) => {
        const version = (await db.query<{ revision: number }>("select trade_revision::integer as revision from public.trading_accounts where id=$1", [account])).rows[0].revision;
        await db.query("select public.apply_trade_import($1::uuid,$2::bigint,$3::jsonb,$4::jsonb)",
          [account, version, JSON.stringify(plan.changes), JSON.stringify(plan.removals)]);
      };
      const plan = async (trades: ExtractedTrade[], options: PlanOptions = {}) =>
        planTradeImport(trades, "screenshot", trades.map(keyOf), await persisted(), options);

      // 1. An older reading of the trade, with the Rupiah profit cut to 250 and a stop loss.
      const oldReading = shot({ profit: 250, stop_loss: 4050 });
      await apply(await plan([oldReading]));
      const [old] = await persisted();
      expect(old).toMatchObject({ pnl: 250, stop_loss: 4050 });

      // 2. The corrected reading clashes, naming that trade as the one to overwrite.
      const newReading = shot({ profit: 250000 });
      const clash = await plan([newReading]).then(() => null, (error: unknown) => error);
      expect(clash).toBeInstanceOf(ImportConflictError);
      const conflict = (clash as ImportConflictError).conflicts[0];
      expect(conflict).toMatchObject({ replaceable: true });
      expect(conflict.target?.id).toBe(old.id);

      // 3. The user chooses "Ganti": same row, new numbers, stop loss kept, old version archived.
      const replace = await plan([newReading], { replace: new Map([[keyOf(newReading), old.id]]) });
      expect(replace).toMatchObject({ inserted: 0, updated: 1, replaced: 1, removals: [] });
      await apply(replace);
      const after = await persisted();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: old.id, pnl: 250000, stop_loss: 4050, import_fingerprint: keyOf(newReading) });
      expect(after[0].tags).not.toContain("sl-unknown");
      const archive = (await db.query<{ reason: string; pnl: number }>(
        "select reason, (record->>'pnl')::float8 as pnl from public.trade_import_archive",
      )).rows;
      expect(archive).toEqual([{ reason: "updated_import_evidence", pnl: 250 }]);

      // 4. Importing the corrected screenshot again changes nothing.
      expect(await plan([newReading])).toMatchObject({ duplicates: 1, inserted: 0, updated: 0, changes: [], removals: [] });

      // 5. Split take-profit legs of one entry: re-importing one leg never offers to overwrite the other.
      const tp1 = shot({ side: "buy", open_price: 4000, close_price: 4010, open_time: "2026.11.17 09:00:00", close_time: "2026.11.17 09:10:00", profit: 200000 });
      const tp2 = shot({ side: "buy", open_price: 4000, close_price: 4030, open_time: "2026.11.17 09:00:00", close_time: "2026.11.17 09:20:00", profit: 600000 });
      // Both legs arrive in one import (one screenshot or report), as they usually do.
      await apply(await plan([tp1, tp2]));
      const before = await persisted();
      const legs = before.filter((t) => t.direction === "long");
      expect(legs).toHaveLength(2);
      const again = await plan([tp2], { replace: new Map([[keyOf(tp2), legs[0].id]]) }).then(() => null, (error: unknown) => error);
      if (again) {
        expect(again).toBeInstanceOf(ImportConflictError);
        expect((again as ImportConflictError).conflicts.every((c) => !c.replaceable)).toBe(true);
      }
      expect(await persisted()).toEqual(before);
    } finally {
      await db.close();
    }
  }, 60_000);
});
