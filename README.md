# TradeNote

Jurnal trading otomatis untuk trader MT5 HP: impor dari screenshot atau laporan broker, deteksi emosi trading otomatis, dashboard KPI, kalender P&L, checklist risiko harian dan kalkulator lot. Akses hanya untuk pembeli (email + license key).

Next.js 16 (App Router, Cache Components) · Supabase (database + login) · Gemini (membaca screenshot).

## Setup

1. **Isi `.env.local`.** Lihat `.env.example` untuk daftar lengkapnya.
2. **Jalankan migration** di Supabase → SQL Editor, berurutan:
   - `supabase/migrations/20261025000000_create_trades.sql`
   - `supabase/migrations/20261025010000_licenses_settings_imports.sql`
   - `supabase/migrations/20261025020000_payment_events.sql`
   - `supabase/migrations/20261025030000_idr_currency.sql`
   - `supabase/migrations/20261025040000_trading_accounts.sql`
   - `supabase/migrations/20261026000000_audit_fixes.sql`
3. **Matikan pendaftaran publik** di Supabase → Authentication → Sign In / Providers → nonaktifkan "Allow new users to sign up". Akun pembeli dibuat otomatis oleh server saat login pertama.
4. **Buat lisensi pertama** untuk tes:
   ```bash
   npm run license -- add email@kamu.com
   ```
5. `npm run dev`, buka http://localhost:3000, lalu masuk dengan email dan key tadi.

## Lisensi

Alurnya: pembeli bayar → platform mengirim webhook → server membuat license key → key dikirim ke email pembeli (Resend) → pembeli masuk dengan email + key. Akses dicek di database (RLS), jadi lisensi yang dicabut langsung kehilangan akses ke datanya.

```bash
npm run license -- add pembeli@email.com "Nama produk" --kirim   # buat key dan kirim email
npm run license -- send pembeli@email.com                        # kirim ulang email key
npm run license -- send-pending                                  # kirim semua key yang belum terkirim
npm run license -- list                                          # lihat semua lisensi
npm run license -- revoke pembeli@email.com                      # cabut akses (refund)
npm run license -- activate pembeli@email.com                    # aktifkan lagi
```

### Email (Resend)

1. Buat akun di resend.com, tambahkan dan verifikasi domainmu (Domains), lalu buat API key.
2. Isi `RESEND_API_KEY`, `EMAIL_FROM` (misalnya `TradeNote <lisensi@domainmu.com>`) dan `APP_URL`.
3. Sebelum domain terverifikasi, pakai `EMAIL_FROM=TradeNote <onboarding@resend.dev>`. Resend hanya mengirim ke email akun Resend-mu sendiri, cukup untuk tes.

Kalau email gagal terkirim, webhook membalas error sehingga platform mengirim ulang dan email dicoba lagi. Kolom `licenses.key_emailed_at` menunjukkan kapan key terkirim.

### Scalev

Butuh paket Scalev Basic atau lebih tinggi agar fitur webhook tersedia.

1. Produk: tipe Digital, akses Permanent, matikan pengiriman file/link Scalev. Salin **Unique ID varian** (`variant_...`) ke `SCALEV_VARIANT_IDS`.
2. Checkout Page: email wajib diisi. Aktifkan "Redirect to a custom URL after payment" ke `https://<domain>/pembayaran/berhasil`.
3. Settings → Developers → Webhooks: daftarkan `https://<domain>/api/webhooks/scalev` dengan event **order.created**, **payment.received** dan **payment.failed**. Salin Signing Secret ke `SCALEV_WEBHOOK_SIGNING_SECRET`.

Webhook diverifikasi dengan tanda tangan `X-Scalev-Hmac-Sha256`. Setiap event disimpan sekali di tabel `payment_events` (kolom `result` mencatat apa yang dilakukan). Hanya varian di `SCALEV_VARIANT_IDS` yang mendapat lisensi; `payment.failed` mencabut lisensi order itu.

### Lynk.id

Mengikuti [dokumentasi webhook Lynk.id](https://documenter.getpostman.com/view/3211564/2sB2cVf2Kp).

1. Lynk.id → Settings → Integrations → Webhook: isi `https://<domain>/api/webhooks/lynk`, klik **Save URL**.
2. Salin **Merchant Key** yang muncul ke `LYNK_MERCHANT_KEY`.
3. Isi `LYNK_PRODUCTS` dengan judul produk TradeNote persis seperti di Lynk.id (wajib; tanpa ini tidak ada lisensi yang dibuat, termasuk dari tombol Test URL).
4. Di konten produk (yang diterima pembeli setelah bayar), taruh link `https://<domain>/pembayaran/berhasil`.
5. Klik **Test URL**. Hasilnya tercatat di Webhook History Lynk.id dan di tabel `payment_events`. Data contoh dari Lynk.id tidak cocok dengan produkmu, jadi tidak ada lisensi yang dibuat (`result = ignored_other_product`).

Webhook diverifikasi dengan header `X-Lynk-Signature` (SHA-256 dari grandTotal + refId + message_id + merchant key). Lynk.id tidak mengirim event refund; cabut lisensi dengan `npm run license -- revoke`.

## Deteksi emosi

Dihitung dari waktu dan lot, bukan dari pengakuan trader (`lib/analytics/psychology.ts`):

- **REVENGE TRADING**: masuk ≤ 15 menit setelah trade rugi ditutup, dengan lot ≥ 1,5× lot trade rugi itu.
- **FOMO / LAYERING**: menumpuk posisi di simbol dan arah yang sama saat posisi sebelumnya masih terbuka, atau entry ulang ≤ 5 menit setelah entry sebelumnya.
- **TENANG**: selain itu.

Ambang batasnya ada di `EMOTION_RULES`.

## Perintah

```bash
npm run dev     # server development
npm test        # unit test (vitest)
npm run lint
npm run build
```

## Catatan

- Waktu dari MT5 disimpan apa adanya sebagai WIB (UTC+7). MT5 HP menampilkan jam server broker, jadi batas hari di kalender mengikuti jam server itu.
- Screenshot yang hanya menampilkan satu jam (tanpa detail) dianggap jam tutup; jam buka disamakan. Ketuk tiap trade di MT5 sebelum screenshot agar jam buka ikut terbaca.
