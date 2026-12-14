# POPSNAP Photobox: Log Pengerjaan dan Panduan Migrasi

Log ini merangkum seluruh pengerjaan per tanggal (dari riwayat git, 24 Okt - 25 Nov 2026) supaya progres mudah dilihat dan dilanjutkan oleh siapa pun. Dokumen kebutuhan produk ada di `docs/PRD.md`.

**Cara memakai log ini**
- Tambahkan entri baru di **paling atas** bagian "Log per tanggal" setiap selesai satu pekerjaan (format ada di bagian akhir).
- Nama commit asli di GitHub sering singkat ("update fitur"). Ringkasan di bawah dibuat dari isi perubahan; untuk tanggal 24 Okt - 8 Nov ringkasannya berdasarkan README dan nama berkas yang berubah, jadi lebih umum.
- Tanda **[belum teruji alat asli]** artinya kodenya ada dan lulus tes otomatis, tetapi perangkat kerasnya (kamera, printer, layar sentuh) belum dicoba di lokasi.

---

## Status saat ini (per 25 Nov 2026)

| Area | Status |
|---|---|
| Alur tamu (welcome sampai hasil + QR) | Selesai |
| Template editor + impor/ekspor dslrBooth | Selesai |
| Pembayaran (QRIS Midtrans / DOKU, voucher, tanpa bayar) | Selesai; uji kunci produksi di lokasi |
| Kamera (webcam, DSLR, Canon/Nikon SDK) | Selesai; **[belum teruji alat asli]** |
| Cetak | Selesai; **[belum teruji alat asli]** |
| Galeri (unggah, antrean, unggah manual) | Selesai |
| Sinkron kasir + pencocokan transaksi / kode link | Selesai |
| Remote Booth | Selesai; **[belum teruji alat asli]** end-to-end |
| Logo dan nama aplikasi dapat diganti | Selesai (bawaan POPSNAP) |
| Log aplikasi + log aktivitas | Selesai |
| Audit keamanan sebelum produksi | **Belum selesai** (kasir sudah, galeri & photobox belum) |

### 5 Des: kamera tidur saat menganggur, jejak macet, pilihan copy slot
- Log Studio Vintage 4 Des: live view Nikon D7100 menyala 4 jam tanpa sesi dan mati sendiri tiap 10 menit (batas live view kamera), jadi kamera "jekrek" terus saat menganggur. Penyebab: ada aliran live view terbuka yang menahan kamera. Sekarang kalau layar booth di layar Start tanpa tamu (>= 60 dtk), live view DITIDURKAN walau ada aliran terbuka; bangun otomatis begitu layar pindah dari Start, saat dipanaskan, atau jepret. Berkas: backend/lvGuard.js (shouldSleepStream), cameraBridge.js, remoteAgent.js (frontIdle), server.js.
- Jejak untuk macet "tidak bisa jepret" dan PIN lambat (penyebab pastinya BELUM terbukti dari log): backend mencatat permintaan >2 dtk (`[lambat]`), backend tersendat (`[tersendat]`), dan tiap jepret (masuk/selesai/gagal + lama). Jendela PIN (Electron) dan PIN di layar kini punya batas waktu 10 dtk dengan pesan jelas dan tidak menggantung.
- Slot foto: bila slot lebih banyak dari "Jumlah foto per sesi", deteksi menanyakan slot kelebihan copy dari foto mana (urut / selalu foto 1, 2, 3). Cek Siap Buka memperingatkan template tampil yang butuh foto lebih banyak daripada jumlah jepretan.
- Aturan tidur juga berlaku untuk mode digiCamControl. Endpoint kiosk `/api/print/unprinted` dan `/api/print/room` kini hanya dilayani dari PC booth (sama seperti `/api/print/record`).
- Lupa PIN Pembayaran: sengaja TANPA tombol di aplikasi (tombol "Lupa PIN?" dengan password akun sempat dibuat lalu dicabut). Reset lewat perintah di PC booth, aplikasi ditutup dulu: `node reset-pay-pin.js` (backend/reset-pay-pin.js, tes backend/test/reset-pay-pin.js, README). Hanya PIN yang dihapus, tercatat di Log (`payment_pin.reset_cli`).
- Cek Siap Buka mengikuti pilihan layar Start (satu template terpilih atau template favorit).
- Tes: node backend/test/lv-guard.js (aturan tidur), category-slotfill, print-upfront, payment-pin lolos; vite build lolos.
- [belum teruji alat asli] tidur/bangun live view di Nikon D7100, jendela PIN Electron, dialog copy slot di browser/exe. Setel juga di kamera: Custom Setting c4 > Live view > paling lama.

### 30 Nov 2026: QRIS DOKU lebih toleran + tombol "Cek ulang"; lubang miring; petunjuk ⌫
- `doku.queryStatus`: kode tak dikenal tapi `paidTime` terisi (dan bukan 05/06) dianggap lunas. Tes `backend/test/doku-status.js`.
- Admin > Pembayaran > Kasir Online > riwayat: tombol **Cek ulang** untuk QRIS pending/kedaluwarsa (`POST /api/cloud/transactions/:orderNo/recheck`, izin `payment.gateway`); lunas -> status diperbaiki + aktivitas `payment.qris.recheck`.
- Deteksi slot dari gambar: lubang **miring** (>= 1,5 derajat, bentuk persegi panjang) menghasilkan slot dengan `rotation` sehingga foto ikut miring; hanya kalau gambar template menutupi kanvas tanpa melar. Lubang bulat tetap kotak pembungkus. Diuji di browser dengan PNG stempel (-8 / +7 derajat).
- Layar voucher: petunjuk "Tahan tombol ⌫ untuk hapus semuanya" muncul setelah 3 karakter (keyboard layar).

### Yang masih tersisa
1. Audit keamanan galeri dan photobox, lalu perbaiki temuan kasir (mis. escape `order_no` di pop-up, daftar kunci `meta` yang boleh dari klien, `hash_equals` di webhook).
2. Uji alat asli: kamera potret / HDMI, printer, layar sentuh, dialog banyak folder di `.exe`, Remote Booth.
3. Jeda foto di mode "Foto pertama saja": menurut pemilik masih terlalu cepat (sekarang diatur lewat pengaturan Tampilan: lama tampil foto dan hitung mundur foto lain).
4. Studio "Jason's" muncul padahal token studio "EMMA": penyebab belum ketemu (perlu data dari halaman Studio galeri dan daftar token studio di kasir).
5. Rencana lama: antrean digital, galeri event gabungan, laporan analitik di dashboard pusat.

---

## Log per tanggal (terbaru di atas)

### 4 Des 2026 (siang): layar tunggu mengikuti rasio foto + pilihan deteksi slot kembar

- Layar "Foto kamu sedang disiapkan": bingkai polaroid kini mengikuti rasio foto asli (landscape/portrait/persegi) dan memuat foto utuh tanpa crop; ukuran maksimal sama seperti sebelumnya.
- Template Editor > "Deteksi slot dari gambar": bila ada lubang kembar (mis. 2 strip berdampingan) muncul dialog pilihan "Strip kiri & kanan SAMA (N foto)" atau "Semua lubang BEDA (M foto)" (sebelumnya OK/Batal biasa). Template 1 strip / tanpa kembar: tiap lubang foto sendiri, tanpa pertanyaan. Dialog ditutup = batal, tidak ada yang diubah.
- Deteksi slot juga mengikuti "Jumlah foto per sesi": bila foto berbeda yang dibutuhkan melebihi batas itu, slot di atas batas otomatis MEMAKAI ULANG foto dari nomor 1, 2, ... (urut dari atas), jadi tidak ada slot kosong; opsi di dialog diberi tanda "dibatasi N" dan toast menjelaskan. Aturan per kategori: Template Editor > Kelola Kategori, pilihan "Slot: tanya saya / kiri-kanan sama / semua beda" di tiap kategori (kolom `categories.slot_fill`, bawaan = tanya). Dialog "Isi slot foto: pilih caranya" SELALU muncul di mode "tanya saya" (opsi "Kiri & kanan SAMA" hanya bila ada pasangan lubang, toleransi 15%; opsi "Semua slot BEDA" selalu ada). Deteksi slot memakai aturan kategori template: kiri-kanan sama = langsung dikembarkan tanpa tanya (toleransi 10%), semua beda = tiap lubang foto sendiri, tanya saya = dialog di atas. Tes: backend/test/category-slotfill.js.

