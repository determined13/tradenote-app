import type { Metadata } from "next";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth";
import { ImportClient } from "./import-client";

export const metadata: Metadata = { title: "Impor trade · TradeNote" };

// Reading screenshots with the AI can take a while, so allow the import
// Server Actions up to 2 minutes.
export const maxDuration = 120;

export default function ImporPage() {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Impor trade</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Upload laporan History MT5 (HTML atau Excel dari MT5 PC), paste email laporan harian broker, atau upload screenshot tab History dari MT5 HP. Semua trade dibaca otomatis,
          kamu cek sebentar, lalu simpan. Tidak perlu ketik satu per satu.
        </p>
      </header>
      <Suspense fallback={<p className="text-sm text-muted">Menyiapkan impor…</p>}>
        <UserImport />
      </Suspense>
      <p className="text-xs text-muted">
        Tips: di MT5 HP buka History → Posisi, lalu ketuk tiap trade agar waktu buka, S/L dan ID posisi ikut terlihat.
        Jam dibaca apa adanya, sama seperti yang tampil di MT5 (jam server broker).
      </p>
    </div>
  );
}

async function UserImport() {
  const { user } = await requireUser();
  return <ImportClient userScope={user.id} />;
}
