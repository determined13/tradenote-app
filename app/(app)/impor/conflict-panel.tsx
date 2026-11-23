"use client";

import { TriangleAlert } from "lucide-react";
import { formatDateTime, formatMoney, formatNumber, pnlColor } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";
import type { SaveConflict, TradeBrief } from "./actions";

export type ConflictChoice = "replace" | "skip";

/** Rows listed in full; the rest are summarised, and default to skip unless "Ganti semua" is pressed. */
const SHOWN = 50;

const SOURCE: Record<string, string> = { screenshot: "screenshot", broker_report: "laporan", manual: "input manual" };

/**
 * Suggested choice for a clash. Overwrite only a clash that can be replaced
 * (one saved trade that is clearly the same trade) and that is listed on
 * screen; keep a saved trade from a broker report when the new data is only
 * a screenshot, since reports are exact.
 */
export function defaultChoice(conflict: SaveConflict, mode: "screenshot" | "broker_report", index: number): ConflictChoice {
  if (!conflict.replaceable || !conflict.target || index >= SHOWN) return "skip";
  if (mode === "screenshot" && conflict.target.source === "broker_report") return "skip";
  return "replace";
}

/**
 * New trades that look like trades already saved with different numbers (for
 * example an older reading of the same screenshot). For each: overwrite the
 * saved trade with the new numbers (its previous version is archived), or
 * skip the new trade and keep the saved one.
 */
