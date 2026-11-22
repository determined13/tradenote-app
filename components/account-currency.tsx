"use client";

import { useTransition } from "react";
import { ubahMataUangAkun } from "@/app/(app)/pengaturan/actions";
import type { AccountCurrency } from "@/lib/types/trade";

const OPTIONS = [
  ["IDR", "IDR · Rupiah"],
  ["USD", "USD · Dollar"],
  ["USC", "USC · Cent"],
] as const;

/**
 * Account currency toggle on the dashboard. Every amount on the page (KPI,
 * calendar, emotions, journal) follows it. It changes the label only: amounts
 * are not converted.
 */
export function AccountCurrency({ accountId, currency }: { accountId: string; currency: AccountCurrency }) {
  const [saving, startSaving] = useTransition();
  return (
    <form className="flex flex-wrap items-center gap-2 text-sm" action={(formData) => startSaving(() => ubahMataUangAkun(formData))}>
      <input type="hidden" name="id" value={accountId} />
      <span className="text-muted">Mata uang akun:</span>
      <div className="inline-flex rounded-lg border border-border bg-surface p-1">
        {OPTIONS.map(([code, label]) => (
          <button
            key={code}
            type="submit"
            name="currency"
            value={code}
            disabled={saving || code === currency}
            aria-pressed={code === currency}
            className={`rounded-md px-3 py-1 transition disabled:cursor-default ${code === currency ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <span className="text-xs text-muted">{saving ? "Menyimpan…" : "Hanya mengganti satuan, angka tidak dikonversi."}</span>
    </form>
  );
}
