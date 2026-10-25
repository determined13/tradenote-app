"use client";

import { BarChart3, Calculator, ListOrdered, Settings, Upload } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Dashboard", icon: BarChart3 },
  { href: "/impor", label: "Impor", icon: Upload },
  { href: "/trades", label: "Trades", icon: ListOrdered },
  { href: "/alat", label: "Checklist & Lot", icon: Calculator },
  { href: "/pengaturan", label: "Pengaturan", icon: Settings },
] as const;

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav className="-mx-4 flex gap-1 overflow-x-auto px-4 text-sm sm:mx-0 sm:px-0">
      {LINKS.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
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
