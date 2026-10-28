"use client";

import { Eraser, Plus, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";
import type { TradingAccount } from "@/lib/types/trade";
import { hapusAkun, kosongkanAkun, simpanAkun, type SettingsState } from "./actions";

const CURRENCIES = [
  ["USD", "USD (standar)"],
  ["USC", "USC (cent)"],
  ["IDR", "IDR (Rupiah)"],
] as const;
const BROKER_OFFSETS = Array.from({ length: 105 }, (_, index) => -720 + index * 15);
function offsetLabel(minutes: number) {
  const absolute = Math.abs(minutes);
  return `UTC${minutes < 0 ? "−" : "+"}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
}

export function AccountsSection({ accounts, tradeCounts }: { accounts: TradingAccount[]; tradeCounts: Record<string, number> }) {
  const [adding, setAdding] = useState(accounts.length === 0);

  return (
    <section id="akun" className="card flex scroll-mt-24 flex-col gap-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Akun trading</h2>
          <p className="mt-1 text-sm text-muted">
            Setiap akun MT5 punya jurnal, mata uang dan saldonya sendiri. Akun dari laporan broker dibuat otomatis saat impor.
          </p>
        </div>
        {!adding && (
          <button type="button" onClick={() => setAdding(true)} className="btn-ghost text-sm">
            <Plus className="size-4" /> Tambah akun
          </button>
        )}
      </div>

      <ul className="flex flex-col gap-3">
        {accounts.map((account) => (
          <li key={account.id}>
            <AccountForm account={account} tradeCount={tradeCounts[account.id] ?? 0} />
          </li>
        ))}
        {adding && (
          <li>
            <AccountForm onDone={() => setAdding(false)} />
          </li>
        )}
      </ul>
    </section>
  );
}

function AccountForm({ account, tradeCount = 0, onDone }: { account?: TradingAccount; tradeCount?: number; onDone?: () => void }) {
  const [state, formAction, pending] = useActionState<SettingsState, FormData>(async (prev, formData) => {
    const result = await simpanAkun(prev, formData);
    if (result.ok && !account) onDone?.();
    return result;
  }, {});

  return (
    <div className="rounded-xl border border-border p-4">
      <form
        action={formAction}
        // React resets forms after actions; keep the account values and failed-save drafts.
        onReset={(event) => event.preventDefault()}
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
      >
        <input type="hidden" name="id" value={account?.id ?? ""} />
        <Field label="Nama akun" className="lg:col-span-2">
          <input name="name" required maxLength={60} defaultValue={account?.name ?? ""} placeholder="Misalnya HFM Cent" className="input" />
        </Field>
        <Field label="Mata uang">
          <select name="currency" defaultValue={account?.currency ?? "USD"} className="input">
            {CURRENCIES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Nomor akun MT5" hint="Opsional, untuk mencocokkan laporan">
          <input name="account_number" inputMode="numeric" defaultValue={account?.account_number ?? ""} className="input num" />
        </Field>
        <Field label="Saldo awal">
          <input name="starting_balance" inputMode="decimal" defaultValue={account?.starting_balance ?? ""} placeholder="1000" className="input num" />
        </Field>
        <Field label="Batas rugi harian" hint="Kosongkan jika tidak dipakai">
          <input name="max_daily_loss" inputMode="decimal" defaultValue={account?.max_daily_loss ?? ""} placeholder="50" className="input num" />
        </Field>
        <Field label="Jam server broker (UTC)" hint="Cek selisih jam MT5 dengan UTC. Perbarui jika broker mengganti jam musim panas. Riwayat impor tetap memakai jam MT5.">
          <select name="broker_utc_offset_minutes" defaultValue={account?.broker_utc_offset_minutes ?? ""} className="input">
            <option value="">Belum diketahui</option>
            {BROKER_OFFSETS.map((offset) => <option key={offset} value={offset}>{offsetLabel(offset)}{offset === 420 ? " (WIB)" : ""}</option>)}
          </select>
        </Field>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2 lg:col-span-4 lg:justify-end lg:self-end">
          {state.ok && !pending && <span role="status" className="text-sm text-profit">Tersimpan.</span>}
          {state.error && <span role="alert" className="text-sm text-loss">{state.error}</span>}
          {!account && onDone && (
            <button type="button" onClick={onDone} className="btn-ghost text-sm">
              Batal
            </button>
          )}
          <button type="submit" disabled={pending} className="btn-primary text-sm">
            {pending ? "Menyimpan…" : account ? "Simpan" : "Tambah akun"}
          </button>
        </div>
      </form>
      {account && (
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 border-t border-border pt-3">
          {tradeCount > 0 && (
            <form
              action={kosongkanAkun}
              onSubmit={(e) => {
                if (!confirm(`Hapus semua ${tradeCount} trade di akun "${account.name}"? Akunnya tetap ada. Ini tidak bisa dibatalkan.`)) e.preventDefault();
              }}
            >
              <input type="hidden" name="id" value={account.id} />
              <button type="submit" className="flex items-center gap-1.5 text-xs text-muted hover:text-loss">
                <Eraser className="size-3.5" /> Kosongkan {tradeCount} trade
              </button>
            </form>
          )}
          <form
            action={hapusAkun}
            onSubmit={(e) => {
              const warning = tradeCount
                ? `Hapus akun "${account.name}" beserta ${tradeCount} trade di dalamnya? Ini tidak bisa dibatalkan.`
                : `Hapus akun "${account.name}"?`;
              if (!confirm(warning)) e.preventDefault();
            }}
          >
            <input type="hidden" name="id" value={account.id} />
            <button type="submit" className="flex items-center gap-1.5 text-xs text-muted hover:text-loss">
              <Trash2 className="size-3.5" /> Hapus akun{tradeCount ? ` dan ${tradeCount} trade` : ""}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

function Field({ label, hint, className = "", children }: { label: string; hint?: string; className?: string; children: React.ReactNode }) {
  return (
    <label className={`flex flex-col gap-1.5 ${className}`}>
      <span className="text-xs text-muted">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-muted">{hint}</span>}
    </label>
  );
}