### 4 Des 2026: jatah cetak dihitung server (cetak otomatis + print di depan + Add Print)

- Aturan harga: cetak otomatis (Admin > Cetak > Otomatis) sudah termasuk harga template dan tidak ditagih; hanya cetak TAMBAHAN (di depan atau Add Print di akhir) yang ditagih per lembar.
- Sisa lembar tambahan yang boleh dibeli dihitung SERVER (`/api/print/room`): jatah 1 pekerjaan cetak = 9 lembar (cetak otomatis ikut memakai), batas per sesi, batas per event, dan "Jumlah cetak maksimal". Tamu tidak bisa lagi membayar lembar yang pasti terpotong; Add Print ditolak (409) bila jatah habis.
- Cetak yang sudah dibayar tapi gagal (printer error) atau terpotong batas: pesan tetap tampil dan tombol Add Print berubah jadi "Cetak ulang N×" (gratis, tanpa bayar lagi). Terpotong batas menampilkan "Tercetak X dari Y lembar. Hubungi CS."
- Perbaikan lanjutan (4 Des): tombol "Cetak ulang" hanya untuk printer gagal (bila terpotong BATAS cetak, tampil "Hubungi CS" tanpa tombol); timer layar hasil ditahan selama ada cetakan dibayar yang belum keluar (maks 3 menit lalu tutup sendiri); tes cetak/uji coba tidak lagi menghapus status "belum tercetak"; kiosk melapor ke Aktivitas ("Cetak sudah dibayar tapi belum keluar": batas tercapai / printer gagal / layar ditutup) lewat `/api/print/unprinted`; bagian cetak Rp 0 (nominal diedit di kasir) tidak lagi tampil "Cetak N× Rp 0" di photobox, kasir, Remote.
- Tes: backend/test/print-upfront.js diperluas (otomatis + beli ≤ 9, batas per event, Add Print habis = 409). **[belum teruji alat asli]**: tombol Cetak ulang dan pesan terpotong di kiosk/printer sungguhan.

### 3 Des 2026: mode "Print di depan" + PIN khusus menu Pembayaran

- **Print di depan**: Admin > Pengaturan > Cetak, centang "Mode print di depan". Di layar bayar tamu memilih jumlah cetak (0 sampai batas) dan membayar sesi + cetak sekaligus lewat satu QRIS. Total dihitung server (diskon hanya ke harga sesi, cetak tidak didiskon); batas = min(9, jumlah cetak) dikurangi cetak otomatis, dan mengikuti batas per sesi. Cetak yang sudah dibayar dicetak otomatis di layar hasil. Tombol Add Print lama tetap ada. Hanya QRIS (voucher tidak ikut). Kasir hanya melihat total; nama template diberi akhiran " + N cetak".
- **PIN Pembayaran**: kunci kedua untuk menu Pembayaran. PIN terpisah dari password akun (4-32 karakter, disimpan ter-hash), terbuka 10 menit, salah 5x diblokir 5 menit. Dijaga di server: ubah mode bayar, regenerasi API key, dan simpan pengaturan pembayaran ditolak (423) saat terkunci; API key POS disamarkan. Belum ada PIN = menu tidak terkunci. Lupa PIN: belum ada pemulihan, hubungi pemilik/teknisi.
- **Rincian cetak ke kasir & Remote (3 Des, sore)**: tx_log punya kolom `print_copies` & `print_amount` (bagian cetak dari total; sesi = total - cetak). Print di depan dan Add Print sama-sama mengisinya. Dikirim ke kasir lewat `meta.print_copies/print_amount` (tanpa migrasi di kasir), ke Remote lewat daftar transaksi. Kasir: kartu "Dari sesi", "Dari cetak", dan "TEST" (sesi + cetak, terpisah, tidak masuk pendapatan) serta rincian per baris; Remote: kartu yang sama + CSV (sesi, cetak_kopi, cetak_nominal); admin photobox: kartu "Dari cetak" di beranda + rincian di tabel transaksi.
- Tes: backend/test/payment-pin.js, backend/test/print-upfront.js; E2E browser untuk PIN lulus. **[belum teruji alat asli]**: layar pilih cetak belum dilihat di kiosk sungguhan; Remote Booth memakai spec baru `printing.upfront` (salin ke popsnap-remote/src/spec.js).

### 2 Des 2026: logo bawaan muncul saat autostart (backend belum siap)
- Penyebab: jendela dibuka 1,5 dtk setelah backend dinyalakan; saat Windows baru login backend lebih lambat, jadi gambar logo unggahan (disajikan backend) gagal dimuat, dan BrandLogo menyimpan status "gagal" selamanya (logo bawaan menetap sampai layar dibuat ulang, mis. setelah login Admin).
- Perbaikan: (1) BrandLogo mencoba memuat ulang diam-diam (2, 5, 10, lalu tiap 30 dtk) dan memakai logo unggahan begitu berhasil; (2) electron/main.js menunggu /api/settings/public menjawab (maks. 60 dtk) sebelum membuka jendela. Ikon / tooltip tray / nama di luar aplikasi sengaja tetap POPSNAP.
- Tes: backend/test/wait-backend.js; BrandLogo dicoba di Chromium (backend dinyalakan belakangan -> logo pulih tanpa pindah layar). electron/main.js butuh build ulang (build-exe.bat) & belum diuji di PC studio (restart Windows).

### 2 Des 2026: manajemen stiker (ganti kalau sama, hapus & pindah kategori massal)
- Unggah stiker: nama sama (tanpa .png, tidak peduli huruf besar/kecil) di kategori yang sama -> pilihan Ganti gambarnya (bawaan; id, kategori, urutan tetap, file lama dihapus) / Lewati / Tambah baru. Berlaku juga untuk impor folder.
- Hapus: centang beberapa stiker lalu Hapus yang dipilih; Hapus semua di tab ini / Hapus SEMUA stiker (ketik HAPUS); hapus kategori dengan atau tanpa stikernya; hapus semua kategori (+/- stikernya).
- Pindah kategori: centang beberapa lalu Pindahkan yang dipilih (atau per stiker lewat dropdown).
- API baru: POST /api/stickers/bulk-delete, /api/stickers/bulk-move ({ids}|{scope}), DELETE /api/sticker-categories/:id?withStickers=1, POST /api/sticker-categories/bulk-delete. POST /api/stickers menerima onDuplicate.
- Tes: backend/test/stickers-manage.js; dicoba end-to-end di browser (Playwright) dengan backend sungguhan.

