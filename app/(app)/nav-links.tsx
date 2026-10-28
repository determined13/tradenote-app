"use client";

import { BarChart3, Calculator, ListOrdered, Settings, Upload } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

// Keep account context even while visiting import/settings, which do not display account tabs.
const LINKS = [
  { href: "/", label: "Dashboard", icon: BarChart3 },
  { href: "/impor", label: "Impor", icon: Upload },
  { href: "/trades", label: "Trades", icon: ListOrdered },
  { href: "/alat", label: "Checklist & Lot", icon: Calculator },
  { href: "/pengaturan", label: "Pengaturan", icon: Settings },
] as const;

export function NavLinks() {
  return (
    <Suspense fallback={<Links account={null} />}>
      <LinksForAccount />
    </Suspense>
  );
}

function LinksForAccount() {
  const raw = useSearchParams().get("akun");
  const account = raw && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(raw) ? raw : null;
  const [remembered, setRemembered] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const supabase = getSupabaseBrowserClient();
    const restore = (userId: string | null) => {
      if (!live) return;
      if (!userId) return setRemembered(null);
      try {
        const key = `tradenote:selected-account:v1:${userId}`;
        if (account) sessionStorage.setItem(key, account);
        const saved = account ?? sessionStorage.getItem(key);
        setRemembered(saved && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(saved) ? saved : null);
      } catch {
        setRemembered(account);
      }
    };
    void supabase.auth.getClaims().then(({ data }) => restore(data?.claims?.sub ?? null)).catch(() => restore(null));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => restore(session?.user.id ?? null));
    return () => {
      live = false;
      listener.subscription.unsubscribe();
    };
  }, [account]);

  return <Links account={account ?? remembered} />;
}

function Links({ account }: { account: string | null }) {
  const pathname = usePathname();
  return (
    <nav className="-mx-4 flex gap-1 overflow-x-auto px-4 text-sm sm:mx-0 sm:px-0">
      {LINKS.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        const target = account ? `${href}?akun=${encodeURIComponent(account)}` : href;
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
