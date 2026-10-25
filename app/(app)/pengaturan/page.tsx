import type { Metadata } from "next";
import { Suspense } from "react";
import { getAccounts, getSettings, getTrades } from "@/lib/data";
import { AccountsSection } from "./accounts-section";
import { SettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Pengaturan · TradeNote" };

export default function PengaturanPage() {
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Pengaturan</h1>
        <p className="mt-1 text-sm text-muted">Akun trading, aturan risiko harian dan checklist sebelum entry.</p>
      </header>
      <Suspense fallback={<div className="card h-96 animate-pulse" />}>
        <Settings />
      </Suspense>
    </div>
  );
}

async function Settings() {
  const [settings, accounts, trades] = await Promise.all([getSettings(), getAccounts(), getTrades()]);
  const tradeCounts: Record<string, number> = {};
  for (const t of trades) tradeCounts[t.account_id] = (tradeCounts[t.account_id] ?? 0) + 1;
  return (
    <>
      <AccountsSection accounts={accounts} tradeCounts={tradeCounts} />
      <SettingsForm settings={settings} />
    </>
  );
}