### 1 Des 2026 (malam): kualitas foto di dalam template (jaga detail + HD)
- Penyebab "foto di template kurang jernih": bukan blur. Filter CSS (mis. Filter 3: brightness 90, contrast 125, saturate 120) memotong bayangan jadi hitam rata (kanal biru: 6% -> 59% piksel hitam pekat) + foto 2576 px diciutkan sekali jalan ke slot ~522 px (template 1200x1800).
- `frontend/src/utils/safeFilter.js` (baru): filter "jaga detail" — kontras kurva-S (tanpa clip), saturate dibatasi per piksel, bahu lembut highlight; plus pertajam tipis (luma). Dipakai composeImage (slot foto) & filterShot. LUT / blur / nama lama tetap jalur CSS. Pratinjau layar tamu (CSS) tidak diubah.
- composeImage: pengecilan foto BERTAHAP (bagi dua + quality high); parameter `scale` -> hasil akhir HD (bawaan 2x: 1200x1800 -> 2400x3600, layer ikut membesar, bayangan diskalakan). ResultScreen memakai `getQualityCfg().outScale`.
- Pengaturan baru `editor.protectDetail` (true), `editor.sharpen` (25), `editor.outputScale` (2, 1-4): Admin > Filter, Remote (spec.js).
- Tes: backend/test/safe-filter.js. Belum diuji di printer/kamera asli.

