// Recovery for previously verified payments ignored because LYNK_PRODUCTS was
// missing. Read-only by default; --execute resends only these stored events.
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const execute = process.argv.includes("--execute");
if (process.argv.slice(2).some((arg) => arg !== "--execute")) throw new Error("Gunakan tanpa argumen untuk preview, atau --execute untuk mengirim ulang.");
for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "APP_URL", "LYNK_MERCHANT_KEY", "LYNK_PRODUCTS"]) {
  if (!process.env[name]?.trim()) throw new Error(`Konfigurasi wajib belum terisi: ${name}`);
}
if (execute) for (const name of ["RESEND_API_KEY", "EMAIL_FROM"]) {
  if (!process.env[name]?.trim()) throw new Error(`Konfigurasi email wajib belum terisi: ${name}`);
}
const app = new URL(process.env.APP_URL);
if (app.protocol !== "https:" && !(app.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(app.hostname))) {
  throw new Error("APP_URL harus HTTPS, kecuali server lokal.");
}
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });
let count = 0, failed = 0;
for (let from = 0; ; from += 500) {
  const { data, error } = await admin.from("payment_events").select("event_id,payload,processed_at")
    .eq("source", "lynk").eq("result", "ignored_no_product_filter").order("id").range(from, from + 499);
  if (error) throw new Error(`Daftar event tidak bisa dibaca: ${error.message}`);
  // Materialise candidates before executing: processing changes their result,
  // so advancing an offset through the changing result set would skip rows.
  for (const event of data) {
    count++;
    if (event.processed_at) {
      console.log(`${event.event_id}: perlu migrasi 20261027010000 terlebih dahulu`);
      failed++;
      continue;
    }
    if (!execute) { console.log(`${event.event_id}: siap dikirim ulang`); continue; }
    // Limit execution to this page. Start again at offset zero after it changes.
    const payload = event.payload;
    const details = payload?.data?.message_data;
    if (payload?.event !== "payment.received" || !details?.refId || !payload.data.message_id || details.totals?.grandTotal == null) {
      console.log(`${event.event_id}: payload tersimpan tidak lengkap; perlu ditinjau`);
      failed++;
      continue;
    }
    const signature = createHash("sha256").update(`${details.totals.grandTotal}${details.refId}${payload.data.message_id}${process.env.LYNK_MERCHANT_KEY}`).digest("hex");
    try {
      const response = await fetch(new URL("/api/webhooks/lynk", app), {
        method: "POST", headers: { "Content-Type": "application/json", "X-Lynk-Signature": signature },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(60_000),
      });
      const result = await response.json();
      const ok = response.ok && result.ok === true && !result.replay;
      console.log(`${event.event_id}: ${ok ? "ditangani" : "belum selesai"} (HTTP ${response.status})`);
      if (!ok) failed++;
    } catch {
      failed++;
      console.log(`${event.event_id}: koneksi gagal; aman dicoba ulang`);
    }
  }
  // Keep runs bounded and reviewable. Preview lists all pages; execution handles
  // at most 500 events and can be rerun without duplicate fulfillment.
  if (execute || data.length < 500) break;
}
console.log(`${count} event diperiksa; ${failed} perlu ditinjau. ${execute ? "Maksimal 500 event per eksekusi; jalankan lagi bila masih ada antrean." : "Preview saja. Tambahkan --execute setelah daftar dan konfigurasi diperiksa."}`);
if (failed) process.exitCode = 1;
