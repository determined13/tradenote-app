"use client";

import { useActionState } from "react";
import type { TraderSettings } from "@/lib/types/trade";
import { simpanPengaturan, type SettingsState } from "./actions";

export function SettingsForm({ settings }: { settings: TraderSettings }) {
  const [state, formAction, pending] = useActionState<SettingsState, FormData>(simpanPengaturan, {});

  return (
    <form action={formAction} className="flex flex-col gap-6">
      <fieldset className="card grid gap-4 p-5 sm:grid-cols-2">
        <legend className="sr-only">Akun</legend>
        <h2 className="font-semibold sm:col-span-2">Akun</h2>
        <Field label="Mata uang akun" hint="Samakan dengan mata uang saldo di MT5.">
          <select name="account_currency" defaultValue={settings.account_currency} className="input">
            <option value="USD">USD (akun standar)</option>
            <option value="USC">USC (akun cent)</option>
            <option value="IDR">IDR (Rupiah)</option>
          </select>
        </Field>
        <Field label="Saldo awal" hint="Dipakai untuk equity curve dan drawdown dalam persen.">
          <input name="starting_balance" inputMode="decimal" defaultValue={settings.starting_balance ?? ""} placeholder="1000" className="input num" />
        </Field>
      </fieldset>

      <fieldset className="card grid gap-4 p-5 sm:grid-cols-3">
        <legend className="sr-only">Aturan risiko harian</legend>
        <h2 className="font-semibold sm:col-span-3">Aturan risiko harian</h2>
        <Field label="Risiko per trade (%)">
          <input name="risk_per_trade_pct" inputMode="decimal" required defaultValue={settings.risk_per_trade_pct} className="input num" />
        </Field>
        <Field label="Batas rugi harian" hint="Kosongkan jika tidak dipakai.">
          <input name="max_daily_loss" inputMode="decimal" defaultValue={settings.max_daily_loss ?? ""} placeholder="50" className="input num" />
        </Field>
        <Field label="Maksimal trade per hari" hint="Kosongkan jika tidak dipakai.">
          <input name="max_trades_per_day" inputMode="numeric" defaultValue={settings.max_trades_per_day ?? ""} placeholder="5" className="input num" />
        </Field>
      </fieldset>

      <fieldset className="card flex flex-col gap-3 p-5">
        <legend className="sr-only">Checklist sebelum entry</legend>
        <h2 className="font-semibold">Checklist sebelum entry</h2>
        <Field label="Satu aturan per baris (maks 20)">
          <textarea name="checklist" rows={7} defaultValue={settings.checklist.join("\n")} className="input" />
        </Field>
      </fieldset>

      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className="btn-primary">
          {pending ? "Menyimpan…" : "Simpan pengaturan"}
        </button>
        {state.ok && !pending && <span role="status" className="text-sm text-profit">Tersimpan.</span>}
        {state.error && <span role="alert" className="text-sm text-loss">{state.error}</span>}
      </div>
    </form>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm text-muted">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}
