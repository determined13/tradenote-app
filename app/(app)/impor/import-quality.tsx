import { CircleCheck, Info, TriangleAlert } from "lucide-react";
import { formatMoney } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";
import type { ImportQuality, QualityLine } from "@/lib/import/quality";

/** Trades of this import already saved in the chosen account. */
export type DuplicateState =
  | { status: "checking" }
  | { status: "done"; count: number }
  | { status: "new" }
  | { status: "error" };

// Same grouping as the money amounts (MT5 style): 6,808.
const count = new Intl.NumberFormat("en-US");
const totalOf = (lines: QualityLine[]) => lines.reduce((s, l) => s + l.count, 0);

/** How complete the import is, shown above the preview table. */
export function ImportQualityCard({
  quality,
  duplicates,
  screenshot,
  currency,
}: {
  quality: ImportQuality;
  duplicates: DuplicateState;
  screenshot: boolean;
  /** Currency of the account the import goes to. */
  currency: AccountCurrency;
}) {
  const money = (value: number) => formatMoney(value, currency, { sign: true });
  const skipped = totalOf(quality.skipped);
  const { total } = quality;
  const totalLabel = total?.kind === "net" ? "net" : total?.kind === "gross" ? "sebelum biaya" : "terbaca";

  return (
    <div className="flex flex-col gap-3 border-b border-border px-4 py-3">
      <h3 className="text-sm font-semibold">Kualitas data</h3>
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Tile
          label="Terbaca"
          value={`${count.format(quality.read)} trade`}
          hint={quality.selected === quality.read ? "semua dipilih" : `${count.format(quality.selected)} dipilih`}
        />
        <Tile
          label="Dilewati"
          value={count.format(skipped)}
          tone={skipped ? "text-warn" : undefined}
          hint={skipped ? "rinciannya di bawah" : "tidak ada"}
        />
        <Tile
          label="Sudah ada di akun"
          value={duplicates.status === "done" ? count.format(duplicates.count) : duplicates.status === "new" ? "0" : duplicates.status === "checking" ? "…" : "–"}
          hint={
            duplicates.status === "checking"
              ? "mengecek akun ini…"
              : duplicates.status === "new"
                ? "akun baru"
                : duplicates.status === "error"
                  ? "tidak bisa dicek; duplikat tetap dilewati saat simpan"
                  : duplicates.count
                    ? "tidak disimpan dobel"
                    : "semuanya trade baru"
          }
        />
        {total ? (
          <Tile
            label="Total vs laporan"
            value={total.matches == null ? "Belum bisa dicek" : total.matches ? "Cocok" : money(total.diff)}
            icon={total.matches == null ? <Info className="size-4" /> : total.matches ? <CircleCheck className="size-4" /> : <TriangleAlert className="size-4" />}
            tone={total.matches == null ? "text-muted" : total.matches ? "text-profit" : "text-warn"}
            hint={total.matches == null ? "laporan tidak menjelaskan apakah totalnya sudah termasuk biaya" : total.matches ? `total ${totalLabel} · laporan ${money(total.reported)}` : `selisih ${totalLabel} · laporan ${money(total.reported)} · terbaca ${money(total.read)}`}
          />
        ) : (
          <Tile
            label="Total vs laporan"
            value="–"
            hint={screenshot ? "cocokkan dengan Profit di History MT5" : "laporan tidak mencetak total"}
          />
        )}
      </dl>

      {(quality.skipped.length > 0 || quality.unknown.length > 0 || quality.merged > 0 || (total && !total.matches)) && (
        <div className="flex flex-col gap-2 text-xs text-muted">
          <Lines title="Dilewati" lines={quality.skipped} />
          <Lines title="Tidak tercatat" lines={quality.unknown} />
          {quality.merged > 0 && (
            <p className="flex gap-1.5">
              <Info className="mt-px size-3.5 shrink-0" />
              {count.format(quality.merged)} trade muncul di lebih dari satu screenshot, disimpan sekali.
            </p>
          )}
          {total && total.matches === false && (
            <p className="flex gap-1.5 text-warn">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              {skipped
                ? "Selisih total biasanya berasal dari trade yang dilewati di atas."
                : "Total tidak sama dengan laporan. Cek apakah laporannya terpotong saat di-copy, lalu baca ulang."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Tile({
  label,
  value,
  hint,
  tone,
  icon,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg bg-surface-2/60 px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`num flex items-center gap-1.5 text-base font-semibold ${tone ?? ""}`}>
        {icon}
        <span className="min-w-0 break-words">{value}</span>
      </dd>
      <dd className="text-xs text-muted">{hint}</dd>
    </div>
  );
}

function Lines({ title, lines }: { title: string; lines: QualityLine[] }) {
  if (!lines.length) return null;
  return (
    <div>
      <p className="font-medium text-foreground/80">{title}</p>
      <ul className="mt-0.5 list-disc pl-4">
        {lines.map((l) => (
          <li key={l.text}>
            <span className="num">{count.format(l.count)}</span> {l.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
