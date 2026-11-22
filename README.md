# TradeNote

Jurnal trading otomatis untuk trader MT5 HP: impor dari screenshot atau laporan broker, deteksi emosi trading otomatis, dashboard KPI, kalender P&L, checklist risiko harian dan kalkulator lot. Akses hanya untuk pembeli (email + license key).

Next.js 16 (App Router, Cache Components) · Supabase (database + login) · Groq Vision gratis + OCR lokal tesseract.js (membaca screenshot).

## Setup

1. **Isi `.env.local`.** Lihat `.env.example` untuk daftar lengkapnya.
2. **Jalankan migration** di Supabase → SQL Editor, berurutan:
   - `supabase/migrations/20261025000000_create_trades.sql`
   - `supabase/migrations/20261025010000_licenses_settings_imports.sql`
   - `supabase/migrations/20261025020000_payment_events.sql`
   - `supabase/migrations/20261025030000_idr_currency.sql`
   - `supabase/migrations/20261025040000_trading_accounts.sql`
   - `supabase/migrations/20261026000000_audit_fixes.sql`
   - `supabase/migrations/20261027000000_import_reconciliation.sql`
   - `supabase/migrations/20261027010000_legacy_import_data.sql`
   - `supabase/migrations/20261122000000_bond_market.sql`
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

Webhook diverifikasi dengan tanda tangan `X-Scalev-Hmac-Sha256`. Setiap event disimpan sekali di tabel `payment_events` (kolom `result` mencatat apa yang dilakukan). Hanya varian di `SCALEV_VARIANT_IDS` yang mendapat lisensi. `payment.failed` dicatat sebagai konflik untuk diperiksa admin; event ini tidak otomatis mencabut akses. Refund/pencabutan dilakukan melalui perintah `license -- revoke` setelah status pembayaran diperiksa. Lisensi yang terlanjur dicabut versi lama perlu dipulihkan admin bila pembayaran sudah sah.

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
npm run test:db # seluruh migrasi di PostgreSQL sementara, tanpa koneksi produksi
npm run lint
npm run build
```

Tes file XLSX pribadi dapat dijalankan tanpa menyalin datanya ke repository:

```bash
TRADENOTE_REPORT_FIXTURE="/path/ke/laporan.xlsx" npm test -- lib/import/workbook-regression.test.ts
```

Tes opsional ini menjalankan pembacaan, penyimpanan dan impor ulang lewat PostgreSQL sementara; tanpa variabel tersebut tes dilewati. Tidak ada koneksi ke database produksi.

## Catatan

- Waktu dari MT5 disimpan apa adanya sebagai WIB (UTC+7). MT5 HP menampilkan jam server broker, jadi batas hari di kalender mengikuti jam server itu.
- Screenshot yang hanya menampilkan satu jam (tanpa detail) dianggap jam tutup; jam buka disamakan. Ketuk tiap trade di MT5 sebelum screenshot agar jam buka ikut terbaca.

## Upgrade penyimpanan impor (27 Oktober 2026)

Cadangkan database terlebih dahulu. Terapkan seluruh migrasi di atas secara berurutan, lalu deploy kode baru. Uji dahulu pada salinan database: perbaikan tidak menghapus atau mengubah identitas semua data lama secara membabi buta. Migrasi skema menambahkan bukti impor, arsip, versi riwayat per akun, dan offset jam broker. Migrasi data terpisah menandai SL lama yang tidak diketahui dan membuka kembali event Lynk yang gagal karena konfigurasi.

Impor menyimpan setiap deal penutup yang diketahui dan menggabungkannya per posisi. Laporan parsial, lengkap, lalu parsial lagi tidak boleh menggandakan hasil atau mengurangi riwayat. Catatan lama hanya dicocokkan jika nomor deal/posisi dan datanya membuktikan hubungan itu. Setiap pembaruan/penggabungan mengarsipkan baris sebelumnya di `trade_import_archive`, termasuk catatan pribadi; pembaruan mempertahankan catatan pada baris utama.

Jika tiket lama tidak bisa dipetakan, atau beberapa transaksi tanpa tiket terlihat identik, impor berhenti sebelum mengubah batch tersebut. Tinjau laporan Deals lengkap dan riwayat yang bersangkutan. Jangan menghapus data lama hanya untuk membuat pesan konflik hilang. Arsip hanya boleh dipulihkan setelah dibandingkan dengan riwayat terkini; memasukkan seluruh arsip sekaligus akan menggandakan angka. Pemulihan dilakukan dengan migrasi koreksi yang ditinjau atau dari cadangan, bukan dengan menjalankan ulang kode penyimpanan lama.

Setiap batch diterapkan dalam satu transaksi. Versi riwayat per akun dan waktu perubahan baris melindungi dua impor bersamaan; kegagalan membatalkan seluruh batch. Batch sebelumnya yang sudah sukses tetap tersimpan dan dilaporkan antarmuka. Kode baru menolak menyimpan jika migrasi belum tersedia, tanpa fallback ke indeks lama.

Untuk rollback aplikasi, pertahankan skema/arsip dan gunakan versi yang tetap memahami rekonsiliasi. Jangan kembali ke penyimpanan `ignoreDuplicates` lama. Penandaan SL lama bersifat konservatif dan tidak memiliki pembalikan otomatis; gunakan cadangan sebelum migrasi bila perlu mengembalikan keadaan persis sebelumnya.

### Jam broker

Di Pengaturan → akun trading, isi offset UTC jam server broker. Angka jam asli laporan tetap dipertahankan dalam riwayat; offset dipakai untuk menentukan hari sesi dan jeda terhadap waktu sekarang. Jika broker mengubah jam musimannya, perbarui offset untuk pemeriksaan sesi saat ini. Tanpa offset, batas hari dan jeda kerugian ditandai belum diketahui sampai pengguna mengonfirmasinya secara manual.

### Memulihkan event Lynk yang dahulu diabaikan

Lengkapi `LYNK_PRODUCTS`, secret merchant, konfigurasi email dan `APP_URL`, lalu jalankan migrasi data di atas. Periksa antrean tanpa mengirim apa pun:

```bash
npm run webhook:retry
```

Setelah daftar event dan lingkungan tujuan diperiksa, kirim ulang paling banyak 500 event per eksekusi:

```bash
npm run webhook:retry -- --execute
```

Perintah hanya mengirim ulang payload pembayaran terverifikasi yang tersimpan dengan hasil `ignored_no_product_filter`; tidak membuat pembayaran baru. Pengiriman ulang mengikuti pemeriksaan webhook dan idempotensi lisensi/email yang sama. Perintah ini dapat mengirim email lisensi, jadi preview dahulu dan gunakan lingkungan yang benar. Event yang gagal tetap tersedia untuk dicoba ulang.