### 1 Des 2026: hemat kamera (live view tidak jekrak-jekrek terus)
- Pemicu: log studio CCTV (Canon 1100D) 26-27 Nov: pemantau "live view macet" menghidupkan ulang tiap 3,5 dtk TANPA BATAS (nomor #2800-#3300 dalam beberapa jam), tiap start/stop live view menggerakkan cermin ("cekrek"). Studio lain hanya terlihat restart wajar tiap 30 menit (batas live view Canon).
- Sekarang: (1) restart otomatis dibatasi (bawaan 3 kali berturut-turut, jeda 10/20/40 dtk), lalu BERHENTI sampai ada gambar / kamera tersambung ulang / layar baru setelah 2 menit; (2) tidak menyentuh kamera kalau kamera tidak tersambung; (3) hanya satu pemantau walau banyak layar membuka aliran (dulu STOP/START ganda); (4) live view mati sendiri saat booth menganggur (bawaan 30 dtk) dan dipanaskan sebelum layar foto (saat layar bayar / izin / pengingat, ditahan 240 dtk), jadi siap saat sesi mulai tanpa menyala terus; (5) "Display on Start Screen" tetap boleh menyala terus (pilihan admin).
- Pengaturan: Admin > Kamera > Live view > "Hemat kamera" dan Remote (kunci `camera.liveView.warmup|warmSeconds|idleOffSeconds|restartMax`). 0 = fitur mati (idleOff: tidak pernah dimatikan; restartMax: tidak pernah restart otomatis). Berkas: `backend/lvGuard.js` (baru, logika murni), `backend/cameraBridge.js`, `backend/settings.js`, `backend/remoteSpec.js` (+ salinan `popsnap-remote/src/spec.js`), `frontend/src/App.jsx` (panggil `/api/camera/dslr/liveview/warm`), `admin/settings/SettingsCamera.jsx`.
- Tes: `backend/test/lv-guard.js` (logika) dan `backend/test/camera-guard.js` (kamera palsu tanpa frame + jam palsu: 2 layar, 30 menit tanpa frame -> hanya 4 START / 1 STOP lalu diam; pulih saat gambar datang; kamera hilang -> 0 perintah; warm sekali; warm bisa dimatikan). Semua tes backend lulus; build frontend berhasil.
- [belum teruji alat asli] kamera Canon/Nikon sungguhan (apakah live view siap < 1 dtk setelah dipanaskan, perilaku setelah Auto power off kamera). Jalur digiCamControl hanya dapat mati-otomatis (tanpa panaskan / batas restart).

### 30 Nov 2026: batas waktu di Remote
Batas waktu Remote (`session.timers.*`) kini sama dengan Admin: ditambah "Waktu pembayaran habis" dan "Check your photos & Retake", label disamakan dengan istilah layar tamu. `backend/remoteSpec.js` tetap salinan persis `popsnap-remote/src/spec.js`.

### 30 Nov 2026: QRIS "kedaluwarsa" dicek ulang (pengaman uang masuk)
QRIS yang ditandai expired (24 jam terakhir, maks 20) dicek ulang ke gateway tiap 10 menit; kalau ternyata lunas, status jadi paid + peringatan di log + aktivitas `payment.qris.recovered`. Kasir sudah menerima expired -> paid (RANK di PhotoboxSyncController). Tombol keyboard layar: menu klik-kanan & gestur sentuh dimatikan supaya tahan ⌫ di layar sentuh Windows tidak terputus (belum dites di layar sentuh asli).

### 30 Nov 2026: jalan otomatis saat Windows menyala
Kotak centang "Jalan otomatis saat Windows menyala" di Admin > Alat > Aplikasi Desktop (Electron `app.setLoginItemSettings`, IPC `app:get-autostart` / `app:set-autostart`, hanya Windows dan hanya aplikasi terpasang, bukan dev). Belum dites di Windows asli.

### 29 Nov 2026: log diagnosa DOKU (kasus "sudah dibayar di DOKU tapi di aplikasi pending")
`doku.queryStatus` mencatat jawaban mentah DOKU (HTTP, responseCode, latestTransactionStatus, transactionStatusDesc, paidTime) setiap kali berubah per order; kegagalan cek status (token/tanda tangan/jaringan) yang tadinya ditelan diam-diam sekarang dicatat. Belum ada perbaikan perilaku: tunggu log kejadian nyata. Aplikasi memang tidak memakai webhook DOKU (polling `qr-mpm-query`).

### 29 Nov 2026: perbaikan keyboard layar voucher: huruf "C" tidak lagi menghapus semua
Tombol "C" di keyboard layar berfungsi sebagai "hapus semua" (dibuat untuk keyboard angka PIN) tapi ikut berlaku di keyboard huruf voucher, sehingga mengetik huruf C menghapus seluruh kode. Sekarang "hapus semua" hanya di keyboard angka (PIN). Di keyboard huruf, tombol ⌫: ketuk = hapus satu huruf, TAHAN ±0,7 detik = hapus semuanya. File: `components/OnScreenKeyboard.jsx`.

### 29 Nov 2026: semua batas waktu layar di satu tempat (Pengaturan > Batas Waktu)
Kartu baru "BATAS WAKTU SETIAP LAYAR" (Admin > Pengaturan > tab Batas Waktu): bayar, setelah "Waktu pembayaran habis" (baru, `session.timers.paymentExpired`, bawaan 30 dtk; sebelumnya terkunci), izin foto, pengingat, sesi foto (+tambah waktu, foto tampil), Check your photos & Retake, editor, layar tunggu hasil, layar hasil/QR; urut sesuai layar tamu. Mengubah nilai yang sama dengan kartu lama (bukan salinan). Perlu klik Save.

### 29 Nov 2026: waktu halaman "Check your photos" (retake) bisa diatur, bawaan 5 menit
Sebelumnya terkunci 20 detik di kode. Sekarang `session.timers.review` (bawaan 300 dtk, rentang 10-1800), diatur di Admin > Umum > Aturan Sesi Foto. Istilah di pengaturan disamakan dengan yang dilihat tamu: "Sesi foto (saat memotret)", "Check your photos & Retake", "Editor (pilih foto → filter → stiker)". Belum ada di Remote (spec Remote tidak diubah).

### 29 Nov 2026: deteksi slot: strip "hampir kembar" juga ditawarkan
Kalau lubang kiri/kanan tidak persis sama (selisih sampai 6%), deteksi tetap menawarkan mode kembar lewat dialog (OK = foto sama, Batal = tiap lubang foto sendiri).

### 28 Nov 2026: Template Baru: ukuran kertas & orientasi terdeteksi dari gambar latar
Di dialog "Template Baru", setelah memilih gambar latar, ukuran kertas, orientasi (Horizontal/Vertikal) dan DPI terisi otomatis dari rasio gambar (toleransi 2% terhadap 2x6, 4x6, 5x7, 6x8, 8x10, A4). Rasio tak dikenal → Custom dengan ukuran piksel gambar. Tetap bisa diubah manual. File: `frontend/src/admin/paperGuess.js`, tes `frontend/test/paper-guess.mjs`.

### 28 Nov 2026: Template Editor: pintasan keyboard + slot foto selalu di belakang bingkai
- **Pintasan baru**: Ctrl+C salin, Ctrl+X potong, Ctrl+V tempel (juga antar template; tempelan bergeser sedikit tiap kali), Ctrl+A pilih semua (layer tidak terkunci), Ctrl+L kunci / buka kunci, Ctrl+] / Ctrl+[ naikkan / turunkan layer. Yang sudah ada tetap: Ctrl+D duplikat, Delete / Backspace hapus, Ctrl+Z / Y undo / redo, Ctrl+S simpan, panah geser (Shift = 10x). Daftar ringkas tampil di bawah daftar layer.
- **Urutan layer**: **slot foto baru** (Photo From Booth, duplikat, tempel, hasil deteksi) otomatis diletakkan **tepat di bawah gambar template yang terkunci** (layer "Background"), jadi foto selalu di belakang bingkai dan tidak perlu diturunkan manual. Gambar / teks / bentuk baru tetap di paling atas seperti sebelumnya. Kalau belum ada gambar terkunci, perilakunya sama seperti dulu.
- Berkas: `frontend/src/admin/TemplateSlotEditor.jsx`, `slotDetect.js` (`slotInsertIndex`, `placeNewLayers`); tes `frontend/test/slot-detect.mjs`. Diuji di browser (tambah slot, Ctrl+C / V / X, Ctrl+A, Ctrl+L, urutan layer).

### 28 Nov 2026: deteksi slot foto otomatis dari gambar template
- Template Editor, panel kiri: tombol **"Deteksi slot dari gambar"**. App membaca gambar template (yang dipilih, atau gambar terbesar) dan mencari **area transparan tertutup** (lubang foto di PNG), lalu membuat slot "Photo From Booth" di posisi dan ukuran persis lubangnya. Urutan nomor: baris demi baris, kiri ke kanan. Slot diletakkan **di bawah** gambar template supaya foto tampil lewat lubang, dan **dilebarkan sedikit (±0,8% sisi pendek kanvas ke tiap sisi)** supaya tidak ada celah transparan di tepi lubang.
- Aturan: transparan yang menyentuh tepi gambar dianggap ruang kosong (cincin di luar bingkai), kecuali bentuknya persegi penuh (mis. 2 strip berdampingan tanpa margin) -> tetap lubang; **strip kembar** (tiap baris punya lubang sejajar sama ukuran, mis. 3 foto x 2 strip) ditawarkan memakai nomor foto sama sehingga pelanggan cukup memilih 3 foto; noda / lubang sangat kecil diabaikan; kalau template sudah punya slot, ditanya dulu sebelum diganti (bisa Undo). Lubang bulat / miring dibuat sebagai kotak pembungkusnya dan diberi tahu. Gambar yang sedang diputar ditolak (setel 0° dulu).
- **Tidak bekerja** kalau bagian foto di PNG diisi warna (putih / abu-abu / placeholder): tidak ada transparansi untuk dibaca; pesan jelas ditampilkan.
- Berkas: `frontend/src/admin/slotDetect.js` (baru), `TemplateSlotEditor.jsx`; tes `frontend/test/slot-detect.mjs` (`node test/slot-detect.mjs`). Diuji juga di browser: PNG strip 3 lubang -> 3 slot tepat di posisi lubang, tersimpan otomatis; dan file asli "Template papyrus music room" (1205x1796, 2 strip x 3 lubang) -> 6 slot, 3 foto. **[belum dicoba]** dengan template asli studio.

### 28 Nov 2026: QRIS "Menunggu" ikut masuk kasir + pelunasan otomatis
- **Masalah**: booth hanya mengirim transaksi berstatus **lunas** ke kasir, jadi QRIS yang masih Menunggu / Kedaluwarsa / Gagal tidak pernah muncul di kasir. Kasir sendiri sudah menerima semua status (hanya "Lunas" yang dihitung sebagai pendapatan, uji coba diberi label TEST).
- **Perbaikan**: `cloudSync.js` kini mengirim `pending`, `expired`, `failed`, dan mengirim ulang tiap status berubah (Menunggu -> Lunas / Kedaluwarsa). Status Lunas tidak pernah mundur.
- **Kenapa bisa "Menunggu"**: status QRIS hanya diperbarui saat layar pembayaran terbuka. Kalau tamu tidak jadi bayar, layar timeout / dibatalkan, internet putus, atau aplikasi ditutup, transaksi tertahan Menunggu walau di gateway sebenarnya sudah lunas atau kedaluwarsa. Webhook tidak bisa masuk karena PC booth di balik router.
- **Pelunasan otomatis**: tiap menit booth bertanya ulang ke gateway (DOKU / Midtrans) untuk QRIS yang Menunggu lebih dari 2 menit: lunas -> Lunas, kedaluwarsa -> Kedaluwarsa. Yang masih Menunggu lebih dari 20 menit (QR hanya hidup 15 menit) atau mode simulasi ditandai Kedaluwarsa. Kalau gateway tidak terjangkau, tidak menebak (menyerah setelah 1 jam).
- Berkas: `backend/cloudSync.js`, `backend/server.js`; tes `backend/test/qris-pending.js`. **[belum teruji gateway asli]**: DOKU / Midtrans sungguhan dan tampilan di kasir sungguhan.

### 27 Nov 2026: uji coba alur penuh + harga & uji coba di Remote
- **Admin > Cek Siap Buka > kartu "Uji coba alur penuh"**: booth menjalankan sendiri alur tamu dari layar awal sampai hasil akhir dengan layar dan backend asli (Start, pilih template, bayar, sesi foto, editor, hasil + unggah), lalu memberi **laporan lulus / gagal per langkah beserta waktunya** (tampil di kartu dan di layar booth).
- Pilihan: pembayaran **dilewati (gratis)** atau **QRIS sandbox / simulasi** (ditolak server kalau QRIS memakai uang asli); sesi foto **otomatis / manual / tanya saya saat sesi foto** (pada "tanya", muncul kotak pilihan "Lanjut otomatis" atau "Saya foto sendiri"); opsional **cetak 1 lembar** dan **unggah galeri**.
- Pengaman: pita oranye "MODE UJI COBA" + tombol "Hentikan uji" di semua layar; uji berhenti sendiri setelah 25 menit; tiap layar punya batas waktu (macet = langkah gagal, sesi dibatalkan).
- **Data uji dipisah**: sesi memakai id `TEST-<idUji>-xxxx` yang hanya dikenali server kalau idUji itu memang dibuat server. Sesi uji **tidak** membuat transaksi (kasir / laporan), tidak memakai voucher, dan tidak mengirim izin sosmed. Foto uji tetap tersimpan di arsip lokal. Ke galeri hanya kalau dipilih, dengan nomor transaksi `UJICOBA-xxxxxxxx`.
- **Remote Booth**: perintah baru `templates.list`, `templates.prices` (ubah harga template, atomik), `test.start` (mulai uji di layar booth; ditolak kalau ada tamu / layar kiosk tertutup), `test.last` (baca laporan). Tab baru **"Harga, Voucher & Uji"** di popsnap-remote, termasuk **membuat / melihat / membatalkan voucher dari Remote** (perintah `vouchers.create`, `vouchers.list`, `vouchers.void`; jumlah 1-20, masa berlaku, maks. pakai, catatan; tercatat di log aktivitas sebagai "remote"). `remoteSpec.js` diperbarui sama persis dengan `spec.js` di popsnap-remote.
- Berkas: `backend/testRun.js` (baru), `backend/server.js`, `backend/gallerySync.js`, `backend/remoteAgent.js`, `backend/remoteSpec.js`, `frontend/src/hooks/useTestRun.js`, `components/TestRunBanner.jsx`, `services/testRunService.js` (baru), `App.jsx`, `hooks/useRemoteLink.js`, `screens/ResultScreen.jsx`, `admin/ReadyCheckPage.jsx`, `admin/ActivityPage.jsx`; tes `backend/test/test-run.js`.
- Diuji: tes otomatis, serta uji di browser dengan kamera palsu Chromium (mode otomatis, manual, dan "tanya": semua lulus). **[belum teruji alat asli]**: kamera DSLR / webcam sungguhan, printer sungguhan (kertas keluar), unggah ke galeri sungguhan, QRIS sandbox sungguhan, dan perintah Remote lewat internet. Layar sentuh juga belum dicoba.

### 27 Nov 2026: menu Harga
- **Admin > Harga** (menu baru): tabel semua template dengan harga yang bisa diketik langsung per baris, filter (cari nama, Live / Draft, kategori), dan **aksi massal**: set jadi satu harga, naik / turun Rp atau %, pembulatan (Rp 500 / 1.000 / 5.000), gratiskan, dan "Samakan semua template Live" (untuk alur bayar dulu). Perubahan baru tersimpan setelah tombol Simpan; ada tombol Batalkan perubahan terakhir.
- Backend: `PUT /api/templates/prices` (atomik: satu harga tidak valid = tidak ada yang berubah; harga 0 sampai Rp 10.000.000; tercatat di log aktivitas sebagai "Ubah harga template (menu Harga)").
- Berkas: `PricesPage.jsx`, `AdminApp.jsx`, `ActivityPage.jsx`, `backend/server.js`; tes `backend/test/template-prices.js`.
- Harga GIF / Boomerang / Video tetap di Pengaturan (ditampilkan hanya-baca di menu Harga).

### 23-25 Nov 2026: merek aplikasi
- **Logo dan nama aplikasi dapat diganti** di Admin > Pengaturan > Tampilan. Kosong = logo dan nama POPSNAP bawaan. Dipakai di layar booth, login, header admin, dan layar pengingat.
- **Tata letak logo responsif**: logo selalu dimuat di kotak 3:1 (rasio logo bawaan) dengan `object-fit: contain`, jadi logo persegi / tinggi / lebar tidak menabrak teks di layar landscape, portrait, maupun persegi. Pratinjau di Admin memakai kotak yang sama. File: `BrandLogo.jsx`, `ReminderView.jsx`, `AdminApp.jsx`, `SettingsDisplay.jsx`.
- Tes `backend/test/brand-settings.js`; tes `session-key-restart.js` (kunci unggah sesi bertahan setelah restart).
- Dokumen `docs/PRD.md` dan `docs/PROGRESS.md` (log ini) ditambahkan.

### 22 Nov 2026: log aplikasi, filter, remote
- **Log aplikasi** (`appLog.js`): semua log disimpan per tanggal, 14 hari, rahasia disensor, bisa dibaca dari Remote Booth.
- Filter pilihan tamu (CSS / LUT) diterapkan juga ke foto mentah yang diarsipkan.
- Remote Booth: daftar pengaturan yang boleh dikendalikan diperluas (`remoteSpec.js`).
- Keyboard layar dan input kode di layar bayar disempurnakan.

### 21 Nov 2026: pengaturan alur sesi
- Halaman **Alur** (`FlowPage.jsx`): urutan langkah (disclaimer, template, bayar, izin, pengingat) bisa dinyalakan / dimatikan; `sessionMachine.js` mengikuti pengaturan itu.
- Penyesuaian layar editor dan pembayaran terkait alur.

### 20 Nov 2026: Remote Booth
- Agent `remoteAgent.js` menyambung booth KELUAR ke `popsnap-remote` (heartbeat, perintah, status layar), halaman Admin Remote, layar kunci remote, daftar aman `remoteSpec.js`. **[belum teruji alat asli]**
- Pengaturan filter dan stiker mendapat opsi baru terkait remote.

### 19 Nov 2026
- Pengaturan stiker: halaman stiker, layanan stiker, dan endpoint backend disesuaikan.

### 18 Nov 2026
- Program perantara kamera Canon dan Nikon dibangun ulang (`native/`), jembatan SDK diperbarui. **[belum teruji alat asli]**

### 17 Nov 2026
- Perbaikan backend kamera yang macet; log lebih jelas.
- Hasil cetak: salinan JPEG `print.jpg` di folder sesi (untuk driver printer), arsip dan galeri tetap `final.png`.
- Pembayaran DOKU: jawaban HTTP 200 dengan isi kosong (biasanya jaringan studio) dicoba ulang sekali, pesan error lebih jelas.
- Pembuatan QRIS yang terasa lama dipercepat.
- Pemeriksaan foto di layar sesi diperbaiki.

### 16 Nov 2026
- Ekspor / impor pengaturan antar PC booth mencakup pengaturan live view baru.

### 15 Nov 2026
- **Auto cahaya foto** (`photoLight.js`): mengukur kecerahan foto hasil jepret dan menggeser gamma ke target (terpisah dari live view).
- Durasi live dan sinkron log disempurnakan.

### 14 Nov 2026
- Keyboard layar dan input.
- **Frame mode**: bentuk bingkai live view (ikut kamera / ikut slot template / penuhi layar) dan panduan garis area dibuat konsisten dengan hasil akhir; thumbnail ikut mode.
- Tambahan di repo lain: nomor transaksi di galeri dan kode link di kasir untuk pencocokan.

### 13 Nov 2026
- Pratinjau live disempurnakan; log; filter LUT.
- Retake otomatis dan perbaikan "penyebab gagal palsu" pada unggahan.

### 12 Nov 2026
- Mode zoom dan pratinjau live; **pengiriman cepat** (antrean unggah galeri lebih cepat).
- Perbaikan unggahan hasil sesi yang gagal 413: batas dinaikkan, error JSON jelas, unggahan dipecah (final dulu, foto mentah menyusul). Jeda foto otomatis dan rotasi-mirror kamera diperbaiki, pratinjau Pengaturan memakai LiveView asli.
- Pinch-zoom (dua jari) di Editor untuk layar sentuh. **[belum teruji alat asli]**

### 11 Nov 2026
- Izin sosmed / mading per tamu; folder salinan per izin di arsip.
- Dialog pilih folder khusus (bukan "Open file") dan bisa banyak folder sekaligus saat impor template, di `.exe` lewat Electron. **[belum teruji alat asli]** Di web galeri: tampilan unggah manual dan dialog disesuaikan tema.
- Perbaikan tab GIF / Foto di halaman pelanggan galeri.

### 10 Nov 2026
- Manajemen folder dan penamaan; **Mode tanpa pembayaran**; tombol kembali dari editor template; perbaikan responsif; pemeriksaan bug dan keamanan.

### 9 Nov 2026
- Fitur voucher dan unggah; tes dan pemeriksaan bug.

### 4-8 Nov 2026
- Ekspor / impor template format dslrBooth, filter live view, zoom, cetak, pratinjau cetak dan pratinjau kamera (beberapa kali disempurnakan).

### 24 Okt - 3 Nov 2026
- Dasar aplikasi, live view, mode tanpa QR, sinkron ke kasir / galeri, berbagi ke sosmed, penataan menu Pengaturan; `.gitignore` diaktifkan, `node_modules` dan berkas keluaran dikeluarkan dari Git; pembaruan keamanan.

### Sebelum git (dari README lama)
- Alur 7 tahap dan state machine, backend Express + SQLite, template editor lalu N-layer, Midtrans QRIS, Electron `.exe`, jembatan DSLR, login multi-peran, arsip permanen, dashboard pusat, voucher, pengaturan bertab, mode GIF / Boomerang / Video, log aktivitas.

---

## Panduan migrasi: memindahkan / menyiapkan PC booth baru

### A. Apa yang perlu dipindahkan
| Data | Lokasi (aplikasi `.exe`) | Perlu? |
|---|---|---|
| Database (akun, voucher, transaksi, pengaturan) | `<POPSNAP_DATA>\db\popsnap.db` (folder AppData pengguna) | Ya, kalau mau akun dan riwayat ikut |
| Berkas `.env` (kunci pembayaran, URL sinkron) | `<POPSNAP_DATA>\.env` | Ya, **rahasia: jangan diunggah ke GitHub** |
| Hasil foto permanen | `<POPSNAP_DATA>\output` (atau `OUTPUT_DIR`) | Ya, kalau ingin arsip ikut |
| Pustaka pengaturan + template | `Pictures\POPSNAP\Settings` dan `Templates` | Ya, cara tercepat |
| Log aplikasi | `<POPSNAP_DATA>\logs` | Tidak wajib |
| Unggahan sementara | `<POPSNAP_DATA>\uploads` | Tidak (otomatis dibersihkan) |

### B. Langkah pindah ke PC baru
1. **Di PC lama**: tutup POPSNAP; salin folder `Pictures\POPSNAP`, folder data (minimal `db\`, `.env`, `output\`) ke flashdisk.
2. **Di PC baru**: pasang `POPSNAP Setup x.x.x.exe` (hasil `build-exe.bat`, tersimpan di `electron\dist\`). Jalankan sekali lalu tutup.
3. Salin kembali `Pictures\POPSNAP` ke PC baru. Kalau belum ada akun di database baru, **pengaturan dan template dipulihkan otomatis** dari folder itu saat aplikasi pertama kali dibuka. (Kunci pembayaran dan PIN sengaja tidak ada di pustaka.)
4. Bila ingin akun dan riwayat ikut: tutup aplikasi, salin `db\popsnap.db` dan `.env` ke folder data baru, lalu buka lagi.
5. Isi ulang hal yang khusus PC: kamera (webcam / digiCamControl / SDK), printer, folder ekspor, PIN, kunci pembayaran bila tidak menyalin `.env`.
6. Sambungkan sinkron: token studio dan URL galeri di **Admin > Pembayaran** (bagian sinkron kasir dan galeri); cek status sinkron kasir dan galeri.
7. Jalankan **Admin > Cek Siap Buka** dan satu sesi tes (bayar voucher, foto, QR, cetak).

### C. Alternatif tanpa menyalin database
- **Admin > Pengaturan > Ekspor** menyimpan pengaturan ke file JSON; **Impor** di PC baru memuatnya (tanpa rahasia, perangkat kamera, printer, dan folder lokal).
- **Template Editor > Export / Import** memindahkan template satu per satu (ZIP dslrBooth atau `.popsnap.json`).
- Tombol **Pulihkan dari folder** di Pengaturan memuat ulang dari `Pictures\POPSNAP` kapan saja.

### D. Menjalankan dari kode (pengembangan)
```
cd backend  && npm install && node server.js        # port 4000
cd frontend && npm install && npm run dev            # web
cd electron && npm install && npm start              # desktop (butuh frontend sudah di-build untuk produksi)
cd backend  && for t in test/*.js; do node $t; done  # tes backend
```
Variabel penting: lihat `docs/PRD.md` bagian 7. Ganti port dengan `PORT`, folder data dengan `POPSNAP_DATA`.

### E. Setelah pindah: periksa
- Nomor transaksi berikutnya melanjutkan urutan (atau sengaja mulai dari awal di PC baru dengan kode studio berbeda).
- Token studio PC baru terdaftar di kasir; nama studio di galeri benar.
- Waktu dan zona waktu PC benar (memengaruhi nomor transaksi dan laporan harian).
- Antivirus tidak memblokir program perantara kamera (`backend/sdk/*`) dan `.exe` backend.

---

## Format entri log (salin ke atas bagian "Log per tanggal")

```
### <tanggal>: <judul singkat>
- Apa yang berubah (bahasa pemilik, bukan nama berkas), lalu berkas utamanya.
- Tes yang dijalankan dan hasilnya.
- Yang belum teruji / risiko, tandai [belum teruji alat asli] bila perlu.
```

## 5 Des (lanjutan 2)
- Kamera Nikon: `LIVEVIEW_STOP` tidak lagi diulang tiap 3 dtk saat tidur (STOP ulang hanya bila ada frame baru setelah STOP terakhir). Tes: `backend/test/camera-sleep.js`.
- `[lambat]` tidak lagi mencatat long-poll `/api/remote/ui-cmd`.
- Zoom/geser: tombol "Lihat seluruh foto" di PhotoAdjustModal (foto utuh + bingkai slot, area gelap = terpotong). Batas zoom-out sudah dijaga `clampAdjust` (z minimal 1 = menutup slot).
- Live/GIF template: klip yang jauh lebih pendek dari klip lain (<40%) dianggap foto diam, tidak memendekkan Live semua slot (`utils/animate.js`).
- Editor: kalau sesi foto berakhir lebih awal (waktu habis) dan foto < slot, tombol NEXT tetap muncul begitu semua foto yang ada terpasang (dulu butuh semua slot terisi -> tamu menunggu timer editor). Slot sisa kosong.
- Timer sesi foto: waktu hanya berjalan saat menunggu tamu (idle/menunggu ketukan), berhenti saat hitung mundur/kilatan/tampil foto/jeda, jadi foto yang sedang berjalan selalu selesai dulu sebelum popup "waktu habis". Peringatan 30 detik terakhir: banner merah berkedip + timer merah. Tambah waktu tetap satu kali.
- QRIS: layar "Waktu pembayaran habis" tidak lagi menghentikan pengecekan QRIS; tamu yang membayar di detik terakhir langsung dilanjutkan ke sesi (selama layar itu masih tampil). Server sudah punya pelunasan otomatis untuk QRIS yang menggantung.
- Cek tata letak thumbnail sesi foto untuk 9-20 foto (hitungan ukuran, bukan di browser): muat di area tanpa meluber; 16+ foto thumbnail kecil (portrait tegak sekitar 47-61 px).
- Zoom/geser: pratinjau (Editor + jendela Zoom) kini menggeser FOTO UTUH seukuran cover (komponen baru `AdjustedPhoto`), sama dengan hasil akhir `composeImage`. Dulu foto sudah dipotong seukuran slot sebelum digeser, jadi geser kanan/kiri di zoom 100% memunculkan celah kosong (layar tampak abu-abu di sisi). Dicek geometri di Chromium untuk beberapa rasio foto/slot: tidak ada celah.
- Jendela Zoom & geser: tampilan bawaan sekarang foto utuh + bingkai slot (gelap = terpotong, terang = masuk slot); zoom mengubah ukuran bingkai. Tombol untuk beralih ke "Lihat hasil di slot".
- Preset pengaturan (Admin > Pengaturan > "Preset"): simpan pengaturan layar ini dengan nama (mis. "Event 1 slot", "Event 4 slot"), terapkan lagi kapan saja (dimuat ke layar, aktif setelah Save), hapus. Isi = ekspor pengaturan (tanpa pembayaran/PIN/kamera/nama printer). Disimpan di database (app_settings 'presets', maks 20), tercatat di Log. API /api/presets (izin settings.manage). Tes: backend/test/presets.js. Tampilan Admin baru lolos build, belum dicoba di browser.
- Cek Siap Buka: status printer utama & kedua dari Windows (offline / kertas habis / macet / pintu terbuka) kini jadi peringatan. Pembacaan status belum teruji di Windows asli.

## 6 Des
- Cetak GRATIS ke laporan kasir: setiap selesai mencetak, booth menghitung lembar gratis sesi itu = total tercetak (print_jobs) - lembar yang dibayar (print di depan + Add Print), simpan di tx_log.free_copies, lalu kirim ulang ke kasir (meta.free_copies, hanya hitungan, tanpa uang). Kasir menampilkannya di kartu "Cetak gratis (otomatis)" di Transaksi Photobox. Tes: backend/test/free-prints.js + PhotoboxSyncTest. Belum dicoba dengan printer & kasir asli.

## 6 Des 2026 — Log Studio CCM Music (Canon 3000D, app baru)
- nativeBridge.ensure: kamera putus TANPA pesan ERROR kini dicoba CONNECT lagi tiap 2,5 dtk (dulu tidak pernah); parameter batas waktu. `/api/camera/dslr/status` memakai batas 4 dtk (dulu menahan 12 dtk, muncul `[lambat] ... 12.0 dtk`).
- cameraBridge: `wakeAt` — saat live view bangun dari tidur, pemantau "macet" memberi waktu seperti habis START (tidak lagi memakai jatah restart #3–#5 tepat saat bangun).
- Diagnostik Live/GIF: kiosk -> POST /api/kiosk/diag -> log aplikasi (`[kiosk:result]`: klip per foto, menunggu klip, buatLive/buatGif; `[kiosk:gif-gagal]`, `[kiosk:live-gagal]`).
- Belum teruji di Canon asli. Status BUSY 0x81 yang macet butuh kamera dimatikan-nyalakan; disconnect berulang kemungkinan USB/daya/kabel.

## 7 Des 2026 — Log CCM: "macet 5877 dtk" saat bangun + diagnostik sesi foto
- Temuan: tiap bangun dari tidur, pemantau macet berjalan SEBELUM timer idle sempat membangunkan (layar sudah bukan Start) -> "live view macet 5877 dtk" + restart sia-sia (#1–#5, menghabiskan jatah). `isSleeping()` kini membangunkan langsung & mengisi `wakeAt`.
- Diagnostik kiosk -> log aplikasi: `[kiosk:sesi-fase]` (idle/countdown/await/flash/review/wait + jumlah foto), `[kiosk:jepret-gagal]`, `[kiosk:jepret-kosong]` (jepret gagal dulu diam-diam kembali ke idle).
- Belum teruji di kamera asli. Penyebab sesi 16:08 (voucher dipakai, tak ada jepretan) & 16:28 (5 foto lalu berhenti) belum bisa dipastikan dari log lama.
- Aliran live view menumpuk (log CCM 7 Des: "N aliran terbuka" 1→5, naik 1 tiap sesi): `gone` kini juga dipicu res 'close' / socket 'close' / cek `res.destroyed` di loop. Penyebab pasti belum terbukti (browser membatasi 6 koneksi per alamat; 5 aliran nyangkut + ui-cmd 20 dtk bisa membuat permintaan lain antre -> sesi 'stack'). ResultScreen: `[kiosk:hasil-mulai]`, `[kiosk:hasil-gagal]`.
- KOREKSI (diuji dengan tes): perbaikan bangun versi pertama belum benar. Akar masalah: setelah bangun, `nikonSettle` menganggap `lvOn` menyala dari frame LAMA sebelum tidur -> tidak ada LIVEVIEW_START, live view baru pulih lewat detektor "macet" (itu sebabnya "macet 5877 dtk"). Kini frame lama sebelum `sleepStopAt` diabaikan -> START langsung saat bangun; `isSleeping()` membangunkan + `wakeAt` sebelum `ref` dihitung. Tes baru di camera-sleep.js (3b bangun tanpa restart macet, 3c aliran ditutup terhitung putus, 3d maks 4 aliran serentak: yang paling lama ditutup server).

## 8 Des 2026 — Klip Live mentahan tidak boleh berfilter
- Laporan CCM: di halaman galeri, "Live" per foto (mentahan) tampil hitam-putih (filter template ikut). `animate.js`: klip mentah kini TANPA filter/LUT; hanya mirror pilihan tamu yang diikuti (sama seperti foto mentah di `sessionService`). "Live frame" (hasil template) tetap berfilter. Klip yang sudah terunggah sebelumnya tidak berubah.
- Revisi: klip Live mentah tidak dipaksa polos; mengikuti sakelar yang SUDAH ada, Pengaturan Umum > "Filter pada foto & klip Live mentah" (`general.rawFilter`, bawaan MATI = polos). Satu sakelar untuk foto mentah dan klip mentah. Label di admin & Remote diperbarui.

## 9 Des 2026 — Deteksi slot: kembar ATAS-BAWAH (strip landscape bertumpuk)
- Dulu hanya "kembar kiri-kanan" (nomor per BARIS). Template landscape: 2 strip bertumpuk (tiap strip 3 lubang berjajar) salah dinomori [1,1,1,2,2,2]. Kini ada `twinNumbersTB` ([1,2,3,1,2,3], kolom sama = foto sama) dan `twinChoices` (rekomendasi: jumlah salinan 2 menang; 2x2 ambigu ikut bentuk kanvas).
- Dialog "Isi slot foto" menawarkan "Kiri & kanan SAMA" dan/atau "Atas & bawah SAMA" (yang direkomendasikan di atas) + "Semua slot BEDA". Kategori aturan "kembar" memilih otomatis. Label kategori diubah. Perilaku kiri-kanan lama tidak berubah (tes).
- Teruji dengan gambar sintetis; belum dicoba pada template landscape asli di editor.

## 10 Des 2026 — Foto langsung tersimpan saat dijepret (salinan pengaman)
- Masalah: foto mentah baru ditulis ke disk SETELAH render berhasil (lewat /api/session/finish + /shots). Render gagal / sesi di-unlock = foto hilang.
- Kini tiap jepretan langsung dikirim ke `POST /api/session/capture-backup` (tanpa menghambat jepret, coba ulang 2x) dan ditulis ke `<folder hasil>\<tanggal>\<id sesi>\tangkapan\foto-N.jpg` (N naik terus; retake tidak menimpa). Sesi uji coba dilewati.
- Alur lama tidak berubah (final.png + raw\shot-N.jpg). Folder `tangkapan` dihapus otomatis hanya bila batch foto mentah TERAKHIR terkirim dan tidak ada kiriman yang gagal (`done:true`); selain itu dibiarkan sebagai cadangan.
- Belum ada tombol "Buat ulang hasil" / `sesi.json` (tahap berikutnya). Teruji di server (test/capture-backup.js); jepret dengan kamera asli belum dicoba.

## 10 Des 2026 — "Save as New" template tidak berfungsi (prompt() tidak didukung Electron)
- Penyebab (dugaan kuat dari kode): tombol memakai `window.prompt()` untuk nama template baru; di aplikasi desktop (Electron) prompt() tidak didukung (melempar error di luar try/catch) -> klik tidak melakukan apa-apa. Di browser biasa prompt() jalan, jadi hanya terlihat di .exe.
- Perbaikan: `admin/askText.jsx` (kotak nama bawaan aplikasi, Enter = OK, Esc = batal) dipakai oleh Save as New, ubah nama kategori stiker, ketik HAPUS (hapus semua kategori / stiker), dan ubah nama kategori filter (semua tadinya prompt()).
- Belum dicoba di .exe asli; build frontend OK.

## 11 Des 2026 — Alur sesi bisa diatur: stiker, "Check your photos", Mirror
- Pengaturan baru di Pengaturan > Sesi Foto > ATURAN SESI FOTO (dan Remote): `general.checkPhotos` (layar Check your photos di akhir sesi), `general.editorStickers` (langkah Add sticker), `general.mirrorDefault` (camera|on|off; "camera" = perilaku lama, ikut Kamera > Mirror Image), `general.mirrorChoice` (tombol Mirror/No Mirror untuk tamu; mati = disembunyikan di sesi foto & editor).
- Bawaan semuanya = perilaku lama (tidak ada yang berubah sebelum diatur). checkPhotos mati = tamu tidak bisa retake di akhir (retake saat memotret tetap ada).
- Teruji: pengaturan tersaring (test/flow-toggles.js), build frontend OK. Belum dicoba di layar sentuh asli / semua ukuran layar (portrait/landscape/persegi).

## 11 Des 2026 — Tombol Cetak di layar awal (cetak ulang dengan kode unduh)
- Pengaturan baru `printing.startButton` (Pengaturan > Cetak, di bawah Tombol Add Print; juga di Remote). Bawaan MATI.
- Layar awal: ikon printer kecil di pojok kanan bawah -> jendela `StartPrint`: ketik KODE UNDUH (10 karakter, sama dengan yang tampil di layar hasil / halaman unduh) -> pratinjau foto -> jumlah lembar -> bayar sesuai "Cara bayar cetak" (QRIS / tunai + PIN kasir / gratis; sama dengan Add Print) -> cetak. Batas cetak per sesi/event tetap berlaku. Tutup otomatis setelah 2 menit tanpa aktivitas.
- Server: `POST /api/print/lookup` (hanya loopback; kode dinormalkan; 8 kode salah/menit lalu ditahan 1 menit; sesi kedaluwarsa / bukan foto ditolak). Transaksi bayar tercatat pada sesi foto aslinya.
- Teruji: test/print-lookup.js, test/flow-toggles.js, build frontend OK. Belum dicoba di layar sentuh asli & printer asli.

## 11 Des 2026 — Booth SELALU di depan & layar penuh (aplikasi lain boleh terbuka di belakang)
- Keluhan: saat mencetak, booth ter-minimize / tertutup jendela progres cetak Windows atau driver; diminta booth tetap di depan penuh walau aplikasi lain terbuka.
- electron/main.js: pemeriksa 0,7 dtk + pemicu event `blur` / `minimize`: bila booth kehilangan fokus / ter-minimize / keluar dari layar penuh, langsung dipulihkan ke layar penuh, selalu-di-atas, dan fokus dikembalikan. Selama mencetak + 25 dtk sesudahnya dorongan ke depan dilakukan terus (popup progres sering muncul setelah pekerjaan terkirim).
- TIDAK dijaga: mode pengembangan; petugas keluar dari layar penuh lewat PIN (`kiosk:set-fullscreen` false = jendela biasa); disembunyikan ke tray; jendela PIN terbuka; dialog modal (pilih folder / simpan / pilih berkas, jendela induk non-aktif).
- BATASAN: popup datang dari Windows / driver; booth cepat kembali ke depan tapi popup mungkin terlihat sekilas. Belum dicoba dengan printer & build Electron asli.

## 11 Des 2026 — Event: satu booth = satu event berjalan (langkah 1: booth)
- Tabel `events` + kolom `event_id` di sessions / tx_log / vouchers. Sesi, transaksi & voucher BARU otomatis diberi event_id event berjalan lewat trigger SQLite (semua jalur pembuatan ikut). Data lama tetap kosong = "Tanpa event" (tidak diubah).
- Admin > Pengaturan > Sesi Foto (kartu EVENT) > panel Event: event berjalan (mulai, jumlah sesi / transaksi / omzet / cetak / voucher), "Mulai event baru" (otomatis mengakhiri yang berjalan; judul layar Start ikut nama event), "Akhiri event", daftar event sebelumnya. Opsi "Hentikan voucher dari event sebelumnya": voucher dari kasir / POS (source `api`) TIDAK dihentikan.
- Batas cetak "per event" kini dihitung sejak event berjalan dimulai (tanpa event: semua cetakan, seperti dulu).
- Payload ke kasir: `meta.event_id` + `meta.event_name`. Kasir saat ini membuang kunci itu (daftar putih BOOTH_META_KEYS), jadi aman; langkah 2 (kasir) menambahkannya + filter per event.
- API: GET /api/events, POST /api/events/start {name, stopVouchers}, POST /api/events/end (izin settings.manage). Log aktivitas: event.start / event.end.
- BELUM (langkah berikutnya): kasir (tampilkan & filter per event), galeri (kelompok per event), remote (kartu event + tombol mulai/akhiri), folder hasil per event. Teruji di server (test/events.js + uji HTTP); tampilan panel Admin belum dicoba di layar asli.

- Cetak lewat kode unduh: batas waktu bisa dipilih (Pengaturan > Cetak): "Dibatasi hari" (bawaan 7) atau "Selama file hasil masih ada". Kalau sesi sudah hilang dari database, foto dicari di folder output (popsnap-share.json + final.png), disajikan lewat /api/print/archive-image.
- Remote: kartu Event (tab "Harga, Voucher & Uji") untuk melihat / mulai / mengakhiri event booth dari jauh; perintah events.list / events.start / events.end; info "Event berjalan" ikut denyut.
- Sesi belum selesai (Alat): daftar folder arsip yang punya foto tapi tanpa final.png + "Buat ulang hasil" (render di browser dengan template, disimpan sebagai final.png); sesi.json dicatat saat foto dijepret (template terpilih).
- Lama file unduhan (uploads) bisa diatur: Pengaturan > Umum (beberapa hari / tak terbatas = 0).
- Antrean cetak: layar booth melaporkan lembar yang sedang dikirim (/api/print/queue); Electron mengirim pekerjaan cetak berurutan; tampil di info Remote.
- Nikon: setelan profil yang dijawab "tidak didukung" dilewati sampai kamera tersambung ulang; CONNECT menunggu 20 dtk (Nikon) + pesan cek yang jelas.
- Folder hasil per event: salinan (hard link) ke <folder hasil>/_EVENT/<Nama event>/<tanggal>_<sesi>/ saat event berjalan (Pengaturan > Umum > Event, bisa dimatikan).
- Kamera: Penghubung DSLR "Otomatis" (bawaan baru): deteksi merek/model dari USB (Windows PnP: VID Canon 04A9 / Nikon 04B0 / Sony 054C; model Nikon dari nama perangkat), tetap bisa pilih manual. Tombol "Cek kamera" menampilkan perangkat USB yang terbaca. [belum teruji kamera asli]
- Sesi belum selesai (tahap A): Buat ulang hasil juga membuat print.jpg dan session.gif (GIF dari foto-foto sesi; bukan Live). Tahap B/C (simpan klip live ke disk + buat ulang Live) belum.
