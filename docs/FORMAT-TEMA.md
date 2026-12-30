# Format Tema POPSNAP (untuk desainer grafis)

Tema mengubah **kulit** kiosk: warna, font, latar, dekorasi, tombol Mulai, logo. **Tata letak tidak berubah** (posisi, ukuran, urutan tombol sama). Jadi cukup siapkan aset sesuai format ini, tanpa coding.

## Cara pakai
1. Admin > **Tema** > "Unduh paket contoh".
2. Ganti isi berkas (**nama berkas jangan diubah**). Berkas yang tidak dipakai boleh dihapus; yang tidak ada = tampilan bawaan.
3. Zip ulang (berkas langsung di dalam zip: `theme.json`, folder `images/`, folder `fonts/`).
4. Admin > Tema > **Impor paket (.zip)** > baca peringatan > **Simpan**.
5. Mau balik semula: tombol **Kembalikan semua ke bawaan** > Simpan.

## Isi paket
```
theme.json
images/  bg.jpg, decor-welcome.png, start-button.png, logo.png, ...
fonts/   display.woff2, body.woff2, mono.woff2
```

## theme.json
```json
{ "format": 1, "name": "Nama tema", "colors": { "primary": "#E02843", "secondary": "#4082AE" } }
```
Warna format `#RRGGBB`. Boleh sebagian saja.

## Warna
| id | Nama | Fungsi | Bawaan |
|---|---|---|---|
| `primary` | Warna utama | Tombol utama, pil, garis penting | #E02843 |
| `secondary` | Warna latar | Dasar latar semua layar kiosk & layar Mulai (gradasi terang→gelap dibuat otomatis dari warna ini) | #4082AE |
| `ink` | Tinta (teks gelap) | Teks gelap di kartu/popup putih dan judul | #181B23 |
| `onPrimary` | Teks di atas warna utama | Tulisan pada tombol utama | #FFFFFF |
| `primaryDeep` | Merah tua | Teks penting di popup, tekanan/bayangan tombol | #B81C34 |
| `muted` | Abu teks pendukung | Teks keterangan kecil di popup & kartu putih | #55606E |
| `accent` | Aksen kuning-oranye | Tab judul, tombol Lanjut, penanda pilihan | #FDB533 |
| `accentSoft` | Aksen muda | Tab sub-judul & lencana jam | #FFEAC5 |
| `accentInk` | Teks di atas aksen | Tulisan pada tombol/tab kuning | #3A2E00 |
| `flash` | Kuning cerah | Label kecil (eyebrow), bilah kemajuan, tombol flash | #FFD23F |

4 warna pertama sama dengan Pengaturan > Tampilan (satu pengaturan, tidak bentrok).

## Font
Berkas `.woff2` (paling ringan), `.woff`, `.ttf`, atau `.otf`, maks 4 MB. Pastikan lisensi mengizinkan.
| nama berkas | Fungsi |
|---|---|
| `fonts/display.woff2` | Font judul: Judul besar & angka lencana (bawaan: Fredoka) |
| `fonts/body.woff2` | Font teks biasa: Hampir semua tulisan: tombol, popup, formulir (bawaan: Plus Jakarta Sans) |
| `fonts/mono.woff2` | Font angka/kode: Harga, kode unduh, timer, label kecil (bawaan: Space Mono) |

## Gambar
Rasio harus **sama** dengan acuan (toleransi 3%). Ukuran lebih besar boleh, lebih kecil dari 60% acuan akan buram. Format: PNG / JPG / WEBP.
| nama berkas | Acuan (px) | Jenis | Dipakai di |
|---|---|---|---|
| `images/bg.png` | 1728×1117 | JPG/PNG | Latar semua layar (landscape). Latar seluruh layar kiosk. Kalau diisi, menggantikan gradasi biru + tekstur bawaan. Layar yang punya dekorasi sendiri (Mulai, Pilih template/Bayar, Sesi foto/Editor/Hasil) menaruh dekorasinya DI ATAS latar ini. |
| `images/bg-port.png` | 1080×1800 | JPG/PNG | Latar semua layar (portrait). Sama, dipakai saat layar tegak/persegi. Kosong = memakai gambar landscape. |
| `images/decor-welcome.png` | 1728×1117 | PNG transparan | Dekorasi layar Mulai (landscape). Hiasan layar Mulai (bintang, pita, cahaya). Kalau diisi menggantikan dekorasi bawaan. PNG transparan = latar tema tetap terlihat. (Gambar latar unggahan di Tampilan > Layar Start tetap lebih diutamakan.) |
| `images/decor-welcome-port.png` | 1080×1800 | PNG transparan | Dekorasi layar Mulai (portrait). Sama, layar tegak/persegi. Kosong = memakai gambar landscape. |
| `images/decor-template.png` | 1728×1117 | PNG transparan | Dekorasi Pilih template & Pembayaran (landscape). Hiasan layar Pilih template, Galeri, Voucher, dan Pembayaran. |
| `images/decor-template-port.png` | 1080×1800 | PNG transparan | Dekorasi Pilih template & Pembayaran (portrait). Sama, layar tegak/persegi. |
| `images/decor-sesi.png` | 1728×1117 | PNG transparan | Dekorasi Sesi foto, Editor, Izin & Hasil (landscape). Hiasan layar Izin foto, Ketentuan, Sesi foto, Edit & Stiker, dan Hasil. |
| `images/decor-sesi-port.png` | 1080×1800 | PNG transparan | Dekorasi Sesi foto, Editor, Izin & Hasil (portrait). Sama, layar tegak/persegi. |
| `images/start-button.png` | 1512×444 | PNG transparan | Tombol Mulai (START). Gambar tombol besar di layar Mulai, termasuk tulisannya. Tombolnya tetap bisa diketuk di tempat yang sama. |
| `images/logo.png` | 2415×804 | PNG transparan | Logo. Logo di layar Mulai & layar lainnya (sama dengan Tampilan > Logo & nama aplikasi). Dimuat UTUH dalam kotak 3:1. |

Slot "portrait" dipakai saat layar tegak/persegi; kalau kosong, gambar landscape dipakai (dipotong "cover").

## Aturan penting
- **Latar harus gelap/cukup kontras**: tulisan di kiosk berwarna putih. Latar terang membuat tulisan tidak terbaca.
- Pusat layar (±60%) dipakai tombol & kartu; taruh hiasan di **pinggir/sudut**, jangan hal penting di tengah.
- Dekorasi (bintang, pita) berupa **gambar**, tidak ikut berubah saat warna diganti. Ganti gambarnya kalau mau serasi.
- `secondary` hanya mewarnai dasar layar Mulai. Gambar latar unggahan di Tampilan > Layar Start tetap diutamakan di layar Mulai.
- Dekorasi bawaan di paket contoh sudah berisi latar; untuk dekorasi tembus pandang pakai PNG transparan.
- Tombol Mulai: tulisan ikut dalam gambar; area ketuk tetap di posisi yang sama.
- Layar admin tidak ikut berubah font/warnanya.

## Peta layar
Mulai = decor-welcome · Pilih template, Galeri, Voucher, Bayar = decor-template · Izin foto, Ketentuan, Sesi foto, Editor, Hasil = decor-sesi · semua layar = bg.
