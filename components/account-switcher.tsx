import { Settings2 } from "lucide-react";
import Link from "next/link";
import type { TradingAccount } from "@/lib/types/trade";

const CURRENCY_LABEL = { USD: "USD", USC: "USC", IDR: "IDR" } as const;

/** Tabs to switch between trading accounts. Keeps the page, changes ?akun=. */
export function AccountSwitcher({
  accounts,
  currentId,
  basePath,
}: {
  accounts: TradingAccount[];
  currentId: string | null;
  basePath: string;
}) {
  if (!accounts.length) return null;
  return (
    <nav aria-label="Akun trading" className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      {accounts.map((a) => {
        const active = a.id === currentId;
        return (
          <Link
            key={a.id}
            href={`${basePath}?akun=${a.id}`}
            aria-current={active ? "page" : undefined}
            className={`flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${active ? "border-accent/60 bg-accent/10 text-foreground" : "border-border text-muted hover:text-foreground"}`}
          >
            <span className="max-w-48 truncate">{a.name}</span>
            <span className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted">{CURRENCY_LABEL[a.currency]}</span>
          </Link>
        );
      })}
      <Link href="/pengaturan#akun" className="flex shrink-0 items-center gap-1 px-2 py-1.5 text-xs text-muted hover:text-foreground">
        <Settings2 className="size-3.5" /> Kelola akun
      </Link>
    </nav>
  );
}