export function ConflictPanel({
  conflicts,
  choices,
  currency,
  busy,
  partial,
  onChoice,
  onAll,
  onCancel,
  onSubmit,
}: {
  conflicts: SaveConflict[];
  choices: Record<string, ConflictChoice>;
  currency: AccountCurrency;
  busy: boolean;
  /** Some trades of this import were already saved before the clash. */
  partial: boolean;
  onChoice: (fingerprint: string, choice: ConflictChoice) => void;
  onAll: (choice: ConflictChoice) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const replacing = conflicts.filter((c) => c.replaceable && choices[c.fingerprint] === "replace").length;
  const anyReplaceable = conflicts.some((c) => c.replaceable);
  const withOld = conflicts.filter((c) => c.old.length > 0).length;

  return (
    <section aria-labelledby="conflict-title" className="flex flex-col gap-3 border-b border-border bg-warn/5 px-4 py-4">
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" />
        <div className="flex flex-col gap-1" aria-live="polite">
          <h3 id="conflict-title" className="text-sm font-semibold">
            {withOld} trade mirip trade lama di akun ini
          </h3>
          <p className="text-sm text-muted">
            {anyReplaceable ? (
              <>
                Biasanya ini trade yang sama yang dulu terbaca dengan angka berbeda. <span className="text-foreground">Ganti</span> memperbarui
                trade lama dengan angka baru (versi lamanya disimpan di arsip impor).{" "}
              </>
            ) : (
              "Trade baru ini mirip trade yang sudah tersimpan, tapi tidak bisa dipastikan sama. "
            )}
            <span className="text-foreground">Lewati</span> tidak menyimpan trade baru itu dan membiarkan trade lama apa adanya.{" "}
            {partial ? "Trade lain dari impor ini sudah tersimpan." : "Belum ada data yang diubah."} Akun tujuan dikunci selama memilih; tekan
            Batal untuk menggantinya.
          </p>
        </div>
      </div>

      {anyReplaceable && (
        <div className="flex flex-wrap gap-2 text-sm">
          <button type="button" disabled={busy} onClick={() => onAll("replace")} className="btn-ghost px-3 py-1.5 text-sm">
            Ganti semua yang bisa
          </button>
          <button type="button" disabled={busy} onClick={() => onAll("skip")} className="btn-ghost px-3 py-1.5 text-sm">
            Lewati semua
          </button>
        </div>
      )}

      <ul className="flex flex-col gap-2">
        {conflicts.slice(0, SHOWN).map((c) => {
          const choice = c.replaceable ? (choices[c.fingerprint] ?? "skip") : "skip";
          const legend = `${c.incoming.symbol} ${c.incoming.direction === "long" ? "Buy" : "Sell"}, tutup ${formatDateTime(c.incoming.closed_at)}`;
          return (
            <li key={c.fingerprint} className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium">
                  {c.incoming.symbol}{" "}
                  <span className={c.incoming.direction === "long" ? "text-profit" : "text-loss"}>
                    {c.incoming.direction === "long" ? "Buy" : "Sell"}
                  </span>{" "}
                  <span className="num text-muted">{formatNumber(c.incoming.quantity)} lot</span>
                </p>
                <span className="text-xs text-muted">tutup {formatDateTime(c.incoming.closed_at)}</span>
              </div>

              <dl className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
                <Numbers label="Baru" trade={c.incoming} currency={currency} />
                {c.old.map((o, i) => (
                  <Numbers
                    key={o.id ?? i}
                    label={[
                      "Lama",
                      o.source ? (SOURCE[o.source] ?? o.source) : null,
                      c.replaceable && o.id === c.target?.id ? "diperbarui jika Ganti" : null,
                    ].filter(Boolean).join(" · ")}
                    trade={o}
                    currency={currency}
                    showSymbol={o.symbol !== c.incoming.symbol || o.direction !== c.incoming.direction}
                  />
                ))}
              </dl>

              {c.old.length === 0 && <p className="text-xs text-muted">Masalah ada di data baru, bukan di trade lama: {c.reason}</p>}
              {c.old.length > 0 && !c.replaceable && (
                <p className="text-xs text-muted">
                  Tidak bisa diganti otomatis: trade lama ini mungkin trade lain, misalnya kaki TP lain dari entry yang sama atau posisi lain
                  yang ditutup bersamaan. Pilih Lewati; trade lama tetap aman.
                </p>
              )}
              {c.replaceable && c.target?.source === "broker_report" && (
                <p className="text-xs text-muted">Trade lama berasal dari laporan broker, yang biasanya lebih akurat daripada screenshot.</p>
              )}

              <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-xs" disabled={busy}>
                <legend className="sr-only">Pilihan untuk {legend}</legend>
                <label className={`flex items-center gap-1.5 ${c.replaceable ? "cursor-pointer" : "opacity-40"}`}>
                  <input
                    type="radio"
                    name={`pilihan-${c.fingerprint}`}
                    checked={choice === "replace"}
                    disabled={!c.replaceable}
                    onChange={() => onChoice(c.fingerprint, "replace")}
                    className="accent-[var(--profit)]"
                  />
                  Ganti trade lama
                </label>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name={`pilihan-${c.fingerprint}`}
                    checked={choice === "skip"}
                    onChange={() => onChoice(c.fingerprint, "skip")}
                    className="accent-[var(--profit)]"
                  />
                  Lewati (pakai yang lama)
                </label>
              </fieldset>
            </li>
          );
        })}
      </ul>
      {conflicts.length > SHOWN && (
        <p className="text-xs text-muted">
          Menampilkan {SHOWN} dari {conflicts.length} trade. Sisanya dilewati, kecuali kamu menekan Ganti semua yang bisa.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy} onClick={onSubmit} className="btn-primary">
          Simpan dengan pilihan ini
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className="btn-ghost text-sm">
          Batal
        </button>
        <span className="text-xs text-muted">
          {replacing} diganti · {conflicts.length - replacing} dilewati
        </span>
      </div>
    </section>
  );
}

function Numbers({
  label,
  trade,
  currency,
  showSymbol = false,
}: {
  label: string;
  trade: TradeBrief;
  currency: AccountCurrency;
  showSymbol?: boolean;
}) {
  return (
    <div className="flex flex-col rounded-md bg-surface-2/60 px-2 py-1.5">
      <dt className="text-muted">{label}</dt>
      {showSymbol && (
        <dd>
          {trade.symbol} {trade.direction === "long" ? "Buy" : "Sell"}
        </dd>
      )}
      <dd className="num">
        {formatNumber(trade.entry_price, 5)} → {formatNumber(trade.exit_price, 5)} ·{" "}
        <span className={`font-medium ${pnlColor(trade.pnl)}`}>{formatMoney(trade.pnl, currency, { sign: true })}</span>
      </dd>
      <dd className="text-muted">
        {formatNumber(trade.quantity)} lot · buka {formatDateTime(trade.opened_at)}
      </dd>
    </div>
  );
}
