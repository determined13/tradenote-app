import { LogOut } from "lucide-react";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth";
import { keluar } from "../masuk/actions";
import { NavLinks } from "./nav-links";

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="border-b border-border bg-surface/60 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center justify-between gap-4">
            <span className="font-mono text-xs tracking-[0.3em] text-profit">TRADENOTE</span>
            <Suspense>
              <UserMenu className="flex sm:hidden" />
            </Suspense>
          </div>
          <NavLinks />
          <Suspense>
            <UserMenu className="hidden sm:flex" />
          </Suspense>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-8">{children}</main>
    </div>
  );
}

/** `className` sets when it is visible, e.g. "flex sm:hidden". */
async function UserMenu({ className }: { className: string }) {
  const { user } = await requireUser();
  return (
    <form action={keluar} className={`items-center gap-3 text-sm ${className}`}>
      <span className="max-w-40 truncate text-muted" title={user.email}>
        {user.email}
      </span>
      <button type="submit" className="flex items-center gap-1.5 text-muted hover:text-loss" aria-label="Keluar">
        <LogOut className="size-4" />
        <span className="hidden lg:inline">Keluar</span>
      </button>
    </form>
  );
}
