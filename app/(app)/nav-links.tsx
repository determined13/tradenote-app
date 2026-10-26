"use client";

import { BarChart3, Calculator, ListOrdered, Settings, Upload } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";

// `perAccount` pages read ?akun=, so the selected account stays selected when switching pages.
const LINKS = [
  { href: "/", label: "Dashboard", icon: BarChart3, perAccount: true },
  { href: "/impor", label: "Impor", icon: Upload, perAccount: false },
  { href: "/trades", label: "Trades", icon: ListOrdered, perAccount: true },
  { href: "/alat", label: "Checklist & Lot", icon: Calculator, perAccount: true },
  { href: "/pengaturan", label: "Pengaturan", icon: Settings, perAccount: false },
] as const;

export function NavLinks() {
  return (
    <Suspense fallback={<Links account={null} />}>
      <LinksForAccount />
    </Suspense>
  );
}

function LinksForAccount() {
  return <Links account={useSearchParams().get("akun")} />;
}

function Links({ account }: { account: string | null }) {
  const pathname = usePathname();
  return (
    <nav className="-mx-4 flex gap-1 overflow-x-auto px-4 text-sm sm:mx-0 sm:px-0">
      {LINKS.map(({ href, label, icon: Icon, perAccount }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        const target = perAccount && account ? `${href}?akun=${encodeURIComponent(account)}` : href;
        return (
          <Link
            key={href}
            href={target}
            aria-current={active ? "page" : undefined}
            className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 transition ${active ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}
          >
            <Icon className="size-4" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
