// Daftar warna, font, dan slot gambar tema POPSNAP (TANPA import gambar, supaya bisa dipakai tes & halaman admin).
// Satu sumber kebenaran untuk: nama berkas di paket tema, ukuran piksel acuan, dan keterangan untuk desainer.
// Backend punya salinan id-nya di backend/themeSlots.js (dijaga sama oleh backend/test/theme-settings.js).
//
// legacy: 4 warna pertama sudah ada di Tampilan > Layar penuh & warna (display.colors). Halaman Tema membaca/menulis tempat yang SAMA,
// jadi tidak ada dua pengaturan yang bertabrakan.

export const THEME_COLORS = [
  { id: "primary", legacy: "primary", label: "Warna utama", hint: "Tombol utama, pil, garis penting", def: "#E02843", css: "--pop-pink" },
  { id: "secondary", legacy: "secondary", label: "Warna latar", hint: "Dasar latar semua layar kiosk & layar Mulai (gradasi terang→gelap dibuat otomatis dari warna ini)", def: "#4082AE", css: "--pop-purple" },
  { id: "ink", legacy: "background", label: "Tinta (teks gelap)", hint: "Teks gelap di kartu/popup putih dan judul", def: "#181B23", css: "--pop-dark" },
  { id: "onPrimary", legacy: "buttonText", label: "Teks di atas warna utama", hint: "Tulisan pada tombol utama", def: "#FFFFFF", css: "--pop-on-pink" },
  { id: "primaryDeep", label: "Merah tua", hint: "Teks penting di popup, tekanan/bayangan tombol", def: "#B81C34", css: "--pop-pink-deep" },
  { id: "muted", label: "Abu teks pendukung", hint: "Teks keterangan kecil di popup & kartu putih", def: "#55606E", css: "--pop-muted" },
  { id: "accent", label: "Aksen kuning-oranye", hint: "Tab judul, tombol Lanjut, penanda pilihan", def: "#FDB533", css: "--pop-accent" },
  { id: "accentSoft", label: "Aksen muda", hint: "Tab sub-judul & lencana jam", def: "#FFEAC5", css: "--pop-accent-soft" },
  { id: "accentInk", label: "Teks di atas aksen", hint: "Tulisan pada tombol/tab kuning", def: "#3A2E00", css: "--pop-accent-ink" },
  { id: "flash", label: "Kuning cerah", hint: "Label kecil (eyebrow), bilah kemajuan, tombol flash", def: "#FFD23F", css: "--pop-flash" },
];

export const THEME_FONTS = [
  { id: "display", label: "Font judul", hint: "Judul besar & angka lencana (bawaan: Fredoka)", stack: 'Fredoka, "Plus Jakarta Sans Variable", system-ui, sans-serif', css: "--pop-font-display" },
  { id: "body", label: "Font teks biasa", hint: "Hampir semua tulisan: tombol, popup, formulir (bawaan: Plus Jakarta Sans)", stack: '"Plus Jakarta Sans Variable", system-ui, sans-serif', css: "--pop-font-body" },
  { id: "mono", label: "Font angka/kode", hint: "Harga, kode unduh, timer, label kecil (bawaan: Space Mono)", stack: '"Space Mono", ui-monospace, monospace', css: "--pop-font-mono" },
];

// w,h = ukuran piksel acuan (rasio inilah yang dicek; ukuran lebih besar dengan rasio sama = bagus).
// tipe: "png" = sebaiknya PNG transparan, "jpg" = foto/latar (JPG/PNG/WEBP), "any".
// fallback: kalau slot ini kosong, layar portrait/persegi memakai gambar slot landscape (dipotong "cover").
export const THEME_SLOTS = [
  { id: "bg", group: "Latar semua layar", file: "bg", label: "Latar semua layar (landscape)", w: 1728, h: 1117, type: "jpg", where: "Latar seluruh layar kiosk. Kalau diisi, menggantikan gradasi biru + tekstur bawaan. Layar yang punya dekorasi sendiri (Mulai, Pilih template/Bayar, Sesi foto/Editor/Hasil) menaruh dekorasinya DI ATAS latar ini." },
  { id: "bgPort", group: "Latar semua layar", file: "bg-port", label: "Latar semua layar (portrait)", w: 1080, h: 1800, type: "jpg", where: "Sama, dipakai saat layar tegak/persegi. Kosong = memakai gambar landscape." },

  { id: "decorWelcome", group: "Dekorasi layar", file: "decor-welcome", label: "Dekorasi layar Mulai (landscape)", w: 1728, h: 1117, type: "png", where: "Hiasan layar Mulai (bintang, pita, cahaya). Kalau diisi menggantikan dekorasi bawaan. PNG transparan = latar tema tetap terlihat. (Gambar latar unggahan di Tampilan > Layar Start tetap lebih diutamakan.)" },
  { id: "decorWelcomePort", group: "Dekorasi layar", file: "decor-welcome-port", label: "Dekorasi layar Mulai (portrait)", w: 1080, h: 1800, type: "png", where: "Sama, layar tegak/persegi. Kosong = memakai gambar landscape." },
  { id: "decorTemplate", group: "Dekorasi layar", file: "decor-template", label: "Dekorasi Pilih template & Pembayaran (landscape)", w: 1728, h: 1117, type: "png", where: "Hiasan layar Pilih template, Galeri, Voucher, dan Pembayaran." },
  { id: "decorTemplatePort", group: "Dekorasi layar", file: "decor-template-port", label: "Dekorasi Pilih template & Pembayaran (portrait)", w: 1080, h: 1800, type: "png", where: "Sama, layar tegak/persegi." },
  { id: "decorSesi", group: "Dekorasi layar", file: "decor-sesi", label: "Dekorasi Sesi foto, Editor, Izin & Hasil (landscape)", w: 1728, h: 1117, type: "png", where: "Hiasan layar Izin foto, Ketentuan, Sesi foto, Edit & Stiker, dan Hasil." },
  { id: "decorSesiPort", group: "Dekorasi layar", file: "decor-sesi-port", label: "Dekorasi Sesi foto, Editor, Izin & Hasil (portrait)", w: 1080, h: 1800, type: "png", where: "Sama, layar tegak/persegi." },

  { id: "startButton", group: "Tombol", file: "start-button", label: "Tombol Mulai (START)", w: 1512, h: 444, type: "png", where: "Gambar tombol besar di layar Mulai, termasuk tulisannya. Tombolnya tetap bisa diketuk di tempat yang sama." },

  { id: "logo", brand: true, group: "Merek", file: "logo", label: "Logo", w: 2415, h: 804, type: "png", where: "Logo di layar Mulai & layar lainnya (sama dengan Tampilan > Logo & nama aplikasi). Dimuat UTUH dalam kotak 3:1." },
];

export const SLOT_IDS = THEME_SLOTS.map((s) => s.id);
export const COLOR_IDS = THEME_COLORS.map((c) => c.id);
export const FONT_IDS = THEME_FONTS.map((f) => f.id);
