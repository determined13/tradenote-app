import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { EmotionBadge } from "@/components/emotion-badge";
import { isOverlot, overlotThreshold } from "@/lib/analytics/insights";
import { labelEmotions } from "@/lib/analytics/psychology";
import { AccountSwitcher } from "@/components/account-switcher";
import { getSelectedAccount } from "@/lib/data";
import { dayKey, formatDateTime, formatMoney, formatNumber, pnlColor } from "@/lib/format";
import { Trash2 } from "lucide-react";
import { hapusTrade } from "./actions";
import { BulkDeleteForm } from "./bulk-delete";

/** Trades per page; emotion labels are still computed over all trades. */
const PAGE_SIZE = 200;

export const metadata: Metadata = { title: "Trades · TradeNote" };

const SOURCE_LABEL = { manual: "Manual", screenshot: "Screenshot", broker_report: "Laporan" } as const;

export default function TradesPage({ searchParams }: PageProps<"/trades">) {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Trades</h1>
        <p className="mt-1 text-sm text-muted">Setiap trade diberi label emosi otomatis dari jeda waktu dan perubahan lot.</p>
      </header>
      <Suspense fallback={<div className="card h-96 animate-pulse" />}>
        <TradeTable searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function TradeTable({ searchParams }: Pick<PageProps<"/trades">, "searchParams">) {
  const { akun, hal, tanggal } = await searchParams;
  // ?tanggal=YYYY-MM-DD shows the trades closed that day (linked from the P&L calendar).
  const day = typeof tanggal === "string" && /^\d{4}-\d{2}-\d{2}$/.test(tanggal) ? tanggal : null;
  const { accounts, account, trades } = await getSelectedAccount(akun);
  const closed = trades.filter((t) => t.status === "closed");
  const switcher = <AccountSwitcher accounts={accounts} currentId={account?.id ?? null} basePath="/trades" />;
  if (!account || closed.length === 0) {
    return (
      <>
        {switcher}
        <p className="card p-6 text-sm text-muted">
          Belum ada trade.{" "}
          <Link href="/impor" className="text-accent hover:underline">
            Impor dari screenshot MT5
          </Link>
          .
        </p>
      </>
    );
  }

  // Labels need the whole history, so filter by day after labelling.
  const all = labelEmotions(closed).reverse(); // newest first
  const labeled = day ? all.filter((t) => t.closed_at && dayKey(t.closed_at) === day) : all;
  const overlot = overlotThreshold(closed);
  const pages = Math.max(1, Math.ceil(labeled.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number(typeof hal === "string" ? hal : 1) || 1));
  const shown = labeled.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const pageHref = (p: number) => `/trades?akun=${account.id}${day ? `&tanggal=${day}` : ""}&hal=${p}`;
  const dayLabel = day
    ? new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
        new Date(`${day}T00:00:00Z`),
      )
    : null;

  return (
    <>
      {switcher}
      {day && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>
            Trade yang ditutup <span className="font-medium capitalize">{dayLabel}</span>:{" "}
            <span className="num">{labeled.length}</span>
          </span>
          <Link href={`/trades?akun=${account.id}`} className="text-accent hover:underline">
            Tampilkan semua tanggal
          </Link>
        </p>
      )}
      <BulkDeleteForm total={shown.length}>
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-muted">
              <tr className="border-b border-border">
                <th className="w-10 py-3 pl-4" />
                <th className="px-2 py-3 font-medium">Buka</th>
                <th className="px-2 py-3 font-medium">Simbol</th>
                <th className="px-2 py-3 font-medium">Arah</th>
                <th className="px-2 py-3 text-right font-medium">Lot</th>
                <th className="px-2 py-3 text-right font-medium">Entry → Exit</th>
                <th className="px-2 py-3 text-right font-medium">P&amp;L</th>
                <th className="px-2 py-3 text-right font-medium">R</th>
                <th className="px-2 py-3 font-medium">Emosi</th>
                <th className="px-2 py-3 font-medium">Sumber</th>
                <th className="w-10 px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {shown.map((t) => (
                <tr key={t.id} className="border-b border-border/60 last:border-0 hover:bg-surface-2/50">
                  <td className="py-2.5 pl-4">
                    <input
                      type="checkbox"
                      name="ids"
                      value={t.id}
                      aria-label={`Pilih trade ${t.symbol} ${formatDateTime(t.opened_at)}`}
                      className="size-4 accent-[var(--loss)]"
                    />
                  </td>
                  <td className="whitespace-nowrap px-2 py-2.5 text-muted">{formatDateTime(t.opened_at)}</td>
                  <td className="px-2 py-2.5 font-medium">{t.symbol}</td>
                  <td className={`px-2 py-2.5 ${t.direction === "long" ? "text-profit" : "text-loss"}`}>
                    {t.direction === "long" ? "Buy" : "Sell"}
                  </td>
                  <td className="num px-2 py-2.5 text-right">
                    <span className="inline-flex items-center justify-end gap-1.5">
                      {isOverlot(overlot, t) && (
                        <span title="Ukuran minimal 2× ukuran biasamu di jenis pasar ini" className="rounded border border-loss/40 px-1 font-mono text-[9px] font-semibold text-loss">
                          OVERLOT
                        </span>
                      )}
                      {formatNumber(t.quantity)}
                    </span>
                  </td>
                  <td className="num whitespace-nowrap px-2 py-2.5 text-right text-muted">
                    {formatNumber(t.entry_price, 5)} → {formatNumber(t.exit_price, 5)}
                  </td>
                  <td className={`num px-2 py-2.5 text-right font-medium ${pnlColor(t.pnl)}`}>
                    {formatMoney(t.pnl, account.currency, { sign: true })}
                  </td>
                  <td className={`num px-2 py-2.5 text-right ${pnlColor(t.r_multiple)}`}>
                    {t.r_multiple != null ? `${formatNumber(t.r_multiple)}R` : "–"}
                  </td>
                  <td className="px-2 py-2.5">
                    <div className="flex flex-col items-start gap-1">
                      <EmotionBadge emotion={t.emotion} />
                      {t.emotion !== "TENANG" && <span className="text-xs text-muted">{t.emotionReason}</span>}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-xs text-muted">{SOURCE_LABEL[t.source]}</td>
                  <td className="px-4 py-2.5">
                    <button
                      type="submit"
                      formAction={hapusTrade}
                      name="id"
                      value={t.id}
                      className="text-muted hover:text-loss"
                      aria-label={`Hapus trade ${t.symbol} ${formatDateTime(t.opened_at)}`}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </BulkDeleteForm>
      {pages > 1 && (
        <nav aria-label="Halaman trade" className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
          <span>
            Trade {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, labeled.length)} dari {labeled.length} (terbaru dulu)
          </span>
          <span className="flex items-center gap-2">
            {page > 1 && (
              <Link href={pageHref(page - 1)} className="btn-ghost px-3 py-1.5 text-sm">
                ← Lebih baru
              </Link>
            )}
            <span>
              Halaman {page} / {pages}
            </span>
            {page < pages && (
              <Link href={pageHref(page + 1)} className="btn-ghost px-3 py-1.5 text-sm">
                Lebih lama →
              </Link>
            )}
          </span>
        </nav>
      )}
    </>
  );
}
