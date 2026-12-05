// ==========================================================
// Reset PIN Pembayaran — CLI tool (khusus teknisi / pemilik)
//
// Buat kalau PIN menu Pembayaran lupa. Sengaja TIDAK ada tombol di aplikasi
// (supaya staf tidak bisa membuka menu Pembayaran tanpa PIN): reset hanya bisa
// dari komputer booth.
//
// Cara pakai (di folder backend, aplikasi POPSNAP DITUTUP dulu):
//   node reset-pay-pin.js
//
// Folder data aplikasi .exe: set POPSNAP_DATA ke folder data-nya (sama seperti backend),
// mis. (PowerShell)  $env:POPSNAP_DATA="C:\Users\...\AppData\Roaming\POPSNAP"; node reset-pay-pin.js
//
// Yang dihapus HANYA PIN Pembayaran. Pengaturan lain, template, dan histori tetap aman.
// Setelah itu buka Admin > Pembayaran dan buat PIN baru.
// ==========================================================

const db = require("./db");

const row = db.prepare("SELECT value FROM app_settings WHERE key = 'main'").get();
let cfg = {};
try { cfg = row ? JSON.parse(row.value) : {}; } catch { cfg = null; }
if (cfg === null) {
  console.log("Pengaturan tersimpan rusak/tidak terbaca. Tidak ada yang diubah.");
  process.exit(1);
}

const sec = cfg.general?.security;
if (!sec || (!sec.payPinHash && !sec.payPinSalt)) {
  console.log("PIN Pembayaran memang belum dibuat. Tidak ada yang diubah.");
  process.exit(0);
}

delete sec.payPinHash;
delete sec.payPinSalt;
db.prepare("UPDATE app_settings SET value = ? WHERE key = 'main'").run(JSON.stringify(cfg));

try {
  db.prepare("INSERT INTO activity_log (at, username, action, target, detail) VALUES (?, ?, ?, ?, ?)")
    .run(new Date().toISOString(), "teknisi (perintah)", "payment_pin.reset_cli", "PIN menu Pembayaran direset lewat perintah di PC booth", null);
} catch { /* log gagal: reset tetap berhasil */ }

console.log("PIN Pembayaran berhasil dihapus. Pengaturan lain TETAP AMAN.");
console.log("Buka aplikasi, masuk Admin > Pembayaran, lalu buat PIN baru.");
