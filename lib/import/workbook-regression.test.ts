import { readFileSync, readdirSync } from "node:fs";
import readXlsxFile from "read-excel-file/node";
import { describe, expect, it } from "vitest";
import type { Trade } from "@/lib/types/trade";
import { extractedTradeSchema, toTradeRows, withImportOccurrences } from "./mt5";
import { fixXlsxEncoding, rowsToText, type Cell } from "./report-file";
import { planTradeImport, type ImportPlan } from "./reconcile";
import { buildSaveBatches } from "./save-batches";
import { parseStatement } from "./statement";

// Optional private fixture: no workbook or personal transaction data is checked
// into the repository. Assertions expose only counts/booleans on failure.
const fixture = process.env.TRADENOTE_REPORT_FIXTURE;
describe.skipIf(!fixture)("private workbook import regression", () => {
  it("saves every position in batches and replays without duplicates or P&L changes", async () => {
    const bytes = fixXlsxEncoding(new Uint8Array(readFileSync(fixture!)));
    const sheets = await readXlsxFile(Buffer.from(bytes));
    const statement = parseStatement(sheets.map((sheet) => rowsToText(sheet.data as Cell[][])).join("\n\n"));
    expect(statement?.format).toBe("positions");
    const trades = statement!.trades.map((t) => extractedTradeSchema.parse(t));
    const prepared = withImportOccurrences(trades);
    const rows = toTradeRows(prepared, "broker_report").rows;
    expect(rows.length).toBe(trades.length);
    const batches = buildSaveBatches(prepared, "broker_report", new Set(rows.map((r) => r.import_fingerprint!)));
    expect(batches.ok).toBe(true);
    if (!batches.ok) return;
    let saved: Trade[] = [], serial = 0;
    const apply = (plan: ImportPlan) => {
      const removed = new Set([...plan.removals.map((r) => r.id), ...plan.changes.flatMap((c) => c.id ? [c.id] : [])]);
      saved = [...saved.filter((r) => !removed.has(r.id)), ...plan.changes.map((c) => ({
        ...saved.find((r) => r.id === c.id), ...c.row,
        id: c.id ?? `fixture-${++serial}`, updated_at: `revision-${++serial}`,
      } as unknown as Trade))];
    };
    for (const batch of batches.batches) apply(planTradeImport(batch.trades, "broker_report", batch.include, saved));
    expect(saved.length).toBe(rows.length);
    const sum = (list: { pnl?: number | null }[]) => Math.round(list.reduce((s, r) => s + (r.pnl ?? 0), 0) * 100);
    expect(sum(saved) === sum(rows)).toBe(true);
    const before = sum(saved);
    let inserted = 0, updated = 0, duplicates = 0;
    for (const batch of batches.batches) {
      const plan = planTradeImport(batch.trades, "broker_report", batch.include, saved);
      inserted += plan.inserted; updated += plan.updated; duplicates += plan.duplicates;
      apply(plan);
    }
    expect(inserted).toBe(0);
    expect(updated).toBe(0);
    expect(duplicates).toBe(rows.length);
    expect(saved.length).toBe(rows.length);
    expect(sum(saved) === before).toBe(true);

    // Exercise the production RPC and JSONB round-trip too, on an isolated DB.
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
      await db.query("insert into public.licenses(email,license_key,user_id) values('fixture@example.test','TN-PRIVATE-FIXTURE-KEY',$1)", [owner]);
      await db.query("insert into public.trading_accounts(id,user_id,name) values($1,$2,'Private test')", [account, owner]);
      await db.exec("set role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
      for (let pass = 0; pass < 2; pass++) {
        for (const batch of batches.batches) {
          const persisted = (await db.query<{ record: Trade }>("select to_jsonb(t) as record from public.trades t order by id")).rows.map((r) => r.record);
          const version = (await db.query<{ revision: number }>("select trade_revision::integer as revision from public.trading_accounts where id=$1", [account])).rows[0].revision;
          const plan = planTradeImport(batch.trades, "broker_report", batch.include, persisted);
          if (pass === 1) expect(plan.changes.length + plan.removals.length).toBe(0);
          await db.query("select public.apply_trade_import($1::uuid,$2::bigint,$3::jsonb,$4::jsonb)",
            [account, version, JSON.stringify(plan.changes), JSON.stringify(plan.removals)]);
        }
      }
      const final = (await db.query<{ count: number; total: number }>("select count(*)::integer as count,round(sum(pnl)*100)::float8 as total from public.trades")).rows[0];
      expect(final.count).toBe(rows.length);
      expect(final.total === before).toBe(true);
      const archived = (await db.query<{ count: number }>("select count(*)::integer as count from public.trade_import_archive")).rows[0].count;
      expect(archived).toBe(0);
    } finally {
      await db.close();
    }
  }, 60_000);
});
