import { MailCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Pembayaran diterima · TradeNote" };

// Where Scalev sends buyers after paying. This page only informs: access is
// granted by the verified webhook, never by opening this page.
export default function PembayaranBerhasilPage() {
  return (
    <main className="flex min-h-full flex-1 items-center justify-center px-4 py-12">
      <div className="card w-full max-w-md p-8 text-center">
        <MailCheck className="mx-auto size-10 text-profit" />
        <h1 className="mt-4 text-2xl font-semibold">Pembayaran diterima</h1>
        <p className="mt-3 text-sm text-muted">
          License key TradeNote sedang dikirim ke email yang kamu isi saat checkout. Biasanya sampai dalam beberapa menit.
          Cek juga folder Spam atau Promosi.
        </p>
        <Link href="/masuk" className="btn-primary mt-6 w-full">
          Sudah dapat key? Masuk di sini
        </Link>
        <p className="mt-4 text-xs text-muted">
          Belum menerima email setelah 15 menit? Balas email pembelian atau hubungi admin, sebutkan nomor pesananmu.
        </p>
      </div>
    </main>
  );
}
