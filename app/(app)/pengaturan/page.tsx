import type { Metadata } from "next";
import { Suspense } from "react";
import { getAccounts, getSettings, getTradeCounts } from "@/lib/data";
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
  const [settings, accounts] = await Promise.all([getSettings(), getAccounts()]);
  const tradeCounts = await getTradeCounts(accounts.map((a) => a.id));
  return (
    <>
      <AccountsSection accounts={accounts} tradeCounts={tradeCounts} />
      <SettingsForm settings={settings} />
    </>
  );
}
