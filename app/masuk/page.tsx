import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Masuk · TradeNote" };

export default function MasukPage({ searchParams }: PageProps<"/masuk">) {
  return (
    <main className="flex min-h-full flex-1 items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <p className="font-mono text-xs tracking-[0.3em] text-profit">TRADENOTE</p>
          <h1 className="mt-3 text-2xl font-semibold">Masuk ke jurnal trading</h1>
          <p className="mt-2 text-sm text-muted">
            Pakai email yang kamu gunakan saat membeli dan license key yang kamu terima.
          </p>
        </div>

        <div className="card p-6">
          <Suspense>
            <LicenseNotice searchParams={searchParams} />
          </Suspense>
          <LoginForm />
        </div>
      </div>
    </main>
  );
}

async function LicenseNotice({ searchParams }: Pick<PageProps<"/masuk">, "searchParams">) {
  const { lisensi } = await searchParams;
  if (lisensi !== "nonaktif") return null;
  return (
    <p className="mb-4 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-sm text-warn">
      Lisensi untuk akun ini tidak aktif. Masuk dengan license key yang aktif, atau hubungi admin.
    </p>
  );
}
