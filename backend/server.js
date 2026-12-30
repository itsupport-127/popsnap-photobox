// ==========================================================
// POPSNAP Backend — Fase 2
//
// Jalan LOKAL di PC booth. Menangani:
//  - Template CRUD (upload PNG, simpan posisi slot)
//  - Voucher validation (kerja walau offline)
//  - Sesi selesai -> simpan hasil final image, generate link download
//
// Payment QRIS asli (Midtrans) & cloud sync menyusul di Fase 3-4.
// Bentuk endpoint SUDAH disiapkan supaya frontend service
// (paymentService.js, sessionService.js) tinggal ganti
// VITE_SIMULATE_PAYMENT=false tanpa ubah UI.
// ==========================================================
require("./appLog").install(process.env.POPSNAP_DATA || __dirname); // log ke file per tanggal (alat Log aplikasi di Remote)
const express = require("express");
const { AsyncLocalStorage } = require("node:async_hooks");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { nanoid } = require("nanoid");
const sizeOf = require("image-size");

const db = require("./db");
const config = require("./config");
const auth = require("./auth");
const { logActivity, diffSettings } = require("./activity");
const { hashPassword, verifyPassword, createToken, requirePerm } = auth;

const settingsStore = require("./settings");
const testRun = require("./testRun");
const cloud = require("./cloudSync"); // sinkron riwayat transaksi ke aplikasi kasir
const doku = require("./doku"); // QRIS DOKU (SNAP)
const library = require("./library"); // cermin Settings + Templates ke folder Pictures\POPSNAP
const gallery = require("./gallerySync"); // unggah hasil sesi ke POPSNAP Galeri (halaman QR + cloud)
const { customAlphabet } = require("nanoid");
// Mode akhir sesi (Admin > Tampilan > Sharing): "preview" = hasil hanya ditampilkan di booth, tanpa QR / link / unggah ke galeri cloud.
const sharingOn = () => (settingsStore.load().display?.sharing?.mode ?? "qr") !== "preview";
const crypto = require("crypto");

// Midtrans dibangun DINAMIS dari pengaturan admin (fallback ke .env), supaya key bisa
// diganti dari halaman /admin/payment tanpa restart.
let midtransCache = { sig: null, client: null };
function getMidtrans() {
  const m = settingsStore.load().payment.qris.midtrans;
  const serverKey = m.serverKey || config.midtrans.serverKey;
  if (!serverKey) return null;
  const clientKey = m.clientKey || config.midtrans.clientKey;
  const isProduction = m.serverKey ? m.isProduction : config.midtrans.isProduction;
  const sig = `${serverKey}|${clientKey}|${isProduction}`;
  if (midtransCache.sig !== sig) {
    const midtransClient = require("midtrans-client");
    midtransCache = { sig, client: new midtransClient.CoreApi({ isProduction, serverKey, clientKey }) };
    console.log("[midtrans] Aktif -", isProduction ? "PRODUCTION" : "SANDBOX");
  }
  return midtransCache.client;
}

/**
 * True kalau QRIS yang dibuat SEKARANG bukan uang asli: mode simulasi, atau gateway (Midtrans / DOKU) masih Sandbox.
 * Transaksi seperti ini ditandai is_test: tidak dikirim ke kasir dan tidak dihitung sebagai pendapatan.
 */
function isTestPayment() {
  const q = settingsStore.load().payment.qris;
  if (q.simulate) return true;
  if (q.provider === "doku") {
    // DOKU_BASE_URL (env) menimpa pilihan Sandbox/Production di pengaturan: yang menentukan uang asli atau bukan adalah alamat yang benar-benar dipakai
    if (process.env.DOKU_BASE_URL) return /sandbox/i.test(process.env.DOKU_BASE_URL);
    return !q.doku?.isProduction;
  }
  const m = q.midtrans || {};
  return !(m.serverKey ? m.isProduction : config.midtrans.isProduction);
}

// ---- Cek koneksi internet (di-cache 10 detik) ----
// Dulu hanya menguji SATU alamat (api.midtrans.com) dengan batas 2,5 detik -> sering salah "offline" (DNS lambat, IPv6, antivirus,
// atau satu situs sedang bermasalah). Sekarang beberapa alamat diuji BERSAMAAN; satu saja menjawab = online. Satu kali gagal
// tidak langsung dianggap offline (harus gagal 2 kali beruntun) supaya tidak berkedip.
const ONLINE_TARGETS = ["https://www.gstatic.com/generate_204", "https://cloudflare.com/cdn-cgi/trace", "https://api.midtrans.com", "https://api.doku.com", "https://www.google.com/generate_204", ...(process.env.DOKU_BASE_URL ? [process.env.DOKU_BASE_URL] : [])];
let onlineCache = { at: 0, value: false, fails: 0, reason: "" };
async function runOnlineCheck() {
  let ok = false, reason = "";
  try {
    await Promise.any(ONLINE_TARGETS.map((u) => fetch(u, { method: "GET", signal: AbortSignal.timeout(3500), redirect: "manual", cache: "no-store" })));
    ok = true; // respons HTTP apa pun = internet nyambung
  } catch (err) {
    const e = err?.errors?.[0];
    reason = e?.cause?.code || e?.cause?.message || e?.message || String(err);
  }
  const fails = ok ? 0 : onlineCache.fails + 1;
  const value = ok || (onlineCache.value && fails < 2);
  onlineCache = { at: Date.now(), value, fails, reason };
  if (!ok) console.log(`[online] semua alamat uji gagal (${fails}x): ${reason}`);
  return value;
}
// Hanya satu pengecekan berjalan sekaligus
let onlineBusy = null;
function refreshOnline() {
  if (!onlineBusy) onlineBusy = runOnlineCheck().finally(() => { onlineBusy = null; });
  return onlineBusy;
}
// Layar bayar dulu menunggu pengecekan ini sampai 5 detik ("Memeriksa metode pembayaran..." lama) tiap kali hasil lama kedaluwarsa.
// Sekarang: hasil terakhir (maks 30 dtk) dipakai SEKETIKA, pengecekan baru jalan di belakang, dan juga rutin tiap 10 dtk
// supaya hasilnya selalu segar. Hanya pengecekan PERTAMA setelah booth menyala yang perlu menunggu.
async function checkOnline() {
  const age = Date.now() - onlineCache.at;
  if (onlineCache.at && age < 10000) return onlineCache.value;
  if (onlineCache.at && age < 30000) { refreshOnline().catch(() => {}); return onlineCache.value; }
  return refreshOnline();
}
refreshOnline().catch(() => {});
setInterval(() => { refreshOnline().catch(() => {}); }, 10000).unref?.();

// ---- Metode bayar yang BENAR-BENAR tampil di booth sekarang ----
// Aturan emas: konsumen tidak boleh sampai buntu. Kalau QRIS tidak bisa jalan
// (internet mati / belum dikonfigurasi), otomatis jatuh ke voucher (bayar di kasir).
async function paymentState() {
  const s = settingsStore.load();
  const online = await checkOnline();
  const simulate = s.payment.qris.simulate;
  const useDoku = s.payment.qris.provider === "doku";
  const configured = useDoku ? doku.configured() : !!getMidtrans();
  const qrisUsable = simulate || (configured && online);
  const mode = s.payment.mode;

  let methods;
  let notice = null;
  if (mode === "none") methods = ["free"]; // tanpa layar bayar: tamu langsung ke sesi foto
  else if (mode === "voucher") methods = ["voucher"];
  else if (mode === "qris") methods = qrisUsable ? ["qris"] : ["voucher"];
  else if (mode === "both") methods = qrisUsable ? ["voucher", "qris"] : ["voucher"];
  else methods = qrisUsable ? ["voucher", "qris"] : ["voucher"]; // auto

  if (mode !== "voucher" && mode !== "none" && !qrisUsable) {
    notice = !configured && !simulate
      ? `QRIS belum dikonfigurasi (${useDoku ? "data DOKU belum lengkap" : "Midtrans server key kosong"}), jadi booth memakai voucher.`
      : "Internet sedang mati, jadi booth otomatis memakai voucher (bayar di kasir).";
  }
  return { mode, methods, online, onlineReason: online ? "" : onlineCache.reason, qrisConfigured: configured, simulate, notice };
}

// Satu kesalahan tak terduga (mis. file terkunci, jaringan putus di tengah) tidak boleh mematikan backend saat tamu sedang di booth.
// Dicatat ke log; pemantau di aplikasi desktop tetap menyalakan ulang kalau backend benar-benar mati.
process.on("uncaughtException", (err) => console.error("[fatal-dicegah] uncaughtException:", err && err.stack || err));
process.on("unhandledRejection", (err) => console.error("[fatal-dicegah] unhandledRejection:", err && err.stack || err));

const app = express();
// Endpoint khusus KIOSK (jepret & live view kamera, cek voucher, PIN, sesi foto, QRIS, catatan cetak) tidak butuh login karena
// dipanggil layar booth di PC ini. Karena itu hanya dilayani untuk permintaan dari PC booth sendiri: perangkat lain di WiFi studio
// tidak bisa memicu jepret, menebak voucher / PIN, atau mematikan live view. Tidak terpengaruh: tautan unduh tamu (/s, /uploads),
// admin dari perangkat lain (sudah wajib login), integrasi kasir (API key), dan webhook pembayaran.
// Butuh akses kiosk dari perangkat lain? Isi POPSNAP_ALLOW_LAN=1 di .env.
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const KIOSK_ONLY = ["/api/camera/", "/api/voucher/validate", "/api/discount/", "/api/kiosk/", "/api/session/", "/api/payment/qris", "/api/print/record", "/api/print/unprinted", "/api/print/room", "/api/print/cash", "/api/print/lookup", "/api/print/archive-image", "/api/print/queue"];
app.use((req, res, next) => {
  if (process.env.POPSNAP_ALLOW_LAN === "1" || !KIOSK_ONLY.some((p) => req.path.startsWith(p))) return next();
  if (LOOPBACK.has(req.socket.remoteAddress)) return next();
  res.status(403).json({ error: "Hanya bisa diakses dari PC booth ini." });
});
// Permintaan dari PC booth sendiri (loopback) -> alamat gambar /uploads/ memakai "localhost", BUKAN IP LAN.
// Kalau WiFi/LAN mati, IP LAN hilang dan gambar template/stiker/latar tidak bisa dimuat meski file ada di PC ini; localhost selalu hidup.
const urlCtx = new AsyncLocalStorage();
// Lewat proxy/tunnel di PC yang sama koneksinya tampak loopback padahal pemintanya orang luar: header forward = BUKAN lokal (dapat URL IP, bukan localhost)
app.use((req, res, next) => urlCtx.run({ local: LOOPBACK.has(req.socket.remoteAddress) && !req.headers["x-forwarded-for"] && !req.headers["forwarded"] && !req.headers["x-real-ip"] }, next));
app.use((req, res, next) => { // perubahan template apa pun -> cermin ulang folder pustaka (jeda 3 dtk, digabung)
  if (req.method !== "GET" && req.path.startsWith("/api/templates")) res.on("finish", () => { if (res.statusCode < 400) library.schedule(); });
  next();
});
app.use(cors());
// Diagnosa macet (log 4 Des: tamu tidak bisa jepret ±6 menit + PIN keluar lambat, tanpa jejak di log): catat permintaan yang lambat
// dan saat backend sendiri tersendat (event loop). Aliran live view sengaja diabaikan (memang berjalan lama). Dibatasi supaya log tidak banjir.
{
  let slowLogged = 0, slowWindow = Date.now();
  app.use((req, res, next) => {
    if (req.path === "/api/camera/dslr/stream" || req.path === "/api/remote/ui-cmd") return next(); // keduanya memang menahan koneksi lama (aliran / long-poll 20 dtk)
    const t0 = Date.now();
    res.on("finish", () => {
      const ms = Date.now() - t0;
      if (ms < 2000 || /\/dslr\/capture$/.test(req.path)) return; // jepret punya log sendiri
      if (Date.now() - slowWindow > 60000) { slowWindow = Date.now(); slowLogged = 0; }
      if (++slowLogged <= 20) console.log(`[lambat] ${req.method} ${req.path} ${(ms / 1000).toFixed(1)} dtk (HTTP ${res.statusCode})`);
    });
    next();
  });
  let lagLast = Date.now(), lagLogged = 0, lagWindow = Date.now();
  const lagTimer = setInterval(() => {
    const now = Date.now(), lag = now - lagLast - 1000; lagLast = now;
    if (lag < 1500) return;
    if (now - lagWindow > 60000) { lagWindow = now; lagLogged = 0; }
    if (++lagLogged <= 10) console.log(`[tersendat] backend sempat tidak merespons ${(lag / 1000).toFixed(1)} dtk (PC sibuk / proses lain memakai CPU, disk, atau USB)`);
  }, 1000);
  lagTimer.unref?.();
}
// Hasil sesi = gambar akhir + SEMUA foto mentah (data URL). Kamera beresolusi tinggi (4K / DSLR) bisa melewati 50 MB, jadi
// khusus rute ini batasnya longgar (server ini hanya menerima dari booth sendiri di komputer yang sama).
app.use("/api/session/finish", express.json({ limit: "400mb" }));
// Batas yang tertulis di rute-rute ini harus berlaku: parser global 50 MB di bawah akan menolak lebih dulu kalau tidak didahulukan
app.use(["/api/session/shots", "/api/session/rebuild", "/api/kiosk/auto-complete/rebuild"], express.json({ limit: "100mb" }));
app.use("/api/session/capture-backup", express.json({ limit: "60mb" }));
app.use(express.json({ limit: "50mb" })); // rute lain
app.use("/uploads", express.static(path.join(config.dataDir, "uploads")));

const upload = multer({ dest: path.join(config.dataDir, "uploads") });

// ---------- RUANG DISK ----------
// Tiap sesi menyimpan foto, klip, MP4 dan GIF; disk penuh di tengah sesi = hasil gagal tersimpan. Level: ok | low (< 5 GB) | critical (< 1 GB).
// Booth menolak sesi BARU saat critical dan Pengaturan menampilkan peringatan. Dicek paling sering tiap 30 detik (cache).
let diskCache = { at: 0, v: null };
function diskInfo() {
  if (diskCache.v && Date.now() - diskCache.at < 30000) return diskCache.v;
  let v = { freeGB: null, totalGB: null, level: "ok", path: "" };
  try {
    const target = (() => { try { return outputDir(); } catch { return config.dataDir; } })();
    const probe = fs.existsSync(target) ? target : config.dataDir;
    const st = fs.statfsSync(probe);
    const fake = Number(process.env.POPSNAP_FAKE_FREE_GB); // hanya untuk uji
    const freeGB = Number.isFinite(fake) && process.env.POPSNAP_FAKE_FREE_GB ? fake : Math.round((Number(st.bavail) * Number(st.bsize)) / 1e8) / 10, totalGB = Math.round((Number(st.blocks) * Number(st.bsize)) / 1e8) / 10;
    v = { freeGB, totalGB, level: freeGB < 1 ? "critical" : freeGB < 5 ? "low" : "ok", path: probe };
  } catch { /* statfs tidak tersedia: anggap aman, jangan menghalangi sesi */ }
  diskCache = { at: Date.now(), v };
  return v;
}
app.get("/api/system/disk", (req, res) => { const { freeGB, totalGB, level } = diskInfo(); res.json({ freeGB, totalGB, level }); });

// ---------- AUTH ----------

// Dipanggil frontend buat cek: apakah PC ini sudah pernah di-setup (ada
// user admin) atau belum. Kalau belum, frontend nampilin wizard setup
// akun pertama, bukan halaman login biasa.
app.get("/api/auth/status", (req, res) => {
  const userCount = db.prepare("SELECT COUNT(*) as count FROM users").get().count;
  const settings = db.prepare("SELECT store_name FROM store_settings WHERE id = 1").get();
  res.json({ needsSetup: userCount === 0, storeName: settings?.store_name });
});

const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;
function validateUsername(u) {
  return typeof u === "string" && USERNAME_RE.test(u.trim())
    ? null : "Username 3-32 karakter: huruf, angka, titik, strip, atau underscore (tanpa spasi).";
}
function validatePassword(p) {
  return typeof p === "string" && p.length >= 6 && p.length <= 100 ? null : "Password minimal 6 karakter.";
}
const usernameTaken = (username, exceptId) =>
  !!db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?").get(username, exceptId ?? "");
const activeSuperadmins = () => db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'superadmin' AND active = 1").get().c;

// Setup akun pertama = SUPER ADMIN (cuma bisa dipanggil kalau belum ada user sama sekali).
app.post("/api/auth/setup", (req, res) => {
  const userCount = db.prepare("SELECT COUNT(*) as count FROM users").get().count;
  if (userCount > 0) return res.status(403).json({ error: "Setup sudah pernah dilakukan. Pakai halaman login." });

  const { password, storeName } = req.body;
  const username = String(req.body.username ?? "").trim();
  const err = validateUsername(username) || validatePassword(password);
  if (err) return res.status(400).json({ error: err });

  const { hash, salt } = hashPassword(password);
  const id = nanoid();
  db.prepare("INSERT INTO users (id, username, password_hash, password_salt, role) VALUES (?, ?, ?, ?, 'superadmin')").run(id, username, hash, salt);
  if (storeName) db.prepare("UPDATE store_settings SET store_name = ? WHERE id = 1").run(storeName);

  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
  logActivity(row, "auth.setup", username, { role: "superadmin" }, req);
  res.json({ token: createToken(row), user: auth.publicUser(row) });
});

// Batasi tebak password: maks 8 kegagalan per username per 5 menit
const loginFails = new Map();
const DUMMY = hashPassword("dummy-password");
app.post("/api/auth/login", (req, res) => {
  const username = String(req.body?.username ?? "").trim();
  const password = String(req.body?.password ?? "");
  const key = username.toLowerCase();
  const recent = (loginFails.get(key) || []).filter((t) => Date.now() - t < 5 * 60 * 1000);
  if (recent.length >= 8) {
    logActivity(username.slice(0, 40) || "(kosong)", "auth.login_failed", username.slice(0, 40), { alasan: "terlalu banyak percobaan (diblokir sementara)" }, req);
    return res.status(429).json({ error: "Terlalu banyak percobaan gagal. Coba lagi beberapa menit lagi." });
  }

  const row = db.prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?)").get(username);
  // Selalu hitung hash (meski user tidak ada) supaya waktu respons tidak membocorkan keberadaan akun
  const ok = row ? verifyPassword(password, row.password_hash, row.password_salt) : (verifyPassword(password, DUMMY.hash, DUMMY.salt), false);
  if (!row || !ok) {
    loginFails.set(key, [...recent, Date.now()]);
    logActivity(row ? row : username.slice(0, 40) || "(kosong)", "auth.login_failed", username.slice(0, 40), { alasan: row ? "password salah" : "username tidak ada" }, req);
    return res.status(401).json({ error: "Username atau password salah." });
  }
  if (!row.active) {
    logActivity(row, "auth.login_failed", row.username, { alasan: "akun dinonaktifkan" }, req);
    return res.status(403).json({ error: "Akun ini dinonaktifkan. Hubungi Super Admin." });
  }

  loginFails.delete(key);
  db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
  logActivity(row, "auth.login", row.username, { peran: row.role }, req);
  res.json({ token: createToken(row), user: auth.publicUser(row) });
});

// Data akun yang SEDANG login (hak akses terbaru). Dipakai frontend untuk menyegarkan menu.
app.get("/api/auth/me", requirePerm(), (req, res) => {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  res.json({ user: auth.publicUser(row) });
});

app.post("/api/auth/logout", requirePerm(), (req, res) => {
  logActivity(req.user, "auth.logout", req.user.username, null, req);
  res.json({ ok: true });
});

// Ganti data login SENDIRI (username / password). Wajib memasukkan password saat ini.
app.put("/api/auth/me", requirePerm(), (req, res) => {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  const { currentPassword, newPassword } = req.body ?? {};
  if (!verifyPassword(String(currentPassword ?? ""), row.password_hash, row.password_salt)) {
    return res.status(400).json({ error: "Password saat ini salah." });
  }

  let username = row.username;
  if (typeof req.body.username === "string" && req.body.username.trim() !== row.username) {
    username = req.body.username.trim();
    const err = validateUsername(username);
    if (err) return res.status(400).json({ error: err });
    if (usernameTaken(username, row.id)) return res.status(409).json({ error: "Username sudah dipakai." });
  }

  let tokenVersion = row.token_version ?? 0;
  if (newPassword) {
    const err = validatePassword(newPassword);
    if (err) return res.status(400).json({ error: err });
    const { hash, salt } = hashPassword(newPassword);
    tokenVersion += 1; // semua sesi lama (di perangkat lain) otomatis keluar
    db.prepare("UPDATE users SET username = ?, password_hash = ?, password_salt = ?, token_version = ? WHERE id = ?").run(username, hash, salt, tokenVersion, row.id);
  } else {
    db.prepare("UPDATE users SET username = ? WHERE id = ?").run(username, row.id);
  }

  const fresh = db.prepare("SELECT * FROM users WHERE id = ?").get(row.id);
  logActivity(req.user, "account.update", row.username, {
    username: username !== row.username ? { from: row.username, to: username } : undefined,
    passwordChanged: newPassword ? true : undefined,
  }, req);
  res.json({ token: createToken(fresh), user: auth.publicUser(fresh) });
});

// ---------- PENGGUNA & HAK AKSES (khusus Super Admin) ----------

app.get("/api/auth/catalog", requirePerm(), (req, res) => {
  res.json({ permissions: auth.PERMISSIONS, roleDefaults: auth.getRoleDefaults(), roles: auth.ROLES });
});

app.put("/api/auth/roles", requirePerm("users.manage"), (req, res) => {
  const before = auth.getRoleDefaults();
  const after = auth.setRoleDefaults(req.body ?? {});
  const diff = {};
  for (const role of ["admin", "cashier"]) {
    const added = after[role].filter((p) => !before[role].includes(p));
    const removed = before[role].filter((p) => !after[role].includes(p));
    if (added.length || removed.length) diff[role] = { ditambah: added, dicabut: removed };
  }
  logActivity(req.user, "role.update", "hak akses peran", diff, req);
  res.json({ roleDefaults: after });
});

function formatUser(row) {
  const custom = auth.parseCustom(row);
  return {
    id: row.id, username: row.username, role: row.role, active: !!row.active,
    createdAt: row.created_at, lastLoginAt: row.last_login_at,
    permissions: auth.effectivePermissions(row),
    customPermissions: custom, // null = ikut default peran
  };
}

app.get("/api/auth/users", requirePerm("users.manage"), (req, res) => {
  res.json(db.prepare("SELECT * FROM users ORDER BY created_at, rowid").all().map(formatUser));
});

app.post("/api/auth/users", requirePerm("users.manage"), (req, res) => {
  const { password, role } = req.body ?? {};
  const username = String(req.body?.username ?? "").trim();
  const err = validateUsername(username) || validatePassword(password);
  if (err) return res.status(400).json({ error: err });
  if (!auth.ROLES.includes(role)) return res.status(400).json({ error: "Peran tidak valid." });
  if (usernameTaken(username)) return res.status(409).json({ error: "Username sudah dipakai." });

  const custom = role !== "superadmin" && Array.isArray(req.body.customPermissions) ? JSON.stringify(auth.cleanPerms(req.body.customPermissions)) : null;
  const { hash, salt } = hashPassword(password);
  const id = nanoid();
  db.prepare("INSERT INTO users (id, username, password_hash, password_salt, role, permissions) VALUES (?, ?, ?, ?, ?, ?)").run(id, username, hash, salt, role, custom);
  logActivity(req.user, "user.create", username, { peran: role, hakKhusus: custom ? JSON.parse(custom) : undefined }, req);
  res.json(formatUser(db.prepare("SELECT * FROM users WHERE id = ?").get(id)));
});

// Ubah akun orang lain: username, reset password, peran, hak khusus, aktif/nonaktif.
app.put("/api/auth/users/:id", requirePerm("users.manage"), (req, res) => {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Akun tidak ditemukan." });
  const b = req.body ?? {};
  const isSelf = row.id === req.user.id;

  const next = { username: row.username, role: row.role, active: row.active, permissions: row.permissions, tv: row.token_version ?? 0 };
  let hash, salt;

  if (typeof b.username === "string" && b.username.trim() !== row.username) {
    const err = validateUsername(b.username);
    if (err) return res.status(400).json({ error: err });
    if (usernameTaken(b.username.trim(), row.id)) return res.status(409).json({ error: "Username sudah dipakai." });
    next.username = b.username.trim();
  }
  if (b.password) {
    const err = validatePassword(b.password);
    if (err) return res.status(400).json({ error: err });
    ({ hash, salt } = hashPassword(b.password));
    next.tv += 1;
  }
  if (b.role !== undefined && b.role !== row.role) {
    if (!auth.ROLES.includes(b.role)) return res.status(400).json({ error: "Peran tidak valid." });
    if (isSelf) return res.status(400).json({ error: "Kamu tidak bisa mengubah peran akunmu sendiri." });
    next.role = b.role;
  }
  if (b.active !== undefined && !!b.active !== !!row.active) {
    if (isSelf) return res.status(400).json({ error: "Kamu tidak bisa menonaktifkan akunmu sendiri." });
    next.active = b.active ? 1 : 0;
    if (!b.active) next.tv += 1; // paksa keluar dari semua sesi
  }
  if (b.customPermissions !== undefined) {
    if (isSelf) return res.status(400).json({ error: "Hak akses akunmu sendiri tidak bisa diubah di sini." });
    next.permissions = b.customPermissions === null ? null : JSON.stringify(auth.cleanPerms(b.customPermissions));
  }
  if (next.role === "superadmin") next.permissions = null;

  // Jangan sampai sistem kehilangan Super Admin terakhir
  const losesSuper = row.role === "superadmin" && row.active && (next.role !== "superadmin" || !next.active);
  if (losesSuper && activeSuperadmins() <= 1) {
    return res.status(400).json({ error: "Harus ada minimal satu Super Admin aktif." });
  }

  db.prepare("UPDATE users SET username = ?, role = ?, active = ?, permissions = ?, token_version = ? WHERE id = ?")
    .run(next.username, next.role, next.active, next.permissions, next.tv, row.id);
  if (hash) db.prepare("UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?").run(hash, salt, row.id);
  const changes = {};
  if (next.username !== row.username) changes.username = { from: row.username, to: next.username };
  if (next.role !== row.role) changes.peran = { from: row.role, to: next.role };
  if (!!next.active !== !!row.active) changes.aktif = { from: !!row.active, to: !!next.active };
  if (next.permissions !== row.permissions) changes.hakAkses = next.permissions ? { khusus: JSON.parse(next.permissions) } : "ikut peran";
  if (hash) changes.passwordDireset = true;
  logActivity(req.user, "user.update", row.username, changes, req);
  res.json(formatUser(db.prepare("SELECT * FROM users WHERE id = ?").get(row.id)));
});

app.delete("/api/auth/users/:id", requirePerm("users.manage"), (req, res) => {
  if (req.params.id === req.user.id) return res.status(400).json({ error: "Tidak bisa menghapus akun yang sedang kamu pakai." });
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Akun tidak ditemukan." });
  if (row.role === "superadmin" && row.active && activeSuperadmins() <= 1) {
    return res.status(400).json({ error: "Harus ada minimal satu Super Admin aktif." });
  }
  db.prepare("DELETE FROM users WHERE id = ?").run(row.id);
  logActivity(req.user, "user.delete", row.username, { peran: row.role }, req);
  res.json({ ok: true });
});

// ---------- STORE SETTINGS ----------

app.get("/api/store/settings", requirePerm("settings.manage"), (req, res) => {
  res.json(db.prepare("SELECT * FROM store_settings WHERE id = 1").get());
});

app.put("/api/store/settings", requirePerm("settings.manage"), (req, res) => {
  const { storeName } = req.body;
  const prev = db.prepare("SELECT store_name FROM store_settings WHERE id = 1").get();
  db.prepare("UPDATE store_settings SET store_name = ? WHERE id = 1").run(storeName ?? null);
  if ((prev?.store_name ?? null) !== (storeName ?? null)) logActivity(req.user, "settings.update", "nama toko", { changes: [{ path: "storeName", from: prev?.store_name, to: storeName }] }, req);
  res.json({ ok: true });
});

// Unggah gambar untuk pengaturan tampilan (latar layar Start, "say cheese", latar & logo layar pengingat).
app.post("/api/settings/upload-asset", requirePerm("settings.manage"), upload.single("image"), (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: "File gambar wajib diunggah." });
  let ext = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" }[file.mimetype];
  // Font tema (Admin > Tema): .woff2 / .woff / .ttf / .otf, maksimal 4 MB. Dikenali dari ekstensi nama file.
  const fontExt = (String(file.originalname || "").toLowerCase().match(/\.(woff2|woff|ttf|otf)$/) || [])[0];
  const isFont = !ext && !!fontExt;
  if (isFont) ext = fontExt;
  if (!ext || file.size > (isFont ? 4 : 15) * 1024 * 1024) {
    fs.unlink(file.path, () => {});
    return res.status(400).json({ error: isFont ? "Font maksimal 4 MB." : "Gambar harus PNG / JPG / WEBP / GIF, maksimal 15 MB (font: .woff2 / .woff / .ttf / .otf)." });
  }
  const finalName = `asset-${nanoid(12)}${ext}`;
  fs.renameSync(file.path, path.join(config.dataDir, "uploads", finalName));
  logActivity(req.user, "settings.upload", file.originalname?.slice(0, 80), null, req);
  res.json({ url: `/uploads/${finalName}`, fullUrl: toFullUrl(`/uploads/${finalName}`) });
});

/** Bersihkan berkas aset (asset-*) yang tidak dipakai pengaturan mana pun, mis. sisa impor tema yang dibuang. Hanya berkas lebih tua dari 30 menit. */
app.post("/api/settings/cleanup-assets", requirePerm("settings.manage"), (req, res) => {
  try {
    const dir = path.join(config.dataDir, "uploads");
    const used = JSON.stringify(settingsStore.load());
    let removed = 0;
    for (const f of fs.readdirSync(dir)) {
      if (!/^asset-[\w-]{12}\.(png|jpe?g|webp|gif|woff2|woff|ttf|otf)$/i.test(f) || used.includes(f)) continue;
      const fp = path.join(dir, f);
      if (Date.now() - fs.statSync(fp).mtimeMs < 30 * 60 * 1000) continue;
      fs.unlinkSync(fp); removed++;
    }
    res.json({ removed });
  } catch (e) { res.status(500).json({ error: "Gagal membersihkan." }); }
});

/** Folder arsip permanen: pilihan admin (Pengaturan > Umum > Data Directory), kalau kosong pakai OUTPUT_DIR / bawaan. */
function outputDir() {
  const d = settingsStore.load().general?.dataDir;
  return d && path.isAbsolute(d) ? d : config.outputDir;
}

/** Cek folder bisa dibuat & ditulis. Mengembalikan pesan error atau null. */
function checkWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.popsnap-test-${nanoid(6)}`);
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    return null;
  } catch (err) { return `Folder tidak bisa ditulis: ${err.code || err.message}`; }
}

// ---------- Pemilih folder (dipakai tombol Browse di admin) ----------
// Browser tidak boleh memberi alamat folder lengkap, jadi daftar folder dibaca oleh backend (yang jalan di PC booth yang sama).
const HIDDEN_DIR = /^(\.|\$)|^(System Volume Information|Recovery|Windows|Program Files|Program Files \(x86\)|ProgramData|node_modules)$/i;
app.get("/api/system/browse", requirePerm("settings.manage"), (req, res) => {
  const home = require("os").homedir();
  const shortcuts = [["Desktop", "Desktop"], ["Documents", "Documents"], ["Downloads", "Downloads"], ["Pictures", "Pictures"]]
    .map(([label, d]) => ({ label, path: path.join(home, d) })).filter((x) => fs.existsSync(x.path));
  shortcuts.unshift({ label: "Folder Home", path: home });
  const isWin = process.platform === "win32";
  const drives = [];
  if (isWin) for (const L of "CDEFGHIJKLMNOPQRSTUVWXYZ") { const r = `${L}:\\`; try { if (fs.existsSync(r)) drives.push({ label: `Drive ${L}:`, path: r }); } catch { /* lewati */ } }
  else drives.push({ label: "/", path: "/" });
  const want = String(req.query.path || "").trim();
  if (!want) return res.json({ path: "", parent: null, entries: drives, shortcuts, drives });
  if (!path.isAbsolute(want)) return res.status(400).json({ error: "Alamat folder harus lengkap." });
  const cur = path.resolve(want);
  try {
    const entries = fs.readdirSync(cur, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !HIDDEN_DIR.test(d.name))
      .map((d) => ({ label: d.name, path: path.join(cur, d.name) }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base", numeric: true }))
      .slice(0, 1000);
    const up = path.dirname(cur);
    res.json({ path: cur, parent: up === cur ? "" : up, entries, shortcuts, drives });
  } catch (err) {
    res.status(400).json({ error: `Folder tidak bisa dibuka: ${err.code || err.message}` });
  }
});

app.post("/api/system/mkdir", requirePerm("settings.manage"), (req, res) => {
  const parent = String(req.body?.parent ?? "").trim();
  const name = String(req.body?.name ?? "").trim();
  if (!parent || !path.isAbsolute(parent)) return res.status(400).json({ error: "Folder induk tidak valid." });
  if (!name || name.length > 80 || /[\\/:*?"<>|]/.test(name) || /^\.+$/.test(name)) return res.status(400).json({ error: "Nama folder tidak valid (jangan pakai \\ / : * ? \" < > |)." });
  try {
    const dir = path.join(parent, name);
    fs.mkdirSync(dir);
    res.json({ path: dir });
  } catch (err) {
    res.status(400).json({ error: err.code === "EEXIST" ? "Folder dengan nama itu sudah ada." : `Gagal membuat folder: ${err.code || err.message}` });
  }
});

// Dialog pilih folder BAWAAN SISTEM OPERASI. Dialog muncul di layar PC tempat backend berjalan, jadi hanya dilayani untuk
// permintaan dari PC itu sendiri (localhost / aplikasi desktop). Dari perangkat lain -> 403, admin otomatis memakai daftar folder dalam aplikasi.
let pickingFolder = false;
app.post("/api/system/pick-folder", requirePerm("settings.manage"), (req, res) => {
  if (!LOOPBACK.has(req.socket.remoteAddress)) return res.status(403).json({ error: "Dialog folder bawaan hanya bisa dibuka dari PC booth itu sendiri." });
  if (pickingFolder) return res.status(409).json({ error: "Dialog pilih folder sedang terbuka di PC booth." });
  const { execFile } = require("child_process");
  let start = String(req.body?.start ?? "").trim();
  try { if (!start || !path.isAbsolute(start) || !fs.statSync(start).isDirectory()) start = require("os").homedir(); } catch { start = require("os").homedir(); }
  const title = "Pilih folder";
  let cmd, args;
  const env = { ...process.env, POPSNAP_START: start, POPSNAP_TITLE: title };
  if (process.platform === "win32") {
    // Dialog "Open" Windows (sama seperti jendela pilih file), dipakai untuk memilih folder: masuk ke folder tujuan lalu klik Open.
    const ps = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.ShowInTaskbar = $false; $f.StartPosition = 'CenterScreen'; $f.Size = New-Object System.Drawing.Size(0,0); $f.Opacity = 0; $f.Show(); $f.Activate()",
      "$d = New-Object System.Windows.Forms.OpenFileDialog",
      "$d.Title = $env:POPSNAP_TITLE + ' - masuk ke foldernya lalu klik Open'",
      "$d.InitialDirectory = $env:POPSNAP_START",
      "$d.ValidateNames = $false; $d.CheckFileExists = $false; $d.CheckPathExists = $true",
      "$d.FileName = 'Pilih folder ini'",
      "if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [IO.Path]::GetDirectoryName($d.FileName) }",
      "$f.Close()",
    ].join("; ");
    cmd = "powershell.exe";
    args = ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")];
  } else if (process.platform === "darwin") {
    cmd = "osascript";
    args = ["-e", 'POSIX path of (choose folder with prompt "Pilih folder")'];
  } else {
    cmd = "zenity";
    args = ["--file-selection", "--directory", "--title=Pilih folder", `--filename=${start}/`];
  }
  pickingFolder = true;
  execFile(cmd, args, { env, timeout: 10 * 60 * 1000, windowsHide: false, maxBuffer: 1024 * 64 }, (err, stdout) => {
    pickingFolder = false;
    const out = String(stdout || "").replace(/^\uFEFF/, "").trim(); // buang BOM dari PowerShell
    if (out) return res.json({ path: path.resolve(out) });
    if (!err || err.code === 1) return res.json({ path: null }); // dibatalkan pengguna (powershell: tanpa output; zenity/osascript: kode 1)
    res.status(500).json({ error: `Dialog folder tidak bisa dibuka (${err.code || err.message}).` });
  });
});

// Tes folder ekspor real-time: coba buat folder & tulis file kecil, supaya salah ketik path ketahuan SEKARANG, bukan saat sesi pertama.
app.post("/api/settings/test-export-dir", requirePerm("settings.manage"), (req, res) => {
  const dir = String(req.body?.dir ?? "").trim();
  if (!dir || !path.isAbsolute(dir)) return res.status(400).json({ ok: false, error: "Isi dengan alamat folder lengkap, misalnya D:\\HASIL atau /home/user/hasil." });
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.popsnap-test-${nanoid(6)}`);
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: `Folder tidak bisa ditulis: ${err.code || err.message}` });
  }
});

// ---------- TEMPLATES ----------

// List semua template (dipakai kiosk utk pilih template, & admin editor)
// ---------- KATEGORI TEMPLATE ----------
function listCategories() {
  return db.prepare(`SELECT c.id, c.label, c.subtitle, c.icon, c.icon_white AS iconWhite, c.slot_fill AS slotFill, (SELECT COUNT(*) FROM templates t WHERE t.category = c.id) AS count,
      (SELECT COUNT(*) FROM templates t WHERE t.category = c.id AND t.favorite = 1) AS liveCount
    FROM categories c ORDER BY c.sort, c.rowid`).all().map((c) => ({ ...c, iconWhite: !!c.iconWhite, slotFill: ["twin", "all"].includes(c.slotFill) ? c.slotFill : "auto" }));
}
// Nama ikon galeri (gambarnya ada di frontend: components/categoryIcons.js)
const CATEGORY_ICON_PRESETS = ["heart", "star", "camera", "gift", "cake", "balloon", "ring", "cap", "users", "flower", "crown", "music"];
const CATEGORY_ICON_FILE_RE = /^upload:\/uploads\/(catico-[A-Za-z0-9_-]+\.(?:png|jpg|webp|gif))$/;
function deleteCategoryIconFile(icon) {
  const m = typeof icon === "string" && icon.match(CATEGORY_ICON_FILE_RE);
  if (m) fs.unlink(path.join(config.dataDir, "uploads", m[1]), () => {});
}
// Normalisasi nilai ikon dari klien: null/"" -> null; preset harus dikenal; unggahan hanya boleh file hasil endpoint upload
function parseCategoryIcon(v) {
  if (v === null || v === "" || v === undefined) return null;
  if (typeof v !== "string") return undefined;
  if (v.startsWith("preset:")) return CATEGORY_ICON_PRESETS.includes(v.slice(7)) ? v : undefined;
  const m = v.match(CATEGORY_ICON_FILE_RE);
  return m && fs.existsSync(path.join(config.dataDir, "uploads", m[1])) ? v : undefined;
}
function slugifyCategory(label) {
  return String(label).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "kategori";
}
// Kategori yang valid; kalau `cat` tidak dikenal -> fallback (atau kategori pertama)
function validCategory(cat, fallback) {
  const ids = db.prepare("SELECT id FROM categories ORDER BY sort, rowid").all().map((r) => r.id);
  if (cat && ids.includes(cat)) return cat;
  return fallback && ids.includes(fallback) ? fallback : ids[0] ?? "custom";
}
function cleanCategorySubtitle(v) {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  return t || null; // kosong -> null -> pil keterangan tidak tampil di booth
}
function cleanCategoryLabel(v) {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 40) : "";
}

// Publik: layar kiosk memakainya untuk kartu tipe template
app.get("/api/categories", (req, res) => res.json(listCategories()));

app.post("/api/categories", requirePerm("template.manage"), (req, res) => {
  const label = cleanCategoryLabel(req.body?.label);
  if (!label) return res.status(400).json({ error: "Nama kategori wajib diisi." });
  if (listCategories().some((c) => c.label.toLowerCase() === label.toLowerCase())) return res.status(409).json({ error: "Kategori dengan nama itu sudah ada." });
  const base = slugifyCategory(label);
  let id = base, n = 2;
  while (db.prepare("SELECT 1 FROM categories WHERE id = ?").get(id)) id = `${base}-${n++}`;
  db.prepare("INSERT INTO categories (id, label, subtitle, sort) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort), -1) + 1 FROM categories))").run(id, label, cleanCategorySubtitle(req.body?.subtitle));
  logActivity(req.user, "category.create", label, { id }, req);
  res.json({ created: id, categories: listCategories() });
});

// Urutan kartu di layar kiosk. Didaftarkan SEBELUM "/:id" supaya "order" tidak dianggap id.
app.put("/api/categories/order", requirePerm("template.manage"), (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const known = listCategories().map((c) => c.id);
  if (ids.length !== known.length || !known.every((id) => ids.includes(id))) return res.status(400).json({ error: "Daftar urutan tidak cocok dengan kategori yang ada." });
  const upd = db.prepare("UPDATE categories SET sort = ? WHERE id = ?");
  ids.forEach((id, i) => upd.run(i, id));
  logActivity(req.user, "category.reorder", null, null, req);
  res.json({ categories: listCategories() });
});

// Ubah sebagian: { label?, subtitle?, icon?, iconWhite?, slotFill? }
app.put("/api/categories/:id", requirePerm("template.manage"), (req, res) => {
  const cur = db.prepare("SELECT * FROM categories WHERE id = ?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "Kategori tidak ditemukan." });
  const body = req.body || {};

  if (body.label !== undefined) {
    const label = cleanCategoryLabel(body.label);
    if (!label) return res.status(400).json({ error: "Nama kategori wajib diisi." });
    if (listCategories().some((c) => c.id !== cur.id && c.label.toLowerCase() === label.toLowerCase())) return res.status(409).json({ error: "Kategori dengan nama itu sudah ada." });
    if (label !== cur.label) {
      db.prepare("UPDATE categories SET label = ? WHERE id = ?").run(label, cur.id);
      logActivity(req.user, "category.rename", cur.label, { menjadi: label }, req);
    }
  }
  if (body.slotFill !== undefined) {
    const fill = ["auto", "twin", "all"].includes(body.slotFill) ? body.slotFill : null;
    if (!fill) return res.status(400).json({ error: "Isi slot harus auto, twin, atau all." });
    db.prepare("UPDATE categories SET slot_fill = ? WHERE id = ?").run(fill === "auto" ? null : fill, cur.id);
    logActivity(req.user, "category.slotfill", cur.label, { isi_slot: { auto: "tanya", twin: "kiri-kanan sama", all: "semua beda" }[fill] }, req);
  }
  if (body.subtitle !== undefined) {
    const subtitle = cleanCategorySubtitle(body.subtitle);
    if (subtitle !== (cur.subtitle ?? null)) {
      db.prepare("UPDATE categories SET subtitle = ? WHERE id = ?").run(subtitle, cur.id);
      logActivity(req.user, "category.subtitle", cur.label, { keterangan: subtitle ?? "(dikosongkan)" }, req);
    }
  }
  if (body.icon !== undefined) {
    const icon = parseCategoryIcon(body.icon);
    if (icon === undefined) return res.status(400).json({ error: "Ikon tidak valid." });
    if (icon !== cur.icon) {
      db.prepare("UPDATE categories SET icon = ? WHERE id = ?").run(icon, cur.id);
      if (cur.icon !== icon) deleteCategoryIconFile(cur.icon); // file unggahan lama tidak dipakai lagi
      logActivity(req.user, "category.icon", cur.label, { ikon: icon ?? "bawaan" }, req);
    }
  }
  if (body.iconWhite !== undefined) db.prepare("UPDATE categories SET icon_white = ? WHERE id = ?").run(body.iconWhite ? 1 : 0, cur.id);
  res.json({ categories: listCategories() });
});

// Unggah gambar ikon sendiri (PNG/JPG/WEBP/GIF, maks 2 MB). SVG sengaja tidak diterima (bisa memuat skrip).
app.post("/api/categories/:id/icon", requirePerm("template.manage"), upload.single("image"), (req, res) => {
  const file = req.file;
  const cur = db.prepare("SELECT * FROM categories WHERE id = ?").get(req.params.id);
  const reject = (code, msg) => { if (file) fs.unlink(file.path, () => {}); return res.status(code).json({ error: msg }); };
  if (!cur) return reject(404, "Kategori tidak ditemukan.");
  if (!file) return reject(400, "File gambar wajib diunggah.");
  const ext = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" }[file.mimetype];
  if (!ext || file.size > 2 * 1024 * 1024) return reject(400, "Ikon harus PNG / JPG / WEBP / GIF, maksimal 2 MB.");
  const finalName = `catico-${nanoid(10)}${ext}`;
  fs.renameSync(file.path, path.join(config.dataDir, "uploads", finalName));
  deleteCategoryIconFile(cur.icon);
  db.prepare("UPDATE categories SET icon = ? WHERE id = ?").run(`upload:/uploads/${finalName}`, cur.id);
  logActivity(req.user, "category.icon", cur.label, { ikon: "unggahan", file: file.originalname?.slice(0, 60) }, req);
  res.json({ categories: listCategories() });
});

app.delete("/api/categories/:id", requirePerm("template.manage"), (req, res) => {
  const cur = db.prepare("SELECT * FROM categories WHERE id = ?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "Kategori tidak ditemukan." });
  const used = db.prepare("SELECT COUNT(*) c FROM templates WHERE category = ?").get(cur.id).c;
  if (used > 0) return res.status(409).json({ error: `Masih ada ${used} template di kategori ini. Pindahkan atau hapus template-nya dulu.` });
  if (listCategories().length <= 1) return res.status(409).json({ error: "Minimal harus ada satu kategori." });
  db.prepare("DELETE FROM categories WHERE id = ?").run(cur.id);
  deleteCategoryIconFile(cur.icon);
  logActivity(req.user, "category.delete", cur.label, null, req);
  res.json({ categories: listCategories() });
});

// ---------- STIKER (Editor > Add sticker) ----------
// Admin mengunggah gambar (PNG/WEBP/GIF/JPG; SVG ditolak karena bisa memuat skrip) dan mengelompokkannya per kategori.
// Hak akses: sama dengan "Edit template" (template.manage). Daftar publik dipakai layar booth.
const STICKER_EXT = { "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif", "image/jpeg": ".jpg" };
const STICKER_FILE_RE = /^stk-[A-Za-z0-9_-]+\.(?:png|webp|gif|jpg)$/;
function imageDims(filePath) {
  const fn = typeof sizeOf === "function" ? sizeOf : sizeOf.imageSize;
  const d = fn(fs.readFileSync(filePath));
  return { width: d?.width || 0, height: d?.height || 0 };
}
function listStickers() {
  const categories = db.prepare(`SELECT c.id, c.label, (SELECT COUNT(*) FROM stickers s WHERE s.category_id = c.id) AS count FROM sticker_categories c ORDER BY c.sort, c.rowid`).all();
  const stickers = db.prepare("SELECT id, category_id, name, file, width, height FROM stickers ORDER BY sort, rowid").all()
    .map((s) => ({ id: s.id, categoryId: s.category_id, name: s.name, url: toFullUrl(`/uploads/${s.file}`), width: s.width, height: s.height }));
  return { categories, uncategorized: stickers.filter((s) => !s.categoryId).length, stickers, builtin: builtinStickerCfg() };
}
// Stiker bawaan (gambar vektor di aplikasi): mode "auto" = hanya dipakai bila belum ada stiker unggahan, "on" = selalu tampil bersama stikermu, "off" = tidak tampil.
// hidden = daftar id stiker bawaan yang disembunyikan satu per satu.
function builtinStickerCfg() {
  try {
    const v = JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key = 'stickers_builtin'").get()?.value || "{}");
    return { mode: ["auto", "on", "off"].includes(v.mode) ? v.mode : "auto", hidden: Array.isArray(v.hidden) ? v.hidden.filter((x) => typeof x === "string").slice(0, 100) : [] };
  } catch { return { mode: "auto", hidden: [] }; }
}
const cleanStickerText = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

app.get("/api/stickers", (req, res) => res.json(listStickers()));
app.put("/api/stickers-builtin", requirePerm("template.manage"), (req, res) => {
  const b = req.body || {}, cur = builtinStickerCfg();
  const next = {
    mode: b.mode !== undefined ? (["auto", "on", "off"].includes(b.mode) ? b.mode : cur.mode) : cur.mode,
    hidden: Array.isArray(b.hidden) ? [...new Set(b.hidden.filter((x) => typeof x === "string" && /^builtin-[a-z0-9_-]{1,30}$/.test(x)))].slice(0, 100) : cur.hidden,
  };
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('stickers_builtin', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next));
  logActivity(req.user, "sticker.builtin", "stiker bawaan", { mode: next.mode, disembunyikan: next.hidden.length }, req);
  res.json(listStickers());
});

app.post("/api/stickers", requirePerm("template.manage"), upload.array("images", 40), (req, res) => {
  const files = req.files || [];
  const dropAll = () => files.forEach((f) => fs.unlink(f.path, () => {}));
  if (!files.length) return res.status(400).json({ error: "Pilih minimal satu gambar." });
  const catId = req.body?.categoryId ? String(req.body.categoryId) : null;
  if (catId && !db.prepare("SELECT 1 FROM sticker_categories WHERE id = ?").get(catId)) { dropAll(); return res.status(400).json({ error: "Kategori stiker tidak ditemukan." }); }
  const ins = db.prepare("INSERT INTO stickers (id, category_id, name, file, width, height, sort) VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort), -1) + 1 FROM stickers))");
  // Nama sama di kategori yang sama = "stiker yang sama": replace (bawaan) = ganti gambarnya (id, kategori, urutan tetap), skip = lewati, add = tambah sebagai stiker baru
  const onDup = ["replace", "skip", "add"].includes(req.body?.onDuplicate) ? req.body.onDuplicate : "replace";
  const findDup = db.prepare("SELECT id, file FROM stickers WHERE LOWER(name) = LOWER(?) AND COALESCE(category_id, '') = ? ORDER BY rowid LIMIT 1");
  const added = [], replaced = [], skipped = [], rejected = [];
  for (const f of files) {
    const ext = STICKER_EXT[f.mimetype];
    if (!ext || f.size > 3 * 1024 * 1024) { fs.unlink(f.path, () => {}); rejected.push(`${f.originalname}: harus PNG/WEBP/GIF/JPG maks. 3 MB`); continue; }
    let dims;
    try { dims = imageDims(f.path); } catch { dims = { width: 0, height: 0 }; }
    if (!dims.width || !dims.height || dims.width > 4000 || dims.height > 4000) { fs.unlink(f.path, () => {}); rejected.push(`${f.originalname}: bukan gambar valid / lebih dari 4000 px`); continue; }
    const stName = cleanStickerText(path.parse(f.originalname || "").name, 60);
    const dup = stName && onDup !== "add" ? findDup.get(stName, catId ?? "") : null;
    if (dup && onDup === "skip") { fs.unlink(f.path, () => {}); skipped.push(stName); continue; }
    const finalName = `stk-${nanoid(12)}${ext}`;
    fs.renameSync(f.path, path.join(config.dataDir, "uploads", finalName));
    if (dup) { // ganti gambar lama (nama file baru -> tidak ada cache lama yang tersangkut), lalu hapus file lama
      db.prepare("UPDATE stickers SET file = ?, width = ?, height = ? WHERE id = ?").run(finalName, dims.width, dims.height, dup.id);
      if (STICKER_FILE_RE.test(dup.file)) fs.unlink(path.join(config.dataDir, "uploads", dup.file), () => {});
      replaced.push(dup.id);
      continue;
    }
    const id = nanoid(10);
    ins.run(id, catId, stName, finalName, dims.width, dims.height);
    added.push(id);
  }
  if (added.length || replaced.length) logActivity(req.user, "sticker.upload", `${added.length} stiker baru${replaced.length ? `, ${replaced.length} diganti` : ""}`, { kategori: catId ?? "(tanpa kategori)", dilewati: skipped.length }, req);
  res.json({ added: added.length, replaced: replaced.length, skipped: skipped.length, rejected, ...listStickers() });
});

// ---- Aksi massal (Admin > Stiker): pilih beberapa stiker (ids) ATAU satu cakupan (scope: "all" | "none" = tanpa kategori | id kategori) ----
function pickStickers(b) {
  if (Array.isArray(b?.ids)) {
    const ids = [...new Set(b.ids.filter((x) => typeof x === "string"))].slice(0, 5000);
    return ids.length ? db.prepare(`SELECT * FROM stickers WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids) : [];
  }
  if (b?.scope === "all") return db.prepare("SELECT * FROM stickers").all();
  if (b?.scope === "none") return db.prepare("SELECT * FROM stickers WHERE category_id IS NULL").all();
  if (typeof b?.scope === "string" && b.scope) return db.prepare("SELECT * FROM stickers WHERE category_id = ?").all(b.scope);
  return null;
}
function dropStickerRows(rows) {
  if (!rows.length) return;
  db.exec("BEGIN");
  try { const del = db.prepare("DELETE FROM stickers WHERE id = ?"); for (const r of rows) del.run(r.id); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
  for (const r of rows) if (STICKER_FILE_RE.test(r.file)) fs.unlink(path.join(config.dataDir, "uploads", r.file), () => {});
}
app.post("/api/stickers/bulk-delete", requirePerm("template.manage"), (req, res) => {
  const rows = pickStickers(req.body);
  if (!rows) return res.status(400).json({ error: "Pilih stiker (ids) atau cakupan (scope)." });
  dropStickerRows(rows);
  if (rows.length) logActivity(req.user, "sticker.delete", `${rows.length} stiker`, { cakupan: Array.isArray(req.body?.ids) ? "dipilih" : String(req.body?.scope) }, req);
  res.json({ deleted: rows.length, ...listStickers() });
});
app.post("/api/stickers/bulk-move", requirePerm("template.manage"), (req, res) => {
  const rows = pickStickers(req.body);
  if (!rows) return res.status(400).json({ error: "Pilih stiker (ids) atau cakupan (scope)." });
  const cid = req.body?.categoryId ? String(req.body.categoryId) : null;
  if (cid && !db.prepare("SELECT 1 FROM sticker_categories WHERE id = ?").get(cid)) return res.status(400).json({ error: "Kategori stiker tidak ditemukan." });
  db.exec("BEGIN");
  try { const up = db.prepare("UPDATE stickers SET category_id = ? WHERE id = ?"); for (const r of rows) up.run(cid, r.id); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
  if (rows.length) logActivity(req.user, "sticker.move", `${rows.length} stiker`, { ke: cid ?? "(tanpa kategori)" }, req);
  res.json({ moved: rows.length, ...listStickers() });
});

app.put("/api/stickers/:id", requirePerm("template.manage"), (req, res) => {
  const cur = db.prepare("SELECT * FROM stickers WHERE id = ?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "Stiker tidak ditemukan." });
  const b = req.body || {};
  if (b.categoryId !== undefined) {
    const cid = b.categoryId ? String(b.categoryId) : null;
    if (cid && !db.prepare("SELECT 1 FROM sticker_categories WHERE id = ?").get(cid)) return res.status(400).json({ error: "Kategori stiker tidak ditemukan." });
    db.prepare("UPDATE stickers SET category_id = ? WHERE id = ?").run(cid, cur.id);
  }
  if (b.name !== undefined) db.prepare("UPDATE stickers SET name = ? WHERE id = ?").run(cleanStickerText(b.name, 60), cur.id);
  res.json(listStickers());
});

app.delete("/api/stickers/:id", requirePerm("template.manage"), (req, res) => {
  const cur = db.prepare("SELECT * FROM stickers WHERE id = ?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "Stiker tidak ditemukan." });
  db.prepare("DELETE FROM stickers WHERE id = ?").run(cur.id);
  if (STICKER_FILE_RE.test(cur.file)) fs.unlink(path.join(config.dataDir, "uploads", cur.file), () => {});
  logActivity(req.user, "sticker.delete", cur.name || cur.id, null, req);
  res.json(listStickers());
});

app.post("/api/sticker-categories", requirePerm("template.manage"), (req, res) => {
  const label = cleanStickerText(req.body?.label, 40);
  if (!label) return res.status(400).json({ error: "Nama kategori wajib diisi." });
  if (listStickers().categories.some((c) => c.label.toLowerCase() === label.toLowerCase())) return res.status(409).json({ error: "Kategori dengan nama itu sudah ada." });
  const id = `sc-${nanoid(8)}`;
  db.prepare("INSERT INTO sticker_categories (id, label, sort) VALUES (?, ?, (SELECT COALESCE(MAX(sort), -1) + 1 FROM sticker_categories))").run(id, label);
  logActivity(req.user, "sticker.category.create", label, null, req);
  res.json({ created: id, ...listStickers() });
});

app.put("/api/sticker-categories/:id", requirePerm("template.manage"), (req, res) => {
  const cur = db.prepare("SELECT * FROM sticker_categories WHERE id = ?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "Kategori tidak ditemukan." });
  const label = cleanStickerText(req.body?.label, 40);
  if (!label) return res.status(400).json({ error: "Nama kategori wajib diisi." });
  if (listStickers().categories.some((c) => c.id !== cur.id && c.label.toLowerCase() === label.toLowerCase())) return res.status(409).json({ error: "Kategori dengan nama itu sudah ada." });
  db.prepare("UPDATE sticker_categories SET label = ? WHERE id = ?").run(label, cur.id);
  logActivity(req.user, "sticker.category.rename", cur.label, { menjadi: label }, req);
  res.json(listStickers());
});

// Hapus kategori. Bawaan: stikernya TIDAK ikut terhapus, pindah ke "Tanpa kategori". Dengan ?withStickers=1 stikernya ikut dihapus.
function removeStickerCategories(cats, withStickers) {
  let removedStickers = 0;
  for (const c of cats) {
    if (withStickers) { const rows = db.prepare("SELECT * FROM stickers WHERE category_id = ?").all(c.id); dropStickerRows(rows); removedStickers += rows.length; }
    else db.prepare("UPDATE stickers SET category_id = NULL WHERE category_id = ?").run(c.id);
    db.prepare("DELETE FROM sticker_categories WHERE id = ?").run(c.id);
  }
  return removedStickers;
}
app.delete("/api/sticker-categories/:id", requirePerm("template.manage"), (req, res) => {
  const cur = db.prepare("SELECT * FROM sticker_categories WHERE id = ?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "Kategori tidak ditemukan." });
  const withStickers = req.query.withStickers === "1";
  const removed = removeStickerCategories([cur], withStickers);
  logActivity(req.user, "sticker.category.delete", cur.label, withStickers ? { stikerIkutDihapus: removed } : null, req);
  res.json({ removedStickers: removed, ...listStickers() });
});
// Hapus banyak kategori sekaligus: { ids: [...] } atau { all: true }, withStickers: true/false
app.post("/api/sticker-categories/bulk-delete", requirePerm("template.manage"), (req, res) => {
  const b = req.body || {};
  const all = db.prepare("SELECT * FROM sticker_categories").all();
  const ids = Array.isArray(b.ids) ? new Set(b.ids.filter((x) => typeof x === "string")) : null;
  const cats = b.all === true ? all : ids ? all.filter((c) => ids.has(c.id)) : null;
  if (!cats) return res.status(400).json({ error: "Pilih kategori (ids) atau semua (all)." });
  const removed = removeStickerCategories(cats, b.withStickers === true);
  if (cats.length) logActivity(req.user, "sticker.category.delete", `${cats.length} kategori`, { stikerIkutDihapus: b.withStickers === true ? removed : 0 }, req);
  res.json({ deletedCategories: cats.length, removedStickers: removed, ...listStickers() });
});

app.get("/api/templates", (req, res) => {
  const rows = db.prepare("SELECT * FROM templates ORDER BY created_at DESC").all();
  res.json(rows.map(formatTemplate));
});

// Bikin template BARU ala dslrBooth: ukuran kanvas dipilih DULU (kertas + dpi),
// bukan ditebak dari ukuran file gambar. Gambar awal sekarang OPSIONAL —
// kalau dikirim, dipasang sebagai layer gambar paling belakang.
app.post("/api/templates", requirePerm("template.manage"), upload.single("initialImage"), (req, res) => {
  const { category, name, price, paperSize, orientation, dpi, backgroundColor } = req.body;
  const width = Math.round(Number(req.body.canvasWidth));
  const height = Math.round(Number(req.body.canvasHeight));
  if (!width || !height || width < 50 || height < 50 || width > 12000 || height > 12000) {
    return res.status(400).json({ error: "canvasWidth & canvasHeight wajib angka (50-12000 px)." });
  }

  const initialLayers = [];
  const file = req.file;
  if (file) {
    const finalName = saveUploadedFile(file);
    initialLayers.push({
      id: nanoid(), type: "image", name: "Background", imageUrl: `/uploads/${finalName}`,
      xPct: 0, yPct: 0, widthPct: 100, heightPct: 100, rotation: 0,
    });
  }

  const id = nanoid();
  db.prepare(`
    INSERT INTO templates (id, name, category, background_url, canvas_width, canvas_height, layers, price,
                           background_color, paper_size, orientation, dpi)
    VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, name || "Template Baru", validCategory(category), width, height, JSON.stringify(initialLayers), Number(price) || 0,
    backgroundColor || "#ffffff", paperSize || "custom", orientation === "landscape" ? "landscape" : "portrait", Number(dpi) || 300
  );

  const row = db.prepare("SELECT * FROM templates WHERE id = ?").get(id);
  logActivity(req.user, req.body.imported === "1" ? "template.import" : "template.create", name || "Template Baru", { ukuran: `${width}x${height}`, kertas: paperSize || "custom" }, req);
  res.json(formatTemplate(row));
});

// Upload gambar TAMBAHAN (dekorasi/sticker/dsb) buat dipakai sebagai layer
// bertipe "image" di editor. Beda dari initialImage di atas — ini dipanggil
// berkali-kali tiap admin nambah elemen gambar baru ke template yang sedang diedit.
app.post("/api/templates/:id/assets", requirePerm("template.manage"), upload.single("image"), (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: "File gambar wajib diupload" });
  const finalName = saveUploadedFile(file);
  res.json({ url: `/uploads/${finalName}`, fullUrl: toFullUrl(`/uploads/${finalName}`) });
});

function saveUploadedFile(file) {
  const ext = path.extname(file.originalname) || ".png";
  const finalName = `${file.filename}${ext}`;
  fs.renameSync(file.path, path.join(config.dataDir, "uploads", finalName));
  return finalName;
}

// Simpan SELURUH layer (posisi, urutan depan-belakang, isi tiap elemen) + harga.
// Dipanggil tiap kali admin klik "Simpan" di editor.
// Ubah HARGA banyak template sekaligus (menu Admin > Harga). Atomik: kalau ada satu yang tidak valid, tidak ada yang berubah.
// body: { items: [{ id, price }] }. Mengembalikan daftar { id, name, from, to } supaya halaman bisa menampilkan "Batalkan" (kirim balik harga lama).
const MAX_TEMPLATE_PRICE = 10_000_000;
/** Terapkan harga banyak template secara atomik. Kembali { changed, unchanged } atau { error, status, missing }. Dipakai menu Harga dan Remote Booth. */
function applyTemplatePrices(items) {
  if (!Array.isArray(items) || !items.length || items.length > 2000) return { status: 400, error: "items wajib berupa daftar 1-2000 template." };
  const want = new Map();
  for (const it of items) {
    const price = Number(it?.price);
    if (typeof it?.id !== "string" || !it.id) return { status: 400, error: "Ada template tanpa id." };
    if (!Number.isFinite(price) || price < 0 || price > MAX_TEMPLATE_PRICE) return { status: 400, error: `Harga tidak valid (0 sampai ${MAX_TEMPLATE_PRICE.toLocaleString("id-ID")}).` };
    want.set(it.id, Math.round(price));
  }
  const rows = new Map(db.prepare(`SELECT id, name, price FROM templates WHERE id IN (${[...want.keys()].map(() => "?").join(",")})`).all(...want.keys()).map((r) => [r.id, r]));
  const missing = [...want.keys()].filter((id) => !rows.has(id));
  if (missing.length) return { status: 404, error: "Ada template yang tidak ditemukan (mungkin sudah dihapus). Muat ulang halaman.", missing };
  const changed = [];
  db.exec("BEGIN");
  try {
    const up = db.prepare("UPDATE templates SET price = ? WHERE id = ?");
    for (const [id, to] of want) {
      const r = rows.get(id), from = r.price || 0;
      if (from === to) continue;
      up.run(to, id);
      changed.push({ id, name: r.name, from, to });
    }
    db.exec("COMMIT");
  } catch (e) { try { db.exec("ROLLBACK"); } catch { /* sudah */ } console.error("[harga] gagal:", e.message); return { status: 500, error: "Gagal menyimpan harga. Tidak ada yang berubah." }; }
  return { changed, unchanged: want.size - changed.length };
}
app.put("/api/templates/prices", requirePerm("template.manage"), (req, res) => {
  const r = applyTemplatePrices(req.body?.items);
  if (r.error) return res.status(r.status).json({ error: r.error, ...(r.missing ? { missing: r.missing } : {}) });
  const { changed } = r;
  if (changed.length) {
    const sample = changed.slice(0, 15).map((c) => `${c.name}: ${c.from} → ${c.to}`);
    logActivity(req.user, req.body?.undo ? "template.price.undo" : "template.price.bulk", `${changed.length} template`, { jumlah: changed.length, contoh: sample, ...(changed.length > 15 ? { lainnya: changed.length - 15 } : {}) }, req);
  }
  res.json({ ok: true, changed, unchanged: r.unchanged });
});

app.put("/api/templates/:id/layers", requirePerm("template.manage"), (req, res) => {
  const { layers, price, name, category, backgroundColor, paperSize, orientation, dpi, canvasWidth, canvasHeight } = req.body;
  // WAJIB divalidasi — JSON.stringify(undefined) bukan JSON valid dan bakal
  // bikin SEMUA template gagal dimuat saat GET /api/templates.
  if (!Array.isArray(layers)) {
    return res.status(400).json({ error: "layers wajib berupa array." });
  }
  const current = db.prepare("SELECT * FROM templates WHERE id = ?").get(req.params.id);
  if (!current) return res.status(404).json({ error: "Template tidak ditemukan." });

  const w = Math.round(Number(canvasWidth)) || current.canvas_width;
  const h = Math.round(Number(canvasHeight)) || current.canvas_height;
  db.prepare(`
    UPDATE templates SET layers = ?, price = ?, name = ?, category = ?, background_color = ?,
      paper_size = ?, orientation = ?, dpi = ?, canvas_width = ?, canvas_height = ?
    WHERE id = ?
  `).run(
    JSON.stringify(layers),
    price !== undefined ? Number(price) || 0 : current.price,
    name || current.name,
    category ? validCategory(category, current.category) : current.category,
    backgroundColor || current.background_color,
    paperSize || current.paper_size,
    orientation === "landscape" || orientation === "portrait" ? orientation : current.orientation,
    Number(dpi) || current.dpi,
    w, h,
    req.params.id
  );
  const prevLayers = (() => { try { return JSON.parse(current.layers || "[]").length; } catch { return 0; } })();
  const detail = { layer: layers.length };
  if (prevLayers !== layers.length) detail.layerSebelumnya = prevLayers;
  if (name && name !== current.name) detail.nama = { from: current.name, to: name };
  if (price !== undefined && Number(price) !== current.price) detail.harga = { from: current.price, to: Number(price) || 0 };
  if (w !== current.canvas_width || h !== current.canvas_height) detail.ukuran = { from: `${current.canvas_width}x${current.canvas_height}`, to: `${w}x${h}` };
  logActivity(req.user, "template.update", name || current.name, detail, req);
  res.json({ ok: true });
});

// Ubah ukuran kanvas MANUAL — dipakai kalau deteksi otomatis pas upload salah
// (misal gara-gara format PNG tertentu gagal dibaca library-nya), sehingga
// posisi semua layer meleset dari ukuran asli file template.
app.put("/api/templates/:id/canvas-size", requirePerm("template.manage"), (req, res) => {
  const { canvasWidth, canvasHeight } = req.body;
  const w = Number(canvasWidth);
  const h = Number(canvasHeight);
  if (!w || !h || w <= 0 || h <= 0) {
    return res.status(400).json({ error: "canvasWidth & canvasHeight wajib angka positif." });
  }
  db.prepare("UPDATE templates SET canvas_width = ?, canvas_height = ? WHERE id = ?").run(w, h, req.params.id);
  res.json({ ok: true });
});

app.delete("/api/templates/:id", requirePerm("template.manage"), (req, res) => {
  // CATATAN: sengaja TIDAK langsung hapus file gambarnya di sini. Kalau ada
  // konsumen yang lagi di tengah sesi foto pakai template ini pas admin hapus,
  // file yang masih dia butuhin buat compose hasil akhir bisa ke-delete duluan
  // dan hasil fotonya jadi rusak. File yang beneran gak kepake dibersihin
  // belakangan lewat endpoint /api/templates/cleanup-orphaned-files (manual,
  // dijalankan admin pas yakin gak ada sesi yang lagi jalan, misal akhir hari).
  const gone = db.prepare("SELECT name FROM templates WHERE id = ?").get(req.params.id);
  db.prepare("DELETE FROM templates WHERE id = ?").run(req.params.id);
  logActivity(req.user, "template.delete", gone?.name ?? req.params.id, null, req);
  res.json({ ok: true });
});

// Bintang favorit: template favorit yang tampil di booth kalau Tampilan > Template diatur "pilih dari favorit".
app.put("/api/templates/:id/favorite", requirePerm("template.manage"), (req, res) => {
  const t = db.prepare("SELECT name, favorite FROM templates WHERE id = ?").get(req.params.id);
  if (!t) return res.status(404).json({ error: "Template tidak ditemukan." });
  const value = typeof req.body?.favorite === "boolean" ? (req.body.favorite ? 1 : 0) : t.favorite ? 0 : 1;
  db.prepare("UPDATE templates SET favorite = ? WHERE id = ?").run(value, req.params.id);
  logActivity(req.user, value ? "template.favorite" : "template.unfavorite", t.name, null, req);
  res.json({ favorite: !!value });
});

// Saklar "Template animasi": template ini menghasilkan GIF gerak + klip mentah per foto (lihat Pengaturan > GIF & Video).
app.put("/api/templates/:id/animated", requirePerm("template.manage"), (req, res) => {
  const t = db.prepare("SELECT name, animated FROM templates WHERE id = ?").get(req.params.id);
  if (!t) return res.status(404).json({ error: "Template tidak ditemukan." });
  const value = typeof req.body?.animated === "boolean" ? (req.body.animated ? 1 : 0) : t.animated ? 0 : 1;
  db.prepare("UPDATE templates SET animated = ? WHERE id = ?").run(value, req.params.id);
  logActivity(req.user, value ? "template.animated_on" : "template.animated_off", t.name, null, req);
  res.json({ animated: !!value });
});

// Aksi yang terjadi di sisi browser (ekspor file template, cetak tes) dicatat lewat sini.
app.post("/api/templates/:id/audit", requirePerm("template.manage"), (req, res) => {
  const action = { export: "template.export", print_test: "template.print_test" }[req.body?.action];
  if (!action) return res.status(400).json({ error: "Aksi tidak dikenal." });
  const t = db.prepare("SELECT name FROM templates WHERE id = ?").get(req.params.id);
  if (!t) return res.status(404).json({ error: "Template tidak ditemukan." });
  logActivity(req.user, action, t.name, null, req);
  res.json({ ok: true });
});

// Bersihin file di folder uploads/ yang UDAH GAK DIPAKAI template mana pun lagi
// (sisa dari template yang pernah dihapus). Aman dijalankan kapan saja karena
// cuma hapus file yang beneran orphan — tapi disarankan pas gak ada sesi
// konsumen yang lagi jalan (misal tutup toko), buat jaga-jaga.
function cleanupOrphanedFiles() {
  const allTemplates = db.prepare("SELECT layers FROM templates").all();
  const usedFilenames = new Set();
  for (const row of allTemplates) {
    try {
      const layers = JSON.parse(row.layers || "[]");
      for (const layer of layers) {
        if (layer.type === "image" && layer.imageUrl) {
          const filename = layer.imageUrl.split("/uploads/")[1];
          if (filename) usedFilenames.add(filename);
        }
      }
    } catch {
      // template dengan layers rusak — lewati, gak masalah buat proses cleanup ini
    }
  }

  // PENTING: folder uploads/ juga dipakai buat simpan hasil foto akhir
  // konsumen (yang dilayani lewat link QR download) — file-file ITU BUKAN
  // "orphan", jangan ikut kehapus. Kecualikan semua yang tercatat di
  // tabel sessions, biar cleanup ini cuma nyentuh sisa file template lama.
  const allSessions = db.prepare("SELECT final_image_path, gif_path, video_path FROM sessions").all();
  for (const s of allSessions) {
    for (const p of [s.final_image_path, s.gif_path, s.video_path]) {
      const filename = p && p.split("/uploads/")[1];
      if (filename) usedFilenames.add(filename);
    }
  }
  // Foto mentah, klip Live, dan file sesi lain (tabel session_files) juga milik sesi: JANGAN ikut terhapus
  for (const f of db.prepare("SELECT path FROM session_files").all()) {
    const filename = f.path && f.path.split("/uploads/")[1];
    if (filename) usedFilenames.add(filename);
  }
  // Ikon kategori unggahan admin juga JANGAN ikut terhapus
  for (const c of db.prepare("SELECT icon FROM categories WHERE icon LIKE 'upload:%'").all()) {
    const filename = c.icon.split("/uploads/")[1];
    if (filename) usedFilenames.add(filename);
  }
  // Stiker unggahan admin juga JANGAN ikut terhapus
  for (const st of db.prepare("SELECT file FROM stickers").all()) usedFilenames.add(st.file);
  // Gambar yang dipakai pengaturan tampilan (latar Start, logo, say cheese, layar pengingat) juga JANGAN ikut terhapus
  JSON.stringify(settingsStore.load(), (k, v) => {
    if (typeof v === "string" && v.startsWith("/uploads/")) usedFilenames.add(v.split("/uploads/")[1]);
    return v;
  });

  const uploadsDir = path.join(config.dataDir, "uploads");
  const allFiles = fs.readdirSync(uploadsDir);
  let deletedCount = 0;
  const MIN_AGE_MS = 6 * 60 * 60 * 1000; // file baru jangan disentuh: unggahan yang sedang berjalan, atau gambar hasil impor pengaturan / template yang belum sempat disimpan (Save)
  let skipped = 0;
  for (const filename of allFiles) {
    if (filename === ".gitkeep" || usedFilenames.has(filename)) continue;
    const fp = path.join(uploadsDir, filename);
    try {
      const st = fs.statSync(fp);
      if (!st.isFile() || Date.now() - st.mtimeMs < MIN_AGE_MS) { skipped++; continue; }
      fs.unlinkSync(fp);
      deletedCount++;
    } catch (err) { skipped++; console.warn(`[cleanup-orphan] lewati ${filename}: ${err.code || err.message}`); }
  }

  return { deletedCount, skipped };
}
app.post("/api/templates/cleanup-orphaned-files", requirePerm("tools.maintenance"), (req, res) => {
  const r = cleanupOrphanedFiles();
  logActivity(req.user, "files.cleanup", "file tidak terpakai", { dihapus: r.deletedCount }, req);
  res.json({ ok: true, deletedCount: r.deletedCount, skipped: r.skipped });
});

// ---------- PENYIMPANAN: ukuran folder + bersihkan arsip lama ----------
// uploads = sementara (link QR, aset template; dihapus otomatis sesuai retensi). output = ARSIP PERMANEN per tanggal (tidak pernah dihapus otomatis).
function dirStats(dir) {
  let bytes = 0, files = 0;
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const fp = path.join(d, e.name);
      if (e.isDirectory()) walk(fp);
      else if (e.isFile()) { try { bytes += fs.statSync(fp).size; files++; } catch { /* hilang saat dihitung */ } }
    }
  };
  walk(dir);
  return { bytes, files };
}
const DATE_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;
let storageCache = { at: 0, v: null };
function getStorage(fresh) {
  if (!storageCache.v || Date.now() - storageCache.at > 20000 || fresh) {
    const out = outputDir();
    const days = [];
    try {
      for (const d of fs.readdirSync(out)) {
        if (!DATE_DIR_RE.test(d)) continue;
        const st = dirStats(path.join(out, d));
        let sessions = 0; try { sessions = fs.readdirSync(path.join(out, d), { withFileTypes: true }).filter((e) => e.isDirectory()).length; } catch { /* abaikan */ }
        days.push({ date: d, bytes: st.bytes, sessions });
      }
    } catch { /* folder arsip belum ada */ }
    days.sort((a, b) => (a.date < b.date ? 1 : -1));
    const other = fs.existsSync(out) ? dirStats(out).bytes - days.reduce((n, x) => n + x.bytes, 0) : 0;
    storageCache = { at: Date.now(), v: {
      disk: diskInfo(),
      uploads: dirStats(path.join(config.dataDir, "uploads")),
      output: { path: out, bytes: days.reduce((n, x) => n + x.bytes, 0), sessions: days.reduce((n, x) => n + x.sessions, 0), otherBytes: Math.max(0, other), days: days.slice(0, 60), dayCount: days.length, oldest: days.length ? days[days.length - 1].date : null },
      backups: dirStats(path.join(config.dataDir, "backups")),
      library: dirStats(config.libraryDir),
      retentionDays: uploadsDays(),
    } };
  }
  return storageCache.v;
}
app.get("/api/storage", requirePerm("tools.maintenance"), (req, res) => res.json(getStorage(req.query.fresh === "1")));

// Hapus folder tanggal di arsip yang lebih tua dari N hari. Hanya folder bernama YYYY-MM-DD; folder lain tidak disentuh.
function archiveCleanup(daysIn) {
  const days = Math.floor(Number(daysIn));
  if (!Number.isFinite(days) || days < 7 || days > 3650) return { status: 400, error: "Isi batas hari antara 7 dan 3650." };
  const cut = new Date(); cut.setHours(0, 0, 0, 0); cut.setDate(cut.getDate() - days);
  const cutoff = `${cut.getFullYear()}-${String(cut.getMonth() + 1).padStart(2, "0")}-${String(cut.getDate()).padStart(2, "0")}`;
  const out = outputDir();
  let removedDays = 0, freed = 0, failed = 0;
  try {
    for (const d of fs.readdirSync(out)) {
      if (!DATE_DIR_RE.test(d) || d >= cutoff) continue;
      const dir = path.join(out, d);
      const sz = dirStats(dir).bytes;
      try { fs.rmSync(dir, { recursive: true, force: true }); removedDays++; freed += sz; } catch (err) { failed++; console.warn(`[arsip] gagal hapus ${d}: ${err.code || err.message}`); }
    }
  } catch (err) { return { status: 500, error: `Folder arsip tidak bisa dibaca: ${err.code || err.message}` }; }
  storageCache = { at: 0, v: null }; diskCache = { at: 0, v: null };
  return { days, removedDays, freedBytes: freed, failed, cutoff };
}
app.post("/api/storage/archive-cleanup", requirePerm("tools.maintenance"), (req, res) => {
  const r = archiveCleanup(req.body?.olderThanDays);
  if (r.error) return res.status(r.status).json({ error: r.error });
  logActivity(req.user, "storage.archive-cleanup", "arsip foto lama", { lebihTuaDariHari: r.days, hariDihapus: r.removedDays, bytes: r.freedBytes }, req);
  res.json({ ok: true, removedDays: r.removedDays, freedBytes: r.freedBytes, failed: r.failed, cutoff: r.cutoff });
});

function formatTemplate(row) {
  // try/catch di sini itu PERTAHANAN KEDUA — kalau ada baris lama yang
  // kebetulan udah kadung rusak (data JSON gak valid), 1 baris itu gak
  // sampai bikin SELURUH daftar template gagal dimuat (yang berarti kiosk
  // konsumen ikut mati total). Baris yang rusak cuma dianggap "tanpa layer"
  // sampai admin masuk dan simpan ulang.
  let layers = [];
  try {
    layers = JSON.parse(row.layers || "[]").map((layer) =>
      layer.imageUrl ? { ...layer, imageUrl: toFullUrl(layer.imageUrl) } : layer
    );
  } catch (err) {
    console.error(`[template] Data layers rusak buat template "${row.name}" (id: ${row.id}):`, err.message);
  }
  // thumbnailUrl buat ditampilkan di layar pilih template konsumen —
  // dari layer gambar PALING BAWAH (index 0), atau fallback background_url lama.
  const firstImageLayer = layers.find((l) => l.type === "image");
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    thumbnailUrl: firstImageLayer?.imageUrl || (row.background_url ? toFullUrl(row.background_url) : null),
    canvasWidth: row.canvas_width,
    canvasHeight: row.canvas_height,
    backgroundColor: row.background_color || "#ffffff",
    favorite: !!row.favorite,
    animated: !!row.animated,
    paperSize: row.paper_size || "custom",
    orientation: row.orientation || "portrait",
    dpi: row.dpi || 300,
    layers,
    price: row.price,
  };
}

function toFullUrl(pathOrUrl) {
  // IDEMPOTEN: kalau udah full URL (http://...), jangan di-prefix lagi.
  // Ini WAJIB karena admin editor nyimpen ulang layer yang imageUrl-nya
  // udah dalam bentuk full URL (hasil dari GET sebelumnya) — tanpa cek ini,
  // domain bakal ke-tempel dobel tiap kali admin save ulang template yang
  // sudah pernah dibuka (jadi http://host:4000http://host:4000/uploads/...).
  const base = urlCtx.getStore()?.local ? `http://localhost:${config.port}` : `http://${config.publicHost}:${config.port}`;
  // URL /uploads/ yang tersimpan dengan IP lama (LAN berubah) / localhost ditulis ulang ke alamat yang benar untuk peminta ini.
  const m = /^https?:\/\/(?:localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(\/uploads\/.*)$/.exec(pathOrUrl);
  if (m) return base + m[1];
  if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl;
  return base + pathOrUrl;
}

// ---------- PENGATURAN & STATUS ----------

// Dipakai layar booth (publik): hanya info yang aman dilihat konsumen (tanpa PIN, key, folder ekspor).
app.get("/api/settings/public", async (req, res) => {
  const store = db.prepare("SELECT store_name FROM store_settings WHERE id = 1").get();
  const pay = await paymentState();
  const kiosk = settingsStore.forKiosk();
  // Alamat gambar (latar Start, logo, "say cheese") dijadikan alamat penuh supaya bisa dimuat dari browser mana pun
  const d = kiosk.display;
  for (const o of [d.startScreen, d.capture, d.reminder]) {
    for (const k of ["image", "sayCheeseImage", "backgroundImage", "logoImage"]) if (o[k]) o[k] = toFullUrl(o[k]);
  }
  if (d.brand?.logo) d.brand.logo = toFullUrl(d.brand.logo);
  for (const f of kiosk.editor?.filters ?? []) if (f.lut?.url) f.lut.url = toFullUrl(f.lut.url);
  kiosk.flow = { steps: kiosk.general.flow.steps, payFirst: flatPriceInfo() };
  res.json({ storeName: store?.store_name, ...kiosk, payment: { mode: pay.mode, free: pay.mode === "none", qrisUsable: !!(pay.simulate || (pay.qrisConfigured && pay.online)), methods: pay.methods, online: pay.online, simulate: !!pay.simulate, testPayment: pay.mode !== "voucher" && pay.mode !== "none" && !!pay.qrisConfigured && !pay.simulate && isTestPayment(), qrisDown: pay.mode !== "voucher" && pay.mode !== "none" && !pay.methods.includes("qris") && !!(pay.qrisConfigured || pay.simulate),
    discount: cloud.discountEnabled() && pay.methods.includes("qris") } });
});

// ---------- IZIN FOTO (SOSMED / DIPAJANG DI TOKO) ----------
// Tamu menjawab di booth: bit 1 = boleh dibagikan di sosmed, bit 2 = boleh dipajang di mading/toko (3 = keduanya, 0 = tidak, NULL = belum dijawab).
// Jawabannya dipakai untuk menyalin semua file sesi ke output/_BOLEH-SOSMED/<tanggal>_<id>_<IZIN>/ dan/atau output/_BOLEH-MADING/...
// (IZIN = SOSMED / MADING / SOSMED+MADING). Penandanya hanya nama folder, tanpa file .txt. Folder sesi asli tidak di-rename (path-nya dipakai database).
const SOCIAL_BITS = [{ bit: 1, dir: "_BOLEH-SOSMED", marker: "IZIN-SOSMED.txt", note: "Tamu mengizinkan foto sesi ini dibagikan di sosmed." },
  { bit: 2, dir: "_BOLEH-MADING", marker: "IZIN-MADING.txt", note: "Tamu mengizinkan foto sesi ini dipajang di mading / toko." }];
const SOSMED_DIR = SOCIAL_BITS[0].dir;
// Penanda tambahan berupa FOLDER KOSONG bernama tanggal_idsesi_<AKHIRAN> (tanpa salinan foto, jadi tidak makan ruang disk):
//   _BOLEH-KEDUANYA = tamu mengizinkan sosmed DAN mading (fotonya sudah ada di dua folder BOLEH di atas)
//   _TIDAK-BOLEH    = tamu menolak
//   _BELUM-DIJAWAB  = pertanyaan izin aktif tapi tamu tidak memilih (hanya dibuat kalau Tampilan > Izin foto dinyalakan)
const MARKER_DIRS = [
  { dir: "_BOLEH-KEDUANYA", suffix: "KEDUANYA", when: (v) => v === 3 },
  { dir: "_TIDAK-BOLEH", suffix: "TIDAK-BOLEH", when: (v) => v === 0 },
  { dir: "_BELUM-DIJAWAB", suffix: "BELUM-DIJAWAB", when: (v) => v === null && !!settingsStore.load().general?.consent?.enabled },
];
const normConsent = (v) => (Number.isInteger(v) && v >= 0 && v <= 3 ? v : null);
function findSessionFolder(id) {
  try {
    for (const d of fs.readdirSync(outputDir()).sort().reverse()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      const p = path.join(outputDir(), d, id);
      if (fs.existsSync(p)) return { date: d, dir: p };
    }
  } catch { /* folder keluaran belum ada */ }
  return null;
}
const isMarker = (n) => /^(IZIN-SOSMED|IZIN-MADING|TIDAK-ADA-IZIN)\.txt$/.test(n);
function copyMissing(from, to) { // salin hanya file yang belum ada / beda ukuran (aman dipanggil berulang)
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (isMarker(e.name)) continue;
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyMissing(a, b);
    else { try { if (!fs.existsSync(b) || fs.statSync(b).size !== fs.statSync(a).size) fs.copyFileSync(a, b); } catch { /* file sedang ditulis: coba lagi nanti */ } }
  }
}
const socialSeen = new Map(); // id -> izin terakhir yang sudah disinkron di sesi aplikasi ini (supaya membuka daftar tidak memindai folder berulang)
function syncSocial(id) {
  const row = db.prepare("SELECT social_consent FROM sessions WHERE id = ?").get(id);
  const f = findSessionFolder(id);
  if (!row || !f) return;
  const v = row.social_consent;
  // sisa file penanda .txt dari versi lama dibersihkan; penandanya sekarang hanya nama folder
  for (const n of fs.readdirSync(f.dir)) if (isMarker(n)) { try { fs.rmSync(path.join(f.dir, n), { force: true }); } catch { /* abaikan */ } }
  const label = v === 3 ? "SOSMED+MADING" : v === 1 ? "SOSMED" : v === 2 ? "MADING" : "";
  const base = `${f.date}_${id}`;
  const dropOld = (root, want) => { // hapus penanda/salinan lama (nama beda kalau izin berubah)
    try {
      for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) if ((d === base || d.startsWith(base + "_")) && d !== want) fs.rmSync(path.join(root, d), { recursive: true, force: true });
    } catch { /* abaikan */ }
  };
  for (const o of SOCIAL_BITS) {
    const root = path.join(outputDir(), o.dir);
    const want = v !== null && (v & o.bit) ? `${base}_${label}` : null;
    dropOld(root, want);
    if (want) copyMissing(f.dir, path.join(root, want));
  }
  for (const m of MARKER_DIRS) { // folder kosong sebagai penanda (jangan menyalin foto lagi)
    const root = path.join(outputDir(), m.dir);
    const want = m.when(v) ? `${base}_${m.suffix}` : null;
    dropOld(root, want);
    if (want) { try { fs.mkdirSync(path.join(root, want), { recursive: true }); } catch { /* abaikan */ } }
  }
  socialSeen.set(id, String(v));
  gallery.pushSocial(id, f.dir).catch(() => {});
}
// File GIF / video / klip menyusul beberapa saat setelah sesi selesai -> sinkron ulang beberapa kali
function scheduleSocial(id) {
  for (const ms of [0, 90000, 360000]) setTimeout(() => { try { syncSocial(id); } catch (e) { console.error("[izin-foto]", e.message); } }, ms);
}
app.get("/api/social/list", requirePerm("settings.manage"), (req, res) => {
  const days = Math.max(1, Math.min(365, Number(req.query.days) || 30));
  const st = String(req.query.status || "sosmed");
  const cond = { sosmed: "(social_consent & 1) = 1", mading: "(social_consent & 2) = 2", denied: "social_consent = 0", unknown: "social_consent IS NULL", all: "1=1" }[st] || "(social_consent & 1) = 1";
  const rows = db.prepare(`SELECT id, mode, final_image_path, gif_path, video_path, share_token, social_consent, created_at FROM sessions WHERE ${cond} AND created_at >= datetime('now', ?) ORDER BY created_at DESC LIMIT 500`).all(`-${days} days`);
  const items = rows.map((r) => {
    const f = findSessionFolder(r.id);
    if (socialSeen.get(r.id) !== String(r.social_consent)) { try { syncSocial(r.id); } catch { /* abaikan */ } } // melengkapi penanda folder untuk sesi lama (semua status izin), cukup sekali per perubahan izin
    const main = r.final_image_path || r.gif_path || r.video_path;
    return { id: r.id, mode: r.mode, consent: r.social_consent, createdAt: r.created_at, previewUrl: main ? toFullUrl(main) : null, isVideo: !r.final_image_path && !r.gif_path && !!r.video_path, folder: f ? f.dir : null };
  });
  res.json({ items, roots: [...SOCIAL_BITS.map((o) => o.dir), ...MARKER_DIRS.map((m) => m.dir)].map((dir) => ({ label: dir, path: path.join(outputDir(), dir) })) });
});
app.post("/api/social/:id", requirePerm("settings.manage"), (req, res) => {
  const id = String(req.params.id);
  if (!SAFE_ID.test(id)) return res.status(400).json({ error: "Id sesi tidak valid." });
  if (!db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(id)) return res.status(404).json({ error: "Sesi tidak ditemukan." });
  const b = req.body ?? {};
  const v = b.consent === null ? null : normConsent(b.consent);
  if (b.consent !== null && v === null) return res.status(400).json({ error: "Nilai izin harus 0-3." });
  db.prepare("UPDATE sessions SET social_consent = ? WHERE id = ?").run(v, id);
  try { syncSocial(id); } catch (e) { console.error("[izin-foto]", e.message); }
  logActivity(req.user, "social.consent", id, { izin: v === null ? "belum" : v === 0 ? "tidak" : v === 3 ? "sosmed + mading" : v === 1 ? "sosmed saja" : "mading saja" }, req);
  res.json({ ok: true, consent: v });
});

// ---------- EVENT (satu booth = satu event berjalan) ----------
const events = require("./events");
app.get("/api/events", requirePerm("settings.manage"), (req, res) => {
  const cur = events.current();
  const all = req.query.all === "1"; // tampilkan semua event lama (maks 500), bukan 15 terakhir
  const pastAll = events.list(all ? 500 : 16).filter((e) => e.id !== cur?.id); // event berjalan tidak dihitung sebagai "lama"
  res.json({ current: cur ? { ...cur, ...events.stats(cur.id) } : null, past: all ? pastAll : pastAll.slice(0, 15), hasMore: !all && pastAll.length > 15 });
});
// Ganti nama event. Folder _EVENT/<nama> ikut dipindah (kalau gagal, mis. sedang dibuka di Explorer, nama TIDAK diubah). Ringkasan yang sudah terkirim ke kasir tetap bernama lama.
app.put("/api/events/:id", requirePerm("settings.manage"), (req, res) => {
  const nm = String(req.body?.name ?? "").trim().slice(0, 60);
  if (!nm) return res.status(400).json({ error: "Nama event wajib diisi." });
  const ef = require("./eventFolders");
  const old = db.prepare("SELECT * FROM events WHERE id = ?").get(String(req.params.id));
  if (!old) return res.status(404).json({ error: "Event tidak ditemukan." });
  if (old.name === nm) return res.json({ ok: true, unchanged: true });
  const shared = !!db.prepare("SELECT 1 x FROM events WHERE id != ? AND name = ?").get(old.id, old.name) || db.prepare("SELECT name FROM events WHERE id != ?").all(old.id).some((e) => ef.safeName(e.name) === ef.safeName(old.name));
  const mv = ef.renameEventFolder({ outRoot: outputDir(), oldName: old.name, newName: nm, sharedWithOther: shared });
  if (mv.error) return res.status(409).json({ error: mv.error });
  const r = events.rename(old.id, nm);
  if (!r.ok) { if (mv.moved) { try { fs.renameSync(path.join(outputDir(), ef.ROOT_NAME, ef.safeName(nm)), path.join(outputDir(), ef.ROOT_NAME, ef.safeName(old.name))); } catch { /* */ } } return res.status(r.status).json({ error: r.error }); }
  if (!old.ended_at) settingsStore.update({ event: { name: nm } }); // judul layar Start mengikuti nama event berjalan
  logActivity(req.user, "event.rename", nm, { dari: old.name, folderDipindah: !!mv.moved }, req);
  res.json({ ok: true, folderMoved: !!mv.moved, note: mv.note || null });
});
// Hapus event KOSONG yang sudah berakhir (tanpa sesi / transaksi / voucher). Folder _EVENT di disk tidak disentuh.
app.delete("/api/events/:id", requirePerm("settings.manage"), (req, res) => {
  const r = events.remove(req.params.id);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  logActivity(req.user, "event.delete", r.event.name, { id: r.event.id }, req);
  res.json({ ok: true });
});
app.post("/api/events/start", requirePerm("settings.manage"), (req, res) => {
  try {
    const r = events.start(req.body?.name, { stopVouchers: req.body?.stopVouchers === true });
    // Judul layar Start mengikuti nama event
    settingsStore.update({ event: { name: r.event.name } });
    logActivity(req.user, "event.start", r.event.name, { sebelumnya: r.previous?.name || null, voucherDihentikan: r.stoppedVouchers }, req);
    res.json({ ok: true, current: { ...r.event, ...events.stats(r.event.id) }, stoppedVouchers: r.stoppedVouchers });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post("/api/events/end", requirePerm("settings.manage"), (req, res) => {
  const ended = events.end();
  if (!ended) return res.status(409).json({ error: "Tidak ada event yang sedang berjalan." });
  logActivity(req.user, "event.end", ended.name, events.stats(ended.id), req);
  res.json({ ok: true });
});

// ---------- CETAK ----------
// Pencetakannya sendiri dilakukan aplikasi desktop (Electron); backend hanya mencatat jumlah cetak supaya batas per sesi / per event berlaku.
function printQuota(sessionId) {
  const pr = settingsStore.load().printing;
  const total = require("./events").eventPrintTotal(); // sejak event berjalan dimulai (tanpa event: semua cetakan)
  const sess = sessionId ? db.prepare("SELECT COALESCE(SUM(copies),0) n FROM print_jobs WHERE session_id = ?").get(String(sessionId)).n : 0;
  let allowed = 99;
  if (pr.limit.enabled) allowed = Math.max(0, Math.min(pr.limit.perSession - sess, pr.limit.perEvent - total));
  return { allowed, session: sess, total, limit: pr.limit.enabled ? { perSession: pr.limit.perSession, perEvent: pr.limit.perEvent } : null };
}
app.get("/api/print/quota", (req, res) => res.json(printQuota(req.query.sessionId)));
app.post("/api/print/record", (req, res) => {
  const copies = Math.max(1, Math.min(9, Math.round(Number(req.body?.copies) || 1)));
  const q = printQuota(req.body?.sessionId);
  if (copies > q.allowed) return res.status(429).json({ error: "Batas cetak tercapai.", ...q });
  db.prepare("INSERT INTO print_jobs (session_id, printer, copies) VALUES (?, ?, ?)").run(String(req.body?.sessionId || "").slice(0, 80), String(req.body?.printer || "").slice(0, 200), copies);
  cloud.recordFreePrints(String(req.body?.sessionId || "").slice(0, 80)); // lembar gratis ikut dicatat ke transaksi (laporan kasir)
  res.json(printQuota(req.body?.sessionId));
});
// Kiosk melapor: lembar yang SUDAH DIBAYAR tidak tercetak (batas cetak tercapai / printer gagal & tamu pergi). Hanya catatan untuk staf di Aktivitas; tidak mengubah uang atau hitungan cetak.
app.post("/api/print/unprinted", (req, res) => {
  const copies = Math.max(1, Math.min(9, Math.round(Number(req.body?.copies) || 1)));
  const reason = ["quota", "printer", "left"].includes(req.body?.reason) ? req.body.reason : "printer";
  const why = { quota: "batas cetak tercapai", printer: "printer gagal", left: "layar ditutup sebelum dicetak ulang" }[reason];
  logActivity("booth (cetak)", "print.unprinted", String(req.body?.sessionId || "").slice(0, 80) || null, { lembar: copies, sebab: why }, req);
  res.json({ ok: true });
});
app.post("/api/print/reset", requirePerm("settings.manage"), (req, res) => {
  db.prepare("DELETE FROM print_jobs").run();
  logActivity(req.user, "print.reset", "hitungan cetak event", null, req);
  res.json(printQuota(null));
});

// PIN keluar dari layar penuh. Dibatasi 5 salah per menit (dengan jeda) supaya tidak bisa ditebak dari layar.
let pinFails = [];
// Diagnostik Live/GIF dari layar kiosk -> log aplikasi (agar "Live/GIF tidak muncul" bisa dilacak dari log, bukan dari Console browser)
app.post("/api/kiosk/diag", (req, res) => {
  const b = req.body || {};
  const tag = String(b.tag || "diag").replace(/[^\w.-]/g, "").slice(0, 30) || "diag";
  let data = ""; try { data = JSON.stringify(b.data ?? "").slice(0, 600); } catch { /* abaikan */ }
  console.log(`[kiosk:${tag}] ${data}`);
  res.json({ ok: true });
});
app.post("/api/kiosk/verify-pin", (req, res) => {
  pinFails = pinFails.filter((t) => Date.now() - t < 60000);
  if (pinFails.length >= 5) return res.status(429).json({ ok: false, error: "Terlalu banyak percobaan. Tunggu 1 menit." });
  if (settingsStore.verifyPin(req.body?.pin)) {
    if (settingsStore.hasPin()) logActivity("booth (layar penuh)", "kiosk.unlock", null, null, req);
    return res.json({ ok: true });
  }
  pinFails.push(Date.now());
  logActivity("booth (layar penuh)", "kiosk.pin_failed", null, { percobaan: pinFails.length }, req);
  res.status(401).json({ ok: false, error: "PIN salah." });
});

// ---- PIN khusus menu Pembayaran Admin ----
// Aman dua kali: login akun + PIN Pembayaran. Belum ada PIN = menu tidak dikunci. Dibuka 10 menit (token di memori server, per akun),
// dan DIPERIKSA DI SERVER: tanpa token yang sah, mengubah mode bayar / pengaturan gateway / API key kasir ditolak (423) walaupun lewat API langsung.
const PAY_UNLOCK_MS = 10 * 60 * 1000;
const payUnlocks = new Map(); // token -> { uid, exp }
const payPinFails = new Map(); // uid -> [waktu salah]
function payUnlockToken(req) { return String(req.headers["x-payment-unlock"] || ""); }
function payUnlockEntry(req) {
  const t = payUnlockToken(req); const e = t && payUnlocks.get(t);
  if (!e) return null;
  if (e.exp < Date.now()) { payUnlocks.delete(t); return null; }
  return e.uid === req.user?.id ? e : null;
}
const payUnlocked = (req) => !settingsStore.hasPayPin() || !!payUnlockEntry(req);
function requirePayUnlock(req, res, next) {
  if (payUnlocked(req)) return next();
  res.status(423).json({ error: "Menu Pembayaran terkunci. Masukkan PIN Pembayaran dulu.", locked: true });
}
function payPinTries(req) {
  const list = (payPinFails.get(req.user.id) || []).filter((t) => Date.now() - t < 5 * 60 * 1000);
  payPinFails.set(req.user.id, list);
  return list;
}
function payPinGate(req, res, pin, what) { // true = boleh lanjut; kalau tidak, respons sudah dikirim
  const list = payPinTries(req);
  if (list.length >= 5) { res.status(429).json({ error: "Terlalu banyak PIN salah. Tunggu 5 menit." }); return false; }
  if (settingsStore.verifyPayPin(pin)) return true;
  list.push(Date.now());
  logActivity(req.user, "payment_pin.failed", what, { percobaan: list.length }, req);
  res.status(403).json({ error: "PIN Pembayaran salah." });
  return false;
}
const PAY_PIN_PERMS = ["payment.mode", "payment.gateway"];
app.get("/api/payment-pin/status", requirePerm(...PAY_PIN_PERMS), (req, res) => {
  const e = payUnlockEntry(req);
  res.json({ set: settingsStore.hasPayPin(), unlocked: payUnlocked(req), expiresInSec: e ? Math.max(0, Math.round((e.exp - Date.now()) / 1000)) : 0 });
});
app.post("/api/payment-pin/verify", requirePerm(...PAY_PIN_PERMS), (req, res) => {
  if (!settingsStore.hasPayPin()) return res.json({ ok: true, token: "", expiresInSec: 0 });
  if (!payPinGate(req, res, req.body?.pin, "buka menu Pembayaran")) return;
  for (const [t, e] of payUnlocks) if (e.exp < Date.now()) payUnlocks.delete(t);
  const token = crypto.randomBytes(24).toString("hex");
  payUnlocks.set(token, { uid: req.user.id, exp: Date.now() + PAY_UNLOCK_MS });
  payPinFails.delete(req.user.id);
  logActivity(req.user, "payment_pin.unlock", "menu Pembayaran dibuka", null, req);
  res.json({ ok: true, token, expiresInSec: PAY_UNLOCK_MS / 1000 });
});
app.post("/api/payment-pin/lock", requirePerm(...PAY_PIN_PERMS), (req, res) => { payUnlocks.delete(payUnlockToken(req)); res.json({ ok: true }); });
// Buat / ganti PIN. Sudah ada PIN -> wajib PIN lama. Hanya yang berhak mengatur gateway.
app.post("/api/payment-pin/set", requirePerm("payment.gateway"), (req, res) => {
  const pin = String(req.body?.pin ?? "");
  if (pin.length < 4 || pin.length > 32) return res.status(400).json({ error: "PIN Pembayaran harus 4-32 karakter." });
  const had = settingsStore.hasPayPin();
  if (had && !payPinGate(req, res, req.body?.current, "ganti PIN Pembayaran")) return;
  settingsStore.update({ general: { security: { payPin: pin } } });
  payUnlocks.clear(); // PIN berubah: semua kunci lama tidak berlaku
  logActivity(req.user, had ? "payment_pin.change" : "payment_pin.create", "PIN menu Pembayaran", null, req);
  res.json({ ok: true, set: true });
});
app.post("/api/payment-pin/clear", requirePerm("payment.gateway"), (req, res) => {
  if (!settingsStore.hasPayPin()) return res.json({ ok: true, set: false });
  if (!payPinGate(req, res, req.body?.current, "hapus PIN Pembayaran")) return;
  settingsStore.update({ general: { security: { clearPayPin: true } } });
  payUnlocks.clear();
  logActivity(req.user, "payment_pin.clear", "PIN menu Pembayaran dihapus", null, req);
  res.json({ ok: true, set: false });
});

app.get("/api/settings", requirePerm("settings.manage", "payment.gateway"), (req, res) => {
  const full = settingsStore.forAdmin();
  for (const f of full.editor?.filters ?? []) if (f.lut?.url) f.lut.url = toFullUrl(f.lut.url);
  if (!req.user.permissions.includes("payment.gateway")) delete full.payment;
  else if (full.payment?.pos && !payUnlocked(req)) full.payment.pos.apiKey = ""; // menu Pembayaran terkunci: API key kasir tidak ikut dikirim
  if (!req.user.permissions.includes("settings.manage")) { for (const k of ["event", "editor", "general", "camera", "printing", "display", "session", "gif", "result", "boomerang", "video", "animated"]) delete full[k]; }
  res.json(full);
});

app.put("/api/settings", requirePerm("settings.manage", "payment.gateway"), (req, res) => {
  const body = req.body ?? {};
  const can = (p) => req.user.permissions.includes(p);
  const touchesGeneral = body.event || body.editor || body.general || body.camera || body.printing || body.display || body.session || body.gif || body.result || body.boomerang || body.video || body.animated;
  if (touchesGeneral && !can("settings.manage")) return res.status(403).json({ error: "Akun kamu tidak boleh mengubah pengaturan umum." });
  if (body.payment && !can("payment.gateway")) return res.status(403).json({ error: "Akun kamu tidak boleh mengubah pengaturan payment gateway." });
  if (body.payment && !payUnlocked(req)) return res.status(423).json({ error: "Menu Pembayaran terkunci. Masukkan PIN Pembayaran dulu.", locked: true });
  if (body.general?.security && typeof body.general.security === "object") { delete body.general.security.payPin; delete body.general.security.clearPayPin; } // PIN Pembayaran hanya lewat /api/payment-pin/*
  const before = JSON.parse(JSON.stringify(settingsStore.load()));
  const newDataDir = typeof body.general?.dataDir === "string" ? body.general.dataDir.trim() : null;
  if (newDataDir) {
    if (!path.isAbsolute(newDataDir)) return res.status(400).json({ error: "Data Directory harus alamat folder lengkap, misalnya D:\\POPSNAP-Foto." });
    const bad = checkWritableDir(newDataDir);
    if (bad) return res.status(400).json({ error: `Data Directory: ${bad}` });
  }
  try {
    settingsStore.update(body);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const changes = diffSettings(before, settingsStore.load()).filter((c) => !c.path.endsWith("serverKeySet") && !c.path.endsWith("tokenSet"));
  if (changes.length) {
    const section = changes.some((c) => c.path.startsWith("payment")) ? "payment gateway" : "pengaturan umum";
    logActivity(req.user, "settings.update", section, { changes }, req);
  }
  const full = settingsStore.forAdmin();
  if (!can("payment.gateway")) delete full.payment;
  res.json(full);
});

// Admin DAN kasir boleh ganti mode pembayaran (misal: internet mati -> voucher saja).
// ---------- Preset pengaturan (mis. "1 slot", "4 slot" untuk event) ----------
// Isi preset = hasil ekspor pengaturan di Admin (tanpa pembayaran, PIN, perangkat kamera, nama printer). Disimpan di database (app_settings 'presets').
// Menerapkan preset dilakukan di layar Admin (dimuat lalu ditekan Save), jadi server hanya menyimpan / membaca daftar.
const PRESET_KEY = "presets", PRESET_MAX = 20, PRESET_BYTES = 300 * 1024;
const loadPresets = () => { try { const v = JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key = ?").get(PRESET_KEY)?.value || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
const savePresets = (o) => db.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(PRESET_KEY, JSON.stringify(o));
const presetName = (n) => String(n || "").trim().replace(/\s+/g, " ").slice(0, 40);
app.get("/api/presets", requirePerm("settings.manage"), (req, res) => {
  const all = loadPresets();
  res.json({ presets: Object.entries(all).map(([name, p]) => ({ name, savedAt: p.savedAt || null })).sort((a, b) => a.name.localeCompare(b.name)) });
});
app.get("/api/presets/:name", requirePerm("settings.manage"), (req, res) => {
  const p = loadPresets()[presetName(req.params.name)];
  if (!p) return res.status(404).json({ error: "Preset tidak ditemukan." });
  res.json({ name: presetName(req.params.name), data: p.data });
});
app.put("/api/presets/:name", requirePerm("settings.manage"), (req, res) => {
  const name = presetName(req.params.name);
  const data = req.body?.data;
  if (!name) return res.status(400).json({ error: "Nama preset kosong." });
  if (!data || data.format !== "popsnap-settings" || typeof data.settings !== "object") return res.status(400).json({ error: "Isi preset bukan ekspor pengaturan POPSNAP." });
  if (JSON.stringify(data).length > PRESET_BYTES) return res.status(413).json({ error: "Preset terlalu besar." });
  const all = loadPresets();
  const isNew = !all[name];
  if (isNew && Object.keys(all).length >= PRESET_MAX) return res.status(400).json({ error: `Maksimal ${PRESET_MAX} preset. Hapus yang tidak dipakai.` });
  all[name] = { savedAt: new Date().toISOString(), data };
  savePresets(all);
  logActivity(req.user, isNew ? "preset.create" : "preset.update", name, null, req);
  res.json({ ok: true, name });
});
app.delete("/api/presets/:name", requirePerm("settings.manage"), (req, res) => {
  const name = presetName(req.params.name);
  const all = loadPresets();
  if (!all[name]) return res.status(404).json({ error: "Preset tidak ditemukan." });
  delete all[name];
  savePresets(all);
  logActivity(req.user, "preset.delete", name, null, req);
  res.json({ ok: true });
});

app.put("/api/settings/payment-mode", requirePerm("payment.mode"), requirePayUnlock, async (req, res) => {
  const prevMode = settingsStore.load().payment.mode;
  if (!settingsStore.setPaymentMode(req.body?.mode)) {
    return res.status(400).json({ error: "Mode pembayaran tidak valid." });
  }
  if (prevMode !== req.body.mode) logActivity(req.user, "payment.mode", req.body.mode, { from: prevMode, to: req.body.mode }, req);
  res.json(await paymentState());
});

app.post("/api/settings/pos-api-key/regenerate", requirePerm("payment.gateway"), requirePayUnlock, (req, res) => {
  const apiKey = settingsStore.regenerateApiKey();
  logActivity(req.user, "pos.key_regenerate", "API key aplikasi kasir", null, req);
  res.json({ apiKey });
});

// ---------- LOG AKTIVITAS ----------
// Hanya baca. Filter: cat (kategori), user, q (cari teks), from/to (ISO), before (id terakhir untuk halaman berikutnya).
app.get("/api/admin/activity", requirePerm("activity.view"), (req, res) => {
  const q = req.query;
  const where = [];
  const args = [];
  if (q.cat) { where.push("action LIKE ?"); args.push(`${String(q.cat).replace(/[^a-z_]/gi, "")}.%`); }
  if (q.user) { where.push("username = ?"); args.push(String(q.user)); }
  if (q.from) { where.push("at >= ?"); args.push(String(q.from)); }
  if (q.to) { where.push("at <= ?"); args.push(String(q.to)); }
  if (q.before) { where.push("id < ?"); args.push(Number(q.before) || 0); }
  if (q.q) {
    where.push("(username LIKE ? OR target LIKE ? OR detail LIKE ? OR action LIKE ?)");
    const like = `%${String(q.q).slice(0, 60)}%`;
    args.push(like, like, like, like);
  }
  const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
  const rows = db.prepare(`SELECT * FROM activity_log ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`).all(...args, limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).map((r) => ({
    id: r.id, at: r.at, userId: r.user_id, username: r.username, action: r.action, target: r.target, ip: r.ip,
    detail: (() => { try { return r.detail ? JSON.parse(r.detail) : null; } catch { return null; } })(),
  }));
  res.json({ rows: page, nextBefore: hasMore ? page[page.length - 1].id : null });
});

app.get("/api/admin/activity/meta", requirePerm("activity.view"), (req, res) => {
  res.json({ users: db.prepare("SELECT DISTINCT username FROM activity_log WHERE username IS NOT NULL ORDER BY username").all().map((r) => r.username) });
});

// Ringkasan buat halaman depan /admin
app.get("/api/admin/overview", requirePerm(), async (req, res) => {
  const pay = await paymentState();
  const one = (sql) => db.prepare(sql).get();
  const today = {
    sessions: one("SELECT COUNT(*) c FROM sessions WHERE date(created_at,'localtime') = date('now','localtime')").c,
    vouchersCreated: one("SELECT COUNT(*) c FROM vouchers WHERE voided = 0 AND date(created_at,'localtime') = date('now','localtime')").c,
    vouchersUsed: one("SELECT COUNT(*) c FROM vouchers WHERE use_count > 0 AND date(used_at,'localtime') = date('now','localtime')").c,
    printRevenue: one("SELECT COALESCE(SUM(MIN(print_amount, amount)),0) t, COALESCE(SUM(print_copies),0) c FROM tx_log WHERE status = 'paid' AND is_test = 0 AND kasir_deleted_at IS NULL AND date(COALESCE(paid_at, created_at),'localtime') = date('now','localtime')"),
    qrisRevenue: one("SELECT COALESCE(SUM(p.gross_amount),0) t FROM payments p LEFT JOIN tx_log x ON x.order_no = p.order_id WHERE p.status = 'paid' AND COALESCE(x.is_test, 0) = 0 AND date(p.created_at,'localtime') = date('now','localtime')").t,
  };
  const out = { payment: pay, event: settingsStore.load().event, today: req.user.permissions.includes("report.view") ? today : null, user: { username: req.user.username, role: req.user.role } };
  if (req.user.permissions.includes("tools.maintenance")) {
    out.system = { publicHost: config.publicHost, port: config.port, retentionDays: uploadsDays(), outputDir: outputDir(), defaultOutputDir: config.outputDir };
  }
  res.json(out);
});

// ---------- VOUCHER ----------

const makeVoucherCode = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 8); // tanpa 0/O/1/I biar gak salah baca

// expiryDays: undefined = ikut pengaturan umum (jam) | 0/null = selamanya | angka = berapa hari
// maxUses:    undefined = 1x pakai | 0 = tak terbatas | angka = boleh dipakai berapa kali
function parseVoucherOptions(body) {
  const out = {};
  if (body?.expiryDays !== undefined) {
    const d = body.expiryDays === null ? 0 : Math.round(Number(body.expiryDays));
    out.expiryDays = Number.isFinite(d) ? Math.min(3650, Math.max(0, d)) : undefined;
  }
  if (body?.maxUses !== undefined) {
    const m = body.maxUses === null ? 0 : Math.round(Number(body.maxUses));
    out.maxUses = Number.isFinite(m) ? Math.min(999, Math.max(0, m)) : undefined;
  }
  return out;
}

function createVouchers({ count = 1, createdBy, source, note, reference, expiryDays, maxUses }) {
  let expiresAt;
  if (expiryDays === undefined) {
    const hours = settingsStore.load().payment.voucherExpiryHours;
    expiresAt = hours > 0 ? new Date(Date.now() + hours * 3600 * 1000).toISOString() : null;
  } else {
    expiresAt = expiryDays > 0 ? new Date(Date.now() + expiryDays * 86400 * 1000).toISOString() : null;
  }
  const uses = maxUses === undefined ? 1 : maxUses;
  const insert = db.prepare("INSERT INTO vouchers (code, created_by, source, note, reference, expires_at, max_uses) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const codes = [];
  for (let i = 0; i < count; i++) {
    const code = makeVoucherCode();
    insert.run(code, createdBy ?? null, source, note ?? null, reference ?? null, expiresAt, uses);
    codes.push(code);
  }
  return { codes, expiresAt };
}

function voucherStatus(row) {
  if (row.voided) return "voided";
  if (row.used || (row.max_uses > 0 && row.use_count >= row.max_uses)) return "used"; // used = kuota habis
  if (row.expires_at && row.expires_at < new Date().toISOString()) return "expired";
  return "active";
}

function formatVoucher(row) {
  return {
    code: row.code, status: voucherStatus(row), createdAt: row.created_at, createdBy: row.created_by,
    source: row.source, note: row.note, reference: row.reference, expiresAt: row.expires_at, usedAt: row.used_at,
    maxUses: row.max_uses, useCount: row.use_count,
  };
}

// Kasir generate kode voucher baru (dikasih fisik/verbal ke konsumen)
app.post("/api/voucher/generate", requirePerm("voucher.manage"), (req, res) => {
  const count = Math.min(20, Math.max(1, Math.round(Number(req.body?.count)) || 1));
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 100) : null;
  const opts = parseVoucherOptions(req.body);
  const { codes, expiresAt } = createVouchers({ count, createdBy: req.user.username, source: "cashier", note: note || null, ...opts });
  logActivity(req.user, "voucher.create", codes.join(", "), { jumlah: count, catatan: note || undefined, hari: opts.expiryDays, maksPakai: opts.maxUses }, req);
  res.json({ code: codes[0], codes, expiresAt, maxUses: opts.maxUses ?? 1 });
});

// Daftar voucher. Tanpa parameter = 100 terbaru (bentuk lama: array). Dengan meta=1: { items, total } + filter status / q (kode, catatan, referensi) / limit (maks 1000).
app.get("/api/voucher/list", requirePerm("voucher.manage"), (req, res) => {
  const ORDER = "ORDER BY created_at DESC, rowid DESC";
  if (req.query.meta !== "1") return res.json(db.prepare(`SELECT * FROM vouchers ${ORDER} LIMIT 100`).all().map(formatVoucher));
  const status = ["active", "used", "expired", "voided"].includes(String(req.query.status)) ? String(req.query.status) : "";
  const q = String(req.query.q ?? "").trim().toLowerCase().slice(0, 40);
  const limit = Math.min(1000, Math.max(1, Math.round(Number(req.query.limit)) || 100));
  // Tanpa filter: cukup hitung + ambil `limit` baris (ringan walau vouchernya puluhan ribu; polling 10 dtk tidak membebani).
  if (!status && !q) {
    const total = db.prepare("SELECT COUNT(*) n FROM vouchers").get().n;
    return res.json({ items: db.prepare(`SELECT * FROM vouchers ${ORDER} LIMIT ?`).all(limit).map(formatVoucher), total });
  }
  // Dengan filter: saring baris mentah dulu, baru format hanya yang ditampilkan.
  let rows = db.prepare(`SELECT * FROM vouchers ${ORDER}`).all();
  if (status) rows = rows.filter((v) => voucherStatus(v) === status);
  if (q) rows = rows.filter((v) => [v.code, v.note, v.reference].some((x) => String(x ?? "").toLowerCase().includes(q)));
  res.json({ items: rows.slice(0, limit).map(formatVoucher), total: rows.length });
});

// Batalkan banyak voucher sekaligus (hanya yang belum dipakai habis / belum dibatalkan; lainnya dilewati).
app.post("/api/voucher/void-many", requirePerm("voucher.manage"), (req, res) => {
  const codes = Array.isArray(req.body?.codes) ? [...new Set(req.body.codes.map((c) => String(c).toUpperCase().trim()).filter((c) => /^[A-Z0-9]{4,24}$/.test(c)))] : [];
  if (!codes.length) return res.status(400).json({ error: "Pilih minimal satu voucher." });
  if (codes.length > 1000) return res.status(400).json({ error: "Maksimal 1000 voucher sekali batalkan." });
  const upd = db.prepare("UPDATE vouchers SET voided = 1 WHERE code = ? AND used = 0 AND voided = 0");
  let voided = 0;
  db.exec("BEGIN");
  try { for (const c of codes) voided += upd.run(c).changes; db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); return res.status(500).json({ error: "Gagal membatalkan: " + e.message }); }
  logActivity(req.user, "voucher.void", `${voided} voucher`, { dipilih: codes.length, dilewati: codes.length - voided, contoh: codes.slice(0, 5).join(", ") }, req);
  res.json({ ok: true, voided, skipped: codes.length - voided });
});

// Ubah catatan / masa berlaku / batas pakai voucher yang masih berlaku (belum dipakai habis, belum dibatalkan).
app.put("/api/voucher/:code", requirePerm("voucher.manage"), (req, res) => {
  const code = req.params.code.toUpperCase();
  const row = db.prepare("SELECT * FROM vouchers WHERE code = ?").get(code);
  if (!row) return res.status(404).json({ error: "Voucher tidak ditemukan." });
  if (row.voided || row.used) return res.status(409).json({ error: "Voucher yang sudah dipakai habis / dibatalkan tidak bisa diubah." });
  const b = req.body ?? {};
  let note = row.note, expires = row.expires_at, maxUses = row.max_uses;
  if (b.note !== undefined) note = String(b.note ?? "").trim().slice(0, 100) || null;
  if (b.expiresAt !== undefined) {
    if (b.expiresAt === null || b.expiresAt === "") expires = null;
    else { const d = new Date(String(b.expiresAt)); if (isNaN(d)) return res.status(400).json({ error: "Tanggal kedaluwarsa tidak valid." }); expires = d.toISOString(); }
  }
  if (b.maxUses !== undefined) {
    const n = Math.round(Number(b.maxUses));
    if (!Number.isFinite(n) || n < 0 || n > 999) return res.status(400).json({ error: "Batas pakai harus 0 (tak terbatas) sampai 999." });
    if (n > 0 && n <= row.use_count) return res.status(400).json({ error: `Voucher ini sudah dipakai ${row.use_count}x; batas harus lebih besar dari itu (atau 0 = tak terbatas).` });
    maxUses = n;
  }
  db.prepare("UPDATE vouchers SET note = ?, expires_at = ?, max_uses = ? WHERE code = ?").run(note, expires, maxUses, code);
  logActivity(req.user, "voucher.edit", code, { catatan: note ?? undefined, kedaluwarsa: expires ?? "selamanya", maksPakai: maxUses }, req);
  res.json({ ok: true, voucher: formatVoucher(db.prepare("SELECT * FROM vouchers WHERE code = ?").get(code)) });
});

app.post("/api/voucher/:code/void", requirePerm("voucher.manage"), (req, res) => {
  const r = db.prepare("UPDATE vouchers SET voided = 1 WHERE code = ? AND used = 0 AND voided = 0").run(req.params.code.toUpperCase());
  if (r.changes === 0) return res.status(409).json({ error: "Voucher tidak ditemukan atau sudah dipakai/dibatalkan." });
  logActivity(req.user, "voucher.void", req.params.code.toUpperCase(), null, req);
  res.json({ ok: true });
});

/** Harga yang berlaku untuk template (mode foto) atau mode GIF/Boomerang/Video — selalu dari server. */
function priceFor(templateId, mode) {
  if (["gif", "boomerang", "video"].includes(mode)) return settingsStore.load().general.modes[mode]?.price || 0;
  const t = templateId ? db.prepare("SELECT price FROM templates WHERE id = ?").get(templateId) : null;
  return t?.price || 0;
}

/**
 * "Bayar dulu" (urutan langkah: bayar sebelum pilih template): hanya boleh kalau SEMUA template yang tampil di booth harganya sama
 * (yang tampil = favorit, atau satu template saja bila Tampilan > Template diset "satu template"). Harga bersama itu = harga per sesi.
 */
/** Kode voucher/diskon dari tamu: huruf besar, spasi ganda dirapikan, maksimal 40 karakter (boleh berspasi & simbol). */
const normCode = (v) => String(v ?? "").trim().replace(/\s+/g, " ").toUpperCase().slice(0, 40);

function flatPriceInfo() {
  const sc = settingsStore.load().display?.startScreen || {};
  let rows = db.prepare("SELECT price FROM templates WHERE favorite = 1").all();
  if (sc.templateChoice === "single") {
    const one = db.prepare("SELECT price FROM templates WHERE id = ?").get(sc.singleTemplateId);
    if (one) rows = [one];
  }
  const prices = [...new Set(rows.map((r) => r.price || 0))];
  if (!rows.length) return { ok: false, price: null, reason: "Belum ada template yang tampil di booth." };
  if (prices.length > 1) return { ok: false, price: null, reason: `Harga template yang tampil berbeda-beda (${prices.sort((a, b) => a - b).map((p) => "Rp " + p.toLocaleString("id-ID")).join(", ")}).` };
  if (!(prices[0] > 0)) return { ok: false, price: null, reason: "Template yang tampil gratis / belum diberi harga." };
  return { ok: true, price: prices[0], reason: null };
}

// ---------- DISKON KASIR (promo otomatis + kode diskon dari menu Promo kasir) ----------
// Hanya jalan kalau internet & kasir terjangkau (QRIS aktif) dan admin menyalakannya. Harga SELALU dihitung kasir, bukan browser.
// Kasir mati/lambat: tanpa kode -> harga normal; dengan kode -> ditolak dengan pesan jelas (jangan diam-diam menagih penuh).
let discountFails = [];
async function discountFor(gross, code) {
  if (!cloud.discountEnabled()) return { enabled: false };
  try {
    const q = await cloud.quoteDiscount(gross, code);
    if (!q || typeof q.final !== "number") return { enabled: true, unreachable: true };
    return { enabled: true, ...q };
  } catch (err) {
    console.warn("[diskon] kasir tidak terjangkau:", err.message);
    return { enabled: true, unreachable: true };
  }
}
const discountView = (q) => ({ enabled: q.enabled !== false, unreachable: !!q.unreachable, ok: q.ok !== false && !q.unreachable, error: q.error || null,
  gross: q.gross ?? null, discount: q.discount || 0, final: q.final ?? null, capped: !!q.capped,
  auto: q.auto ? { name: q.auto.name, discount: q.auto.discount } : null, code: q.code ? { code: q.code.code, name: q.code.name, discount: q.code.discount } : null });
app.post("/api/discount/quote", async (req, res) => {
  discountFails = discountFails.filter((t) => Date.now() - t < 60000);
  const code = normCode(req.body?.code);
  if (code && discountFails.length >= 10) return res.status(429).json({ enabled: true, ok: false, error: "Terlalu banyak percobaan. Tunggu sebentar atau minta bantuan kasir." });
  const pay = await paymentState();
  if (!pay.methods.includes("qris")) return res.json({ enabled: false });
  const mode = ["gif", "boomerang", "video"].includes(req.body?.mode) ? req.body.mode : null;
  const flat = req.body?.flat === true && !mode;
  const gross = mode ? settingsStore.load().general.modes[mode]?.price || 0 : flat ? flatPriceInfo().price || 0 : priceFor(typeof req.body?.templateId === "string" ? req.body.templateId : null, "photo");
  if (!(gross > 0)) return res.json({ enabled: false });
  const q = await discountFor(gross, code);
  if (code && q.enabled && (q.ok === false || q.unreachable)) discountFails.push(Date.now());
  res.json(discountView(q));
});

// Batas percobaan salah (anti tebak-tebak kode): maks 10 kegagalan per menit
let voucherFails = [];

// Konsumen input kode di layar payment -> divalidasi & ditandai "used" (atomik: 1 kode = 1x pakai)
app.post("/api/voucher/validate", async (req, res) => {
  const fail = (reason, status = 200) => {
    voucherFails.push(Date.now());
    return res.status(status).json({ valid: false, reason });
  };
  voucherFails = voucherFails.filter((t) => Date.now() - t < 60000);
  if (voucherFails.length >= 10) {
    if (!voucherFails.warned || Date.now() - voucherFails.warned > 60000) {
      voucherFails.warned = Date.now();
      logActivity("booth (pelanggan)", "voucher.rate_limited", null, { alasan: "10 kode salah dalam 1 menit, input diblokir sementara" }, req);
    }
    return res.status(429).json({ valid: false, reason: "Terlalu banyak percobaan. Tunggu sebentar atau minta bantuan kasir." });
  }

  const pay = await paymentState();
  if (!pay.methods.includes("voucher")) return fail("Pembayaran voucher sedang tidak aktif.");

  const code = normCode(req.body?.code);
  const row = code ? db.prepare("SELECT * FROM vouchers WHERE code = ?").get(code) : null;
  if (!row) return fail("Kode voucher tidak ditemukan.");
  const status = voucherStatus(row);
  if (status === "voided") return fail("Voucher ini sudah dibatalkan.");
  if (status === "used") return fail(row.max_uses > 1 ? "Kuota pemakaian voucher ini sudah habis." : "Voucher ini sudah dipakai.");
  if (status === "expired") return fail("Voucher sudah kedaluwarsa.");

  // Atomik: tambah use_count hanya kalau kuota masih ada; used=1 ditandai saat kuota habis
  const r = db.prepare(`UPDATE vouchers SET use_count = use_count + 1, used_at = ?,
      used = CASE WHEN max_uses > 0 AND use_count + 1 >= max_uses THEN 1 ELSE 0 END
    WHERE code = ? AND voided = 0 AND used = 0 AND (max_uses = 0 OR use_count < max_uses)`).run(new Date().toISOString(), code);
  if (r.changes === 0) return fail("Voucher ini sudah dipakai.");
  logActivity("booth (pelanggan)", "voucher.used", code, row.max_uses === 1 ? null : { pemakaianKe: row.use_count + 1, maks: row.max_uses || "tak terbatas" }, req);
  // Nomor transaksi untuk riwayat kasir. Pendapatan voucher biasanya sudah tercatat di transaksi kasir (pelanggan bayar di sana),
  // jadi nilainya 0 kecuali admin menyalakan "Hitung voucher sebagai pendapatan".
  let orderNo = null;
  try {
    const tplId = typeof req.body?.templateId === "string" ? req.body.templateId : null;
    const mode = ["photo", "gif", "boomerang", "video"].includes(req.body?.mode) ? req.body.mode : "photo";
    const flatP = req.body?.flat === true && mode === "photo" && !tplId ? flatPriceInfo().price || 0 : 0;
    const amount = settingsStore.load().payment.cloud.countVoucherRevenue ? flatP || priceFor(tplId, mode) : 0;
    orderNo = cloud.create({ method: "voucher", mode, templateId: tplId, amount, status: "paid", voucherCode: code, voucherRef: row.reference });
  } catch (err) { console.warn("[kasir-sync] Gagal mencatat transaksi voucher:", err.message); }
  res.json({ valid: true, orderNo });
});

// ---------- INTEGRASI APLIKASI KASIR (POS) ----------
// Aplikasi kasir kamu memanggil endpoint ini dengan header  X-API-Key: <key dari /admin/payment>
// Contoh: setelah pelanggan bayar di kasir -> POS minta voucher -> cetak di struk.

function requireApiKey(req, res, next) {
  const given = String(req.headers["x-api-key"] || "");
  const expected = settingsStore.load().payment.pos.apiKey;
  const h = (v) => crypto.createHash("sha256").update(v).digest();
  if (!given || !crypto.timingSafeEqual(h(given), h(expected))) {
    return res.status(401).json({ error: "API key tidak valid." });
  }
  next();
}

app.get("/api/integration/status", requireApiKey, async (req, res) => {
  const pay = await paymentState();
  res.json({ ok: true, paymentMode: pay.mode, methods: pay.methods, online: pay.online });
});

// Idempoten: kalau `reference` (misal nomor transaksi POS) sudah pernah dibuatkan voucher
// yang masih aktif, voucher yang sama dikembalikan — aman kalau POS retry saat koneksi putus.
app.post("/api/integration/vouchers", requireApiKey, (req, res) => {
  const reference = typeof req.body?.reference === "string" ? req.body.reference.trim().slice(0, 80) : "";
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 100) : null;
  const count = Math.min(20, Math.max(1, Math.round(Number(req.body?.count)) || 1));

  if (reference) {
    const existing = db.prepare("SELECT * FROM vouchers WHERE reference = ? AND source = 'api' AND voided = 0 ORDER BY rowid").all(reference);
    if (existing.length) return res.json({ codes: existing.map((r) => r.code), vouchers: existing.map(formatVoucher), reused: true });
  }
  const { codes, expiresAt } = createVouchers({ count, createdBy: "pos-api", source: "api", note, reference: reference || null, ...parseVoucherOptions(req.body) });
  logActivity("aplikasi kasir (API)", "voucher.create", codes.join(", "), { jumlah: count, referensi: reference || undefined, catatan: note || undefined }, req);
  res.json({ codes, expiresAt, reused: false });
});

app.get("/api/integration/vouchers/:code", requireApiKey, (req, res) => {
  const row = db.prepare("SELECT * FROM vouchers WHERE code = ?").get(req.params.code.toUpperCase());
  if (!row) return res.status(404).json({ error: "Voucher tidak ditemukan." });
  res.json(formatVoucher(row));
});

app.post("/api/integration/vouchers/:code/void", requireApiKey, (req, res) => {
  const r = db.prepare("UPDATE vouchers SET voided = 1 WHERE code = ? AND used = 0 AND voided = 0").run(req.params.code.toUpperCase());
  if (r.changes === 0) return res.status(409).json({ error: "Voucher tidak ditemukan atau sudah dipakai/dibatalkan." });
  logActivity("aplikasi kasir (API)", "voucher.void", req.params.code.toUpperCase(), null, req);
  res.json({ ok: true });
});

// ---------- SESSION (hasil akhir) ----------

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATA_IMG = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/;
// Kunci unggah per sesi: hanya pemilik sesi yang boleh menambahkan GIF/video/klip ke sesinya.
// Disimpan di DATABASE (bukan memori) supaya restart aplikasi di tengah sesi tidak membuat unggahan GIF / Live / klip yang menyusul ditolak.
db.exec("CREATE TABLE IF NOT EXISTS session_upload_keys (session_id TEXT PRIMARY KEY, key TEXT NOT NULL, until INTEGER NOT NULL)");
const sessionKeys = {
  get(id) { const r = db.prepare("SELECT key, until FROM session_upload_keys WHERE session_id = ?").get(String(id)); return r ? { key: r.key, until: Number(r.until) } : undefined; },
  set(id, v) { db.prepare("INSERT OR REPLACE INTO session_upload_keys (session_id, key, until) VALUES (?, ?, ?)").run(String(id), String(v.key), Number(v.until)); },
};
const pruneSessionKeys = () => { try { db.prepare("DELETE FROM session_upload_keys WHERE until < ?").run(Date.now() - 24 * 3600 * 1000); } catch { /* abaikan */ } };
pruneSessionKeys(); setInterval(pruneSessionKeys, 3600 * 1000).unref();
// Penolakan unggahan dicatat (dengan id sesi + alasan) supaya kasus "GIF / klip tidak ada" bisa dilacak dari log
const rejectUpload = (res, what, id, k, key) => {
  const why = !k ? "kunci sesi tidak ditemukan" : k.key !== key ? "kunci tidak cocok" : "kunci kedaluwarsa";
  console.warn(`[upload] ${what} DITOLAK sesi ${String(id).slice(0, 40)}: ${why}`);
  return res.status(403).json({ error: "Kunci sesi tidak valid / kedaluwarsa." });
};
const publicFileUrl = (p) => (p ? `http://${config.publicHost}:${config.port}${p}` : null);

/** Salin hasil ke folder ekspor real-time (flashdisk / folder cloud) kalau diaktifkan admin. Gagal = dicatat saja, tidak menggagalkan sesi. */
function exportCopy(kind, name, data) {
  const ex = settingsStore.load().general.export;
  if (!ex.enabled || !ex.dir || !ex[kind]) return;
  try {
    const folder = { prints: "Prints", originals: "Originals", gifs: "GIFs", videos: "Videos" }[kind];
    const target = path.join(ex.dir, folder, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  } catch (err) {
    console.error(`[export] Gagal menyalin ${kind} ke "${ex.dir}":`, err.message);
  }
}

/** Tanggal HARI INI menurut jam PC booth (YYYY-MM-DD). toISOString() memakai UTC, jadi sesi jam 00.00-07.00 WIB salah masuk folder kemarin. */
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Lama simpan file uploads: Pengaturan > Umum (uploadsDays). 0 = tak terbatas -> expires_at kosong, tidak pernah dihapus pembersihan otomatis.
function uploadsDays() {
  const d = Number(settingsStore.load().general?.uploadsDays);
  return Number.isFinite(d) ? Math.max(0, Math.round(d)) : config.fileRetentionDays;
}
function sessionExpiry() {
  const d = uploadsDays();
  return d > 0 ? new Date(Date.now() + d * 24 * 60 * 60 * 1000).toISOString() : null;
}

function archiveFolder(id) {
  // Sesi yang melewati tengah malam tetap memakai folder tanggal awalnya (id sesi unik), bukan terpecah ke tanggal baru
  const today = localDate();
  let folder = path.join(outputDir(), today, id);
  if (!fs.existsSync(folder)) {
    for (let k = 1; k <= 2; k++) {
      const d = new Date(Date.now() - k * 864e5), ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const old = path.join(outputDir(), ds, id);
      if (fs.existsSync(old)) { folder = old; break; }
    }
  }
  fs.mkdirSync(folder, { recursive: true });
  scheduleEventMirror(id, folder);
  return folder;
}
// Salinan per event (Pengaturan > Umum > Event > "Folder hasil per event"): setelah file sesi selesai ditulis (jeda 5 dtk, digabung),
// file sesi ditautkan ke <folder hasil>/_EVENT/<Nama event>/<tanggal>_<sesi>/. Tidak pernah mengganggu arsip utama.
const eventMirrorTimers = new Map();
function scheduleEventMirror(id, folder) {
  try {
    if (settingsStore.load().general?.eventFolder === false || testRun.isTestSession(id)) return;
    clearTimeout(eventMirrorTimers.get(id));
    eventMirrorTimers.set(id, setTimeout(() => {
      eventMirrorTimers.delete(id);
      try {
        const r = db.prepare("SELECT event_id FROM sessions WHERE id = ?").get(id);
        const ev = require("./events");
        const name = r?.event_id ? ev.nameOf(r.event_id) : (ev.current()?.name || "");
        if (name) require("./eventFolders").mirrorSession({ outRoot: outputDir(), eventName: name, srcDir: folder });
      } catch (e) { console.error("[event] salinan folder event gagal:", e.message); }
    }, 5000).unref?.() ?? 0);
  } catch { /* opsional */ }
}

// Setelah ganti template / kembalikan: perbarui salinan file yang sudah ada di folder event (tanpa menunggu sesi diproses lagi)
function refreshEventMirror(id, folder, names) {
  try {
    if (settingsStore.load().general?.eventFolder === false || testRun.isTestSession(id)) return;
    const r = db.prepare("SELECT event_id FROM sessions WHERE id = ?").get(id);
    const ev = require("./events");
    const name = r?.event_id ? ev.nameOf(r.event_id) : (ev.current()?.name || "");
    if (name) require("./eventFolders").refreshFiles({ outRoot: outputDir(), eventName: name, srcDir: folder, names });
  } catch (e) { console.error("[event] segarkan salinan folder event gagal:", e.message); }
}

// Booth offline? Layar akhir lalu tanpa QR (foto dikirim CS lewat WhatsApp setelah diupload). Pengaturan: Tampilan > Mode offline.
async function boothOffline() {
  const m = settingsStore.load().display.sharing.offline || "auto";
  if (m === "force") return true;
  if (m === "off") return false;
  return !(await checkOnline());
}
app.get("/api/online", async (req, res) => res.json({ offline: await boothOffline() }));

// Simpan foto mentah (data URL) ke arsip + halaman unduh. offset = jumlah foto yang sudah tersimpan sebelumnya (pengiriman bertahap).
function saveRawShots(id, stamp, shots, offset) {
  if (!Array.isArray(shots) || !shots.length) return 0;
  const rawFolder = path.join(archiveFolder(id), "raw");
  fs.mkdirSync(rawFolder, { recursive: true });
  let saved = 0;
  shots.slice(0, 40).forEach((shot, k) => {
    const i = offset + k;
    if (i >= 40) return;
    const m = DATA_IMG.exec(String(shot));
    if (!m) return;
    const buf = Buffer.from(m[2], "base64");
    fs.writeFileSync(path.join(rawFolder, `shot-${i + 1}.jpg`), buf);
    try { // salinan di uploads supaya masuk halaman unduh /s/<token> (ikut terhapus otomatis sesuai masa simpan)
      const rawName = `${nanoid(16)}.jpg`;
      fs.writeFileSync(path.join(config.dataDir, "uploads", rawName), buf);
      db.prepare("DELETE FROM session_files WHERE session_id = ? AND kind = 'raw' AND idx = ?").run(id, i + 1);
      db.prepare("INSERT INTO session_files (session_id, kind, idx, path) VALUES (?, 'raw', ?, ?)").run(id, i + 1, `/uploads/${rawName}`);
    } catch (e) { console.error("[output] Gagal simpan foto mentah untuk halaman unduh:", e.message); }
    exportCopy("originals", path.join(`${stamp}_${id}`, `shot-${i + 1}.jpg`), buf);
    saved++;
  });
  return saved;
}

// Salinan pengaman: SETIAP foto langsung ditulis begitu dijepret (sebelum render), supaya render gagal / sesi dibatalkan tidak membuat foto hilang.
// Lokasi: <folder hasil>/<tanggal>/<id sesi>/tangkapan/foto-N.jpg. Setelah semua foto mentah sesi tersimpan normal (raw/shot-N.jpg), folder ini dihapus.
app.post("/api/session/capture-backup", express.json({ limit: "60mb" }), (req, res) => {
  const id = String(req.body?.sessionId ?? ""), n = Math.round(Number(req.body?.n));
  if (!SAFE_ID.test(id) || !(n >= 1 && n <= 99)) return res.status(400).json({ error: "Data tidak valid." });
  const m = DATA_IMG.exec(String(req.body?.photo ?? ""));
  if (!m) return res.status(400).json({ error: "Foto harus berupa data URL gambar." });
  if (testRun.isTestSession(id)) return res.json({ ok: true, skipped: true });
  try {
    const dir = path.join(archiveFolder(id), "tangkapan");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `foto-${n}.${m[1] === "png" ? "png" : "jpg"}`), Buffer.from(m[2], "base64"));
    // sesi.json: catatan kecil untuk "Buat ulang hasil" (Alat > Sesi belum selesai): template yang dipilih tamu + jumlah foto sejauh ini
    try {
      const sf = path.join(archiveFolder(id), "sesi.json");
      let cur = {}; try { cur = JSON.parse(fs.readFileSync(sf, "utf8")); } catch { /* baru */ }
      const tid = String(req.body?.templateId ?? "").slice(0, 64);
      const si = Math.round(Number(req.body?.shotIdx)); // posisi foto di sesi (retake menimpa posisi yang sama)
      const idx = { ...(cur.idx || {}) }; if (si >= 0 && si < 40) idx[n] = si;
      fs.writeFileSync(sf, JSON.stringify({ ...cur, sessionId: id, templateId: SAFE_ID.test(tid) ? tid : cur.templateId, shots: Math.max(n, cur.shots || 0), idx, updatedAt: new Date().toISOString() }));
    } catch { /* catatan opsional */ }
    res.json({ ok: true });
  } catch (e) { console.error("[output] Gagal simpan salinan foto:", e.message); res.status(500).json({ error: "Gagal menyimpan salinan foto." }); }
});

// Sesi sudah punya hasil akhir di arsip (folder tangkapan sudah dibersihkan) -> salinan pengaman / klip yang terlambat diabaikan
function sessionAlreadyFinal(id) {
  try {
    for (let k = 0; k <= 2; k++) {
      const d = new Date(Date.now() - k * 864e5), ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      if (fs.existsSync(path.join(outputDir(), ds, id, "final.png"))) return true;
    }
  } catch { /* anggap belum */ }
  return false;
}
// Klip live per foto (frame JPEG kecil) disimpan ke disk saat dijepret, supaya Video Live / GIF bisa dibuat ulang kalau aplikasi mati sebelum layar hasil.
// Format badan: [4 byte panjang header][header JSON {fps, shutterT, ts:[...], sizes:[...]}][JPEG 1][JPEG 2]...  -> tangkapan/klip-<n>/f-0001.jpg + meta.json
// Folder tangkapan dihapus otomatis saat sesi selesai normal (sama dengan salinan foto), jadi tidak menumpuk.
app.post("/api/session/clip-backup", express.raw({ type: () => true, limit: "80mb" }), (req, res) => {
  const id = String(req.query.sessionId ?? ""), n = Math.round(Number(req.query.n));
  if (!SAFE_ID.test(id) || !(n >= 0 && n <= 39)) return res.status(400).json({ error: "Data tidak valid." });
  if (settingsStore.load().general?.clipBackup === false) return res.json({ ok: true, skipped: "dimatikan" });
  if (testRun.isTestSession(id)) return res.json({ ok: true, skipped: true });
  if (sessionAlreadyFinal(id)) return res.json({ ok: true, skipped: "sesi sudah selesai" }); // klip terlambat tidak boleh menghidupkan lagi folder tangkapan
  const b = req.body;
  try {
    if (!Buffer.isBuffer(b) || b.length < 8) return res.status(400).json({ error: "Badan kosong." });
    const hl = b.readUInt32BE(0);
    if (hl < 2 || hl > 65536 || 4 + hl > b.length) return res.status(400).json({ error: "Header tidak valid." });
    const h = JSON.parse(b.slice(4, 4 + hl).toString("utf8"));
    const sizes = Array.isArray(h.sizes) ? h.sizes.map(Number) : [], ts = Array.isArray(h.ts) ? h.ts.map(Number) : [];
    if (sizes.length < 2 || sizes.length > 200 || ts.length !== sizes.length || sizes.some((x) => !(x > 100 && x < 4e6)) || ts.some((x) => !Number.isFinite(x))) return res.status(400).json({ error: "Isi klip tidak valid." });
    if (4 + hl + sizes.reduce((a, c) => a + c, 0) !== b.length) return res.status(400).json({ error: "Ukuran tidak cocok." });
    const dir = path.join(archiveFolder(id), "tangkapan", `klip-${n}`);
    fs.rmSync(dir, { recursive: true, force: true }); // klip baru untuk posisi yang sama (retake) menggantikan yang lama
    fs.mkdirSync(dir, { recursive: true });
    let off = 4 + hl;
    sizes.forEach((sz, i) => { const f = b.slice(off, off + sz); off += sz; if (f[0] !== 0xff || f[1] !== 0xd8) throw new Error("frame bukan JPEG"); fs.writeFileSync(path.join(dir, `f-${String(i + 1).padStart(4, "0")}.jpg`), f); });
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ fps: Number(h.fps) || 10, shutterT: Number(h.shutterT) || 0, ts, frames: sizes.length }));
    res.json({ ok: true, frames: sizes.length });
  } catch (e) { console.error("[output] Gagal simpan klip:", e.message); res.status(400).json({ error: "Gagal menyimpan klip: " + e.message }); }
});

// ---------- Sesi belum selesai: foto sudah dijepret tapi hasil akhir (final.png) tidak pernah jadi ----------
// Daftar folder arsip ber-foto (tangkapan/ atau raw/) tanpa final.png; admin bisa membuat hasilnya lagi dari foto itu (dirender di browser, disimpan di sini).
const unfinishedDir = (date, id) => (/^\d{4}-\d{2}-\d{2}$/.test(String(date)) && SAFE_ID.test(String(id)) ? path.join(outputDir(), String(date), String(id)) : null);
const shotFiles = (dir) => {
  const out = [];
  for (const [sub, re] of [["tangkapan", /^foto-(\d{1,2})\.(jpg|png)$/], ["raw", /^shot-(\d{1,2})\.(jpg|jpeg|png)$/i]]) {
    let names = []; try { names = fs.readdirSync(path.join(dir, sub)); } catch { continue; }
    for (const f of names) { const m = re.exec(f); if (m) out.push({ n: Number(m[1]), file: `${sub}/${f}` }); }
    if (out.length) break; // tangkapan dipakai kalau ada; kalau tidak, raw
  }
  return out.sort((a, b) => a.n - b.n);
};
function scanSessions(daysIn, manualIn) {
  const days = Math.max(1, Math.min(60, Math.round(Number(daysIn) || 14)));
  const root = outputDir(), since = new Date(Date.now() - days * 864e5), out = [];
  // Mode manual: ?date=YYYY-MM-DD -> semua folder sesi tanggal itu (umur berapa pun), termasuk yang sudah punya final.png (ditandai hasFinal)
  const manualDate = /^\d{4}-\d{2}-\d{2}$/.test(String(manualIn ?? "")) ? String(manualIn) : null;
  let dates = []; try { dates = fs.readdirSync(root).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse(); } catch { /* belum ada folder */ }
  if (manualDate) dates = dates.filter((d) => d === manualDate);
  const cut = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}-${String(since.getDate()).padStart(2, "0")}`;
  for (const d of dates) {
    if (!manualDate && d < cut) break;
    let ids = []; try { ids = fs.readdirSync(path.join(root, d)); } catch { continue; }
    for (const id of ids) {
      if (!SAFE_ID.test(id) || /^TEST-/.test(id)) continue;
      const dir = path.join(root, d, id);
      const hasFinal = fs.existsSync(path.join(dir, "final.png"));
      const shots = shotFiles(dir);
      if (!shots.length) continue;
      // Mode otomatis juga memunculkan hasil yang KURANG LENGKAP (sudah ada final.png tapi GIF belum ada, padahal fitur GIF aktif) untuk 3 hari terakhir
      const gifOn = settingsStore.load().result?.gif !== false;
      const c3 = new Date(Date.now() - 3 * 864e5), cut3 = `${c3.getFullYear()}-${String(c3.getMonth() + 1).padStart(2, "0")}-${String(c3.getDate()).padStart(2, "0")}`;
      // "Utuh" = GIF (dan GIF polos bila gaya "Keduanya") ada untuk sesi >= 2 foto, dan video Live ada bila klip momennya masih tersimpan.
      // Yang kurang dilengkapi otomatis saat booth menganggur (Pengaturan > Umum > Penyelesaian otomatis), tidak pernah menimpa/mengganti template.
      const rcfg = settingsStore.load().result ?? {}, liveOn = rcfg.live !== false, bothGif = rcfg.gifStyle === "both";
      const nm = (f) => fs.existsSync(path.join(dir, f));
      let hasClipDir = false; try { hasClipDir = fs.readdirSync(path.join(dir, "tangkapan"), { withFileTypes: true }).some((e) => e.isDirectory() && /^klip-\d{1,2}$/.test(e.name) && fs.existsSync(path.join(dir, "tangkapan", e.name, "meta.json"))); } catch { /* tanpa klip */ }
      const lacksGif = hasFinal && d >= cut3 && !nm("_asli") && (
        (gifOn && shots.length >= 2 && (!nm("session.gif") || (bothGif && !nm("gifplain.gif")))) ||
        (liveOn && hasClipDir && !nm("video.mp4") && !nm("live.gif") && !nm("live.webm")));
      if (hasFinal && !manualDate && !lacksGif) continue;
      let info = {}; try { info = JSON.parse(fs.readFileSync(path.join(dir, "sesi.json"), "utf8")); } catch { /* tanpa catatan */ }
      let at = null; // aktivitas terakhir: folder sesi, catatan sesi.json, dan folder foto (berubah tiap foto baru masuk) -> sesi yang masih berjalan tidak dianggap macet
      try { at = new Date(Math.max(...[dir, path.join(dir, "sesi.json"), path.join(dir, "tangkapan"), path.join(dir, "raw")].map((q) => { try { return fs.statSync(q).mtimeMs; } catch { return 0; } }))).toISOString(); } catch { /* */ }
      const clips = [];
      try { for (const e of fs.readdirSync(path.join(dir, "tangkapan"), { withFileTypes: true })) { const m = /^klip-(\d{1,2})$/.exec(e.name); if (m && e.isDirectory() && fs.existsSync(path.join(dir, "tangkapan", e.name, "meta.json"))) clips.push(Number(m[1])); } } catch { /* tanpa klip */ }
      let man = null; try { man = JSON.parse(fs.readFileSync(path.join(dir, "_asli", "manifest.json"), "utf8")); } catch { /* belum pernah diganti */ }
      let tid = SAFE_ID.test(String(info.templateId ?? "")) ? info.templateId : null;
      if (!tid && manualDate) { try { tid = db.prepare("SELECT template_id FROM sessions WHERE id = ?").get(id)?.template_id || null; } catch { /* */ } }
      out.push({ date: d, id, templateId: tid, replaced: !!man, originalTemplateId: man ? man.originalTemplateId || null : (tid || null), hasFinal, incomplete: !!lacksGif, has: { final: hasFinal, print: fs.existsSync(path.join(dir, "print.jpg")), gif: fs.existsSync(path.join(dir, "session.gif")), gifplain: fs.existsSync(path.join(dir, "gifplain.gif")), video: fs.existsSync(path.join(dir, "video.mp4")), live: fs.existsSync(path.join(dir, "live.gif")) }, idx: info.idx || null, clips: clips.sort((a, b) => a - b), shots, at });
      if (out.length >= 100) return { sessions: out, more: true };
    }
  }
  return { sessions: out, more: false };
}
app.get("/api/session/unfinished", requirePerm("tools.maintenance"), (req, res) => res.json(scanSessions(req.query.days, req.query.date)));
// Ringkasan untuk Remote Booth: sesi yang SUDAH tidak aktif (>20 menit sejak file terakhir) tapi hasilnya belum jadi / kurang lengkap. Di-cache 60 dtk.
let healthCache = { at: 0, v: null };
function sessionHealth() {
  if (healthCache.v && Date.now() - healthCache.at < 60000) return healthCache.v;
  let v = null;
  try {
    const list = scanSessions(14, null).sessions.filter((x) => !x.at || Date.now() - Date.parse(x.at) > 20 * 60000);
    v = { unfinished: list.filter((x) => !x.hasFinal).length, incomplete: list.filter((x) => x.hasFinal && x.incomplete).length };
  } catch { /* abaikan */ }
  healthCache = { at: Date.now(), v };
  return v;
}

// Daftar tanggal yang punya folder sesi (untuk pilihan manual)
app.get("/api/session/archive-dates", requirePerm("tools.maintenance"), (req, res) => {
  let dates = []; try { dates = fs.readdirSync(outputDir()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().slice(0, 400); } catch { /* belum ada */ }
  res.json({ dates });
});
const unfinishedPhoto = (req, res) => {
  const dir = unfinishedDir(req.query.date, req.query.id), f = String(req.query.file ?? "");
  const parts = f.split("/");
  const okTop = parts.length === 1 && ["final.png", "print.jpg", "session.gif", "gifplain.gif", "video.mp4", "live.gif"].includes(f); // hasil jadi (untuk pratinjau di daftar)
  const okName = okTop || /^(tangkapan|raw)$/.test(parts[0]) && parts.length >= 2 && parts.length <= 3 && parts.every((x) => /^[\w.-]+$/.test(x) && x !== "." && x !== "..") && (parts.length === 2 || /^klip-\d{1,2}$/.test(parts[1]));
  if (!dir || !okName) return res.status(400).end();
  const file = path.join(dir, f);
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file)) return res.status(404).end();
  res.sendFile(file);
};
app.get("/api/session/unfinished/photo", requirePerm("tools.maintenance"), unfinishedPhoto);
// Kembalikan hasil ke template awal: file lama dari _asli dipindah balik; file yang baru dibuat saat penggantian (tidak ada di awal) dihapus.
app.post("/api/session/restore-original", requirePerm("tools.maintenance"), (req, res) => {
  const dir = unfinishedDir(req.body?.date, req.body?.id);
  if (!dir || !fs.existsSync(dir)) return res.status(404).json({ error: "Folder sesi tidak ditemukan." });
  const adir = path.join(dir, "_asli");
  let man; try { man = JSON.parse(fs.readFileSync(path.join(adir, "manifest.json"), "utf8")); } catch { return res.status(409).json({ error: "Sesi ini belum pernah diganti templatenya." }); }
  const OK = new Set(["final.png", "print.jpg", "session.gif", "gifplain.gif", "video.mp4", "live.gif"]);
  try {
    const back = [], removed = [];
    for (const name of man.replaced || []) {
      if (!OK.has(name)) continue;
      const f = path.join(dir, name);
      if ((man.had || []).includes(name)) {
        const src = path.join(adir, name);
        if (fs.existsSync(src)) { fs.renameSync(src, f); back.push(name); } // menimpa versi baru
        // sudah dikembalikan pada percobaan sebelumnya (atau hilang): lewati, jangan macet
      } else { fs.rmSync(f, { force: true }); removed.push(name); }
    }
    refreshEventMirror(String(req.body.id), dir, [...back, ...removed]);
    try { const sj = path.join(dir, "sesi.json"); const cur = JSON.parse(fs.readFileSync(sj, "utf8")); if (man.originalTemplateId) cur.templateId = man.originalTemplateId; cur.restoredAt = new Date().toISOString(); fs.writeFileSync(sj, JSON.stringify(cur)); } catch { /* */ }
    // Hanya hapus _asli kalau semua file aslinya sudah kembali
    const left = (man.had || []).filter((n) => fs.existsSync(path.join(adir, n)));
    if (!left.length) fs.rmSync(adir, { recursive: true, force: true });
    logActivity(req.user, "session.restore_template", String(req.body.id), { date: req.body.date }, req);
    res.json({ ok: true, restored: back, removed, templateId: man.originalTemplateId || null });
  } catch (e) { res.status(500).json({ error: "Gagal mengembalikan: " + e.message }); }
});
const rebuildHandler = (req, res) => {
  const dir = unfinishedDir(req.body?.date, req.body?.id);
  const m = DATA_IMG.exec(String(req.body?.image ?? ""));
  if (!dir) return res.status(400).json({ error: "Data tidak valid (butuh tanggal dan id sesi)." });
  if (!fs.existsSync(dir)) return res.status(404).json({ error: "Folder sesi tidak ditemukan." });
  // final.png sudah ada: tidak ditimpa, tapi file yang HILANG (print.jpg, GIF, video Live) tetap boleh dilengkapi.
  // replace:true = GANTI TEMPLATE: file hasil yang dikirim menggantikan yang lama, dan yang lama disimpan dulu di <folder sesi>/_asli/ (bisa dikembalikan).
  const hasFinal = fs.existsSync(path.join(dir, "final.png"));
  const replace = req.body?.replace === true && hasFinal;
  if ((!hasFinal || replace) && (!m || m[1] !== "png")) return res.status(400).json({ error: "Data tidak valid (butuh gambar PNG)." });
  try {
    const made = [];
    const adir = path.join(dir, "_asli"), mf = path.join(adir, "manifest.json");
    let man = null; try { man = JSON.parse(fs.readFileSync(mf, "utf8")); } catch { /* belum pernah diganti */ }
    const sj = path.join(dir, "sesi.json"); let cur = {}; try { cur = JSON.parse(fs.readFileSync(sj, "utf8")); } catch { /* tanpa catatan */ }
    if (replace && !man) {
      let orig = SAFE_ID.test(String(cur.templateId ?? "")) ? cur.templateId : null;
      if (!orig) { try { orig = db.prepare("SELECT template_id FROM sessions WHERE id = ?").get(String(req.body.id))?.template_id || null; } catch { /* */ } }
      fs.mkdirSync(adir, { recursive: true });
      man = { at: new Date().toISOString(), originalTemplateId: orig, had: [], replaced: [] };
      fs.writeFileSync(mf, JSON.stringify(man)); // catatan lebih dulu: kalau proses terhenti, file asli tetap bisa dikembalikan
    }
    const saveMan = () => fs.writeFileSync(mf, JSON.stringify(man));
    // Tulis satu file hasil. Biasa: tidak menimpa. Ganti template: file lama dipindah ke _asli (hanya pada penggantian pertama) lalu ditimpa.
    const put = (name, buf) => {
      const f = path.join(dir, name);
      if (fs.existsSync(f)) {
        if (!replace) return;
        if (!man.had.includes(name) && !man.replaced.includes(name)) {
          man.had.push(name); man.replaced.push(name); saveMan(); // dicatat SEBELUM dipindah
          fs.renameSync(f, path.join(adir, name));
        }
      } else if (replace && !man.replaced.includes(name)) { man.replaced.push(name); saveMan(); }
      fs.writeFileSync(f, buf);
      if (replace && !man.replaced.includes(name)) man.replaced.push(name);
      made.push(name);
    };
    if (!hasFinal || replace) put("final.png", Buffer.from(m[2], "base64"));
    const mj = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.printJpeg ?? ""));
    if (mj) put("print.jpg", Buffer.from(mj[1], "base64"));
    const gifs = [["gif", "session.gif"], ["gifPlain", "gifplain.gif"], ["liveGif", "live.gif"]];
    for (const [k, name] of gifs) {
      const mm = /^data:image\/gif;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.[k] ?? ""));
      if (!mm) continue;
      const gb = Buffer.from(mm[1], "base64");
      if (gb.slice(0, 4).toString("latin1") === "GIF8") put(name, gb);
    }
    const mv = /^data:video\/mp4;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.video ?? ""));
    if (mv) { const vb = Buffer.from(mv[1], "base64"); if (vb.slice(4, 8).toString("latin1") === "ftyp") put("video.mp4", vb); }
    if (replace) { saveMan(); refreshEventMirror(String(req.body.id), dir, made); }
    try {
      const next = { ...cur, rebuiltAt: new Date().toISOString() };
      if (!hasFinal || replace) next.templateId = SAFE_ID.test(String(req.body?.templateId ?? "")) ? req.body.templateId : cur.templateId; // melengkapi file saja: template tidak diubah
      fs.writeFileSync(sj, JSON.stringify(next));
    } catch { /* */ }
    logActivity(req.user, replace ? "session.replace_template" : "session.rebuild", String(req.body.id), { date: req.body.date, template: replace ? req.body.templateId : undefined }, req);
    res.json({ ok: true, folder: dir, made, replaced: replace });
  } catch (e) { res.status(500).json({ error: "Gagal menyimpan hasil: " + e.message }); }
};
app.post("/api/session/rebuild", requirePerm("tools.maintenance"), express.json({ limit: "100mb" }), rebuildHandler);

// ---- Penyelesaian OTOMATIS saat booth menganggur (layar kiosk). Hanya PC booth sendiri (/api/kiosk/ dikunci loopback), hanya kalau diaktifkan di pengaturan,
// dan HANYA melengkapi: tidak pernah mengganti template / menimpa file yang sudah ada.
const autoCompleteOn = () => settingsStore.load().general?.autoComplete === true;
app.get("/api/kiosk/auto-complete/list", (req, res) => {
  if (!autoCompleteOn()) return res.json({ enabled: false, sessions: [] });
  let list = [];
  try {
    list = scanSessions(7, null).sessions.filter((x) => (!x.at || Date.now() - Date.parse(x.at) > 20 * 60000) && !x.replaced && (x.hasFinal ? x.incomplete : !!x.templateId));
  } catch { /* kosong */ }
  res.json({ enabled: true, sessions: list.slice(0, 20) });
});
app.get("/api/kiosk/auto-complete/photo", (req, res) => autoCompleteOn() ? unfinishedPhoto(req, res) : res.status(403).end());
app.post("/api/kiosk/auto-complete/rebuild", express.json({ limit: "100mb" }), (req, res) => {
  if (!autoCompleteOn()) return res.status(403).json({ error: "Penyelesaian otomatis tidak aktif." });
  req.body = { ...(req.body || {}), replace: false }; // otomatis TIDAK PERNAH mengganti template
  req.user = { id: null, username: "otomatis (booth)" };
  rebuildHandler(req, res);
});

// Foto mentah dikirim BERTAHAP (beberapa foto per permintaan) setelah hasil akhir tersimpan, supaya sesi dengan kamera beresolusi tinggi
// tidak pernah terpental karena satu permintaan terlalu besar. Kunci sesi sama dengan unggah GIF / video.
app.post("/api/session/shots", express.json({ limit: "100mb" }), (req, res) => {
  const { sessionId, key, offset, shots } = req.body ?? {};
  const id = String(sessionId ?? "");
  const k = SAFE_ID.test(id) ? sessionKeys.get(id) : null;
  if (!k || k.key !== key || k.until < Date.now()) return rejectUpload(res, "foto mentah", id, k, key);
  const off = Math.max(0, Math.min(39, Number(offset) || 0));
  let saved = 0;
  try { saved = saveRawShots(id, localDate(), shots, off); } catch (e) { console.error("[output] Gagal simpan foto mentah:", e.message); return res.status(500).json({ error: "Gagal menyimpan foto mentah." }); }
  // Batch terakhir & tidak ada yang gagal -> semua foto mentah sudah di raw/, salinan pengaman tidak diperlukan lagi
  if (req.body?.done === true && saved) { try { fs.rmSync(path.join(archiveFolder(id), "tangkapan"), { recursive: true, force: true }); } catch { /* biarkan */ } }
  const tok = db.prepare("SELECT share_token FROM sessions WHERE id = ?").get(id)?.share_token;
  if (tok && saved && (!testRun.isTestSession(id) || testRun.galleryAllowed(id))) gallery.enqueue(id, tok, "photo"); // file baru -> sinkron ke galeri lagi
  res.json({ ok: true, saved });
});

// ---------- Uji coba alur penuh (Admin > Cek Siap Buka, dan Remote Booth) ----------
// Layar kiosk menjalankan alurnya sendiri; server hanya memberi id uji, mencatat laporan langkah, dan mengenali sesi uji (id "TEST-...").
app.get("/api/test-run/info", requirePerm("settings.manage"), (req, res) => {
  res.json({ qrisSandbox: isTestPayment(), qrisEnabled: !!settingsStore.load().payment?.qris, printing: !!settingsStore.load().printing?.enabled, gallery: !!gallery.ready(), last: testRun.last() });
});
app.get("/api/test-run/last", requirePerm("settings.manage"), (req, res) => res.json({ last: testRun.last() }));
function startTestRun(options, by) {
  const o = testRun.normOptions(options);
  if (o.payment === "qris" && !isTestPayment()) return { error: "Pembayaran QRIS hanya boleh diuji kalau gateway masih Sandbox / mode simulasi. Sekarang QRIS memakai uang asli." };
  if (o.gallery && !gallery.ready()) return { error: "Unggah galeri belum diatur (Pengaturan > Sinkron Galeri)." };
  return { run: testRun.start(o, by) };
}
app.post("/api/test-run/start", requirePerm("settings.manage"), (req, res) => {
  const r = startTestRun(req.body?.options, req.user?.username || "admin");
  if (r.error) return res.status(400).json({ error: r.error });
  logActivity(req.user, "test.run.start", r.run.id, r.run.options, req);
  res.json({ run: r.run });
});
// Dipanggil layar kiosk. id acak (10 hex) dari /start berlaku sebagai kunci; hanya uji yang SEDANG berjalan yang menerima laporan.
app.post("/api/test-run/:id/report", (req, res) => {
  const id = String(req.params.id || "");
  const a = testRun.active();
  if (!a || a.id !== id) return res.status(404).json({ error: "Uji coba ini sudah berakhir." });
  const b = req.body ?? {};
  if (b.step) testRun.report(id, b.step);
  if (b.finish) { const v = testRun.finish(id, b.finish === "stopped" ? "stopped" : "done"); logActivity("test", "test.run.finish", id, { status: v?.status }, req); return res.json({ run: v }); }
  res.json({ ok: true });
});

app.post("/api/session/finish", async (req, res) => {
  const { sessionId, templateId, finalImage, finalJpeg, shots, paymentMethod, socialConsent } = req.body ?? {};
  // sessionId datang dari browser -> JANGAN dipakai mentah-mentah sebagai nama file/folder (bisa "../../x").
  const id = SAFE_ID.test(String(sessionId ?? "")) ? String(sessionId) : nanoid();
  const key = nanoid(24);
  const stamp = localDate();

  let finalImagePath = null;
  let finalBuf = null;
  if (finalImage) {
    const m = DATA_IMG.exec(String(finalImage));
    if (!m) return res.status(400).json({ error: "finalImage harus berupa gambar PNG/JPEG (data URL)." });
    finalBuf = Buffer.from(m[2], "base64");
    // Nama file download acak (bukan kode voucher / id sesi) supaya link orang lain tidak bisa ditebak
    const filename = `${nanoid(16)}.${m[1] === "png" ? "png" : "jpg"}`;
    fs.writeFileSync(path.join(config.dataDir, "uploads", filename), finalBuf);
    finalImagePath = `/uploads/${filename}`;
  }

  const expiresAt = sessionExpiry();
  // Template animasi + halaman unduh aktif -> QR membuka halaman /s/<token> yang berisi semua file sesi (foto, GIF, video, klip)
  const shareToken = sharingOn() ? gallery.newShareCode() : null; // QR sesi foto = SATU halaman berisi semua file (hasil template, GIF, video, foto mentah, klip)
  db.prepare(`
    INSERT INTO sessions (id, template_id, final_image_path, payment_method, expires_at, mode, share_token)
    VALUES (?, ?, ?, ?, ?, 'photo', ?)
    ON CONFLICT(id) DO UPDATE SET final_image_path = COALESCE(excluded.final_image_path, sessions.final_image_path), share_token = COALESCE(excluded.share_token, sessions.share_token)
  `).run(id, templateId ?? null, finalImagePath, paymentMethod ?? null, expiresAt, shareToken);
  // ?? null WAJIB ada — node:sqlite melempar error kalau parameter `undefined`.
  sessionKeys.set(id, { key, until: Date.now() + 60 * 60 * 1000 });
  const isTest = testRun.isTestSession(id); // sesi uji coba: tidak masuk kasir / laporan / izin sosmed
  if (!isTest) cloud.attachSession({ sessionId: id, ref: SAFE_ID.test(String(sessionId ?? "")) ? String(sessionId) : null, templateId, mode: "photo", paymentMethod });
  if (normConsent(socialConsent) !== null) db.prepare("UPDATE sessions SET social_consent = ? WHERE id = ?").run(socialConsent, id);
  const realToken = db.prepare("SELECT share_token FROM sessions WHERE id = ?").get(id)?.share_token || shareToken; // sesi diulang: pakai token yang sudah tersimpan
  if (!isTest || testRun.galleryAllowed(id)) gallery.enqueue(id, realToken, "photo");

  // ---- Arsip PERMANEN: output/<tanggal>/<id>/final.png + raw/shot-N.jpg (SEMUA foto yang dijepret) ----
  try {
    const sessionFolder = archiveFolder(id);
    gallery.writeShareFile(sessionFolder, realToken, "photo", undefined, gallery.txNoFor(id));
    if (finalBuf) fs.writeFileSync(path.join(sessionFolder, "final.png"), finalBuf);
    if (finalBuf) {
      // Salinan "Prints": JPEG (seperti dslrBooth) supaya Epson Photo+ menampilkan Color Adjust; arsip & galeri tetap final.png
      const mj0 = finalJpeg ? DATA_IMG.exec(String(finalJpeg)) : null;
      const jpegBuf = mj0 && mj0[1] === "jpeg" ? Buffer.from(mj0[2], "base64") : null;
      // Folder bawaan: print.jpg (JPEG) di samping final.png. Nama "print" sengaja bukan "final", jadi tidak ikut terunggah ke galeri (gallerySync hanya mengambil final / boomerang / session / video / live / gifplain / raw / clips)
      if (jpegBuf) { try { fs.writeFileSync(path.join(sessionFolder, "print.jpg"), jpegBuf); } catch { /* arsip utama (final.png) tetap aman */ } }
      if (jpegBuf && settingsStore.load().general.export.printsFormat === "jpeg") exportCopy("prints", `${stamp}_${id}.jpg`, jpegBuf);
      else exportCopy("prints", `${stamp}_${id}.png`, finalBuf);
    }

    saveRawShots(id, stamp, shots, 0);
  } catch (err) {
    // Gagal simpan arsip lokal jangan menggagalkan request — konsumen tetap harus dapat link download QR-nya.
    console.error("[output] Gagal simpan arsip lokal:", err.message);
  }

  if (!isTest && (normConsent(socialConsent) !== null || settingsStore.load().general?.consent?.enabled)) scheduleSocial(id); // tamu tidak memilih (izin belum ada) pun diberi penanda kalau pertanyaan izin aktif
  const offline = await boothOffline();
  res.json({ offline, sessionId: id, uploadKey: key, downloadUrl: publicFileUrl(finalImagePath), shareUrl: gallery.shareUrlFor(realToken) || (realToken ? publicFileUrl(`/s/${realToken}`) : null), expiresAt });
});

// Unggah GIF / boomerang / video (isi mentah, bukan JSON — video bisa puluhan MB).
//   ?kind=gif|boomerang|video  &sessionId=...&key=...
// Tanpa sessionId = sesi baru (mode GIF / Boomerang / Video murni). Dengan sessionId+key = tambahan GIF untuk sesi foto.
const MEDIA = {
  gif: { exts: { "image/gif": "gif" }, magic: (b) => b.slice(0, 4).toString("latin1") === "GIF8", column: "gif_path", exportKind: "gifs" },
  boomerang: { exts: { "image/gif": "gif" }, magic: (b) => b.slice(0, 4).toString("latin1") === "GIF8", column: "final_image_path", exportKind: "gifs" },
  video: {
    exts: { "video/webm": "webm", "video/mp4": "mp4" },
    magic: (b) => (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) || b.slice(4, 8).toString("latin1") === "ftyp",
    column: "video_path", exportKind: "videos",
  },
};

app.post("/api/session/media", express.raw({ type: () => true, limit: "300mb" }), async (req, res) => {
  const kind = String(req.query.kind ?? "");
  const spec = MEDIA[kind];
  if (!spec) return res.status(400).json({ error: "kind harus gif, boomerang, atau video." });
  const mime = String(req.headers["content-type"] ?? "").split(";")[0].trim();
  const ext = spec.exts[mime];
  const body = req.body;
  if (!ext || !Buffer.isBuffer(body) || body.length < 16 || !spec.magic(body)) {
    return res.status(400).json({ error: "Isi file tidak sesuai jenis media yang dikirim." });
  }

  // Mode berbayar: pastikan mode ini memang diaktifkan admin (mode foto dilayani endpoint lain)
  const modeCfg = settingsStore.load().general.modes[kind === "boomerang" ? "boomerang" : kind];
  const isExisting = SAFE_ID.test(String(req.query.sessionId ?? ""));
  let id, key;
  if (isExisting) {
    id = String(req.query.sessionId);
    const k = sessionKeys.get(id);
    if (!k || k.key !== req.query.key || k.until < Date.now()) return rejectUpload(res, "GIF/Live", id, k, req.query.key);
    key = k.key;
  } else {
    if (!modeCfg?.enabled) return res.status(403).json({ error: "Mode ini tidak aktif." });
    id = nanoid();
    key = nanoid(24);
    sessionKeys.set(id, { key, until: Date.now() + 60 * 60 * 1000 });
  }

  const filename = `${nanoid(16)}.${ext}`;
  const urlPath = `/uploads/${filename}`;
  let mediaShareToken = null;
  fs.writeFileSync(path.join(config.dataDir, "uploads", filename), body);

  if (isExisting) {
    db.prepare(`UPDATE sessions SET ${spec.column} = ? WHERE id = ?`).run(urlPath, id);
  } else {
    mediaShareToken = gallery.ready() && sharingOn() ? gallery.newShareCode() : null; // galeri aktif: QR = halaman galeri
    db.prepare(`INSERT INTO sessions (id, ${spec.column}, payment_method, expires_at, mode, share_token) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, urlPath, req.query.paymentMethod ? String(req.query.paymentMethod).slice(0, 20) : null, sessionExpiry(), kind, mediaShareToken);
    if (mediaShareToken) gallery.enqueue(id, mediaShareToken, kind);
    const ref = SAFE_ID.test(String(req.query.orderNo ?? "")) ? String(req.query.orderNo) : null;
    cloud.attachSession({ sessionId: id, ref, mode: kind, paymentMethod: req.query.paymentMethod ? String(req.query.paymentMethod) : null });
    { const sc = normConsent(Number(req.query.social)); if (req.query.social !== undefined && sc !== null) { db.prepare("UPDATE sessions SET social_consent = ? WHERE id = ?").run(sc, id); scheduleSocial(id); } }
  }

  try {
    const stamp = localDate();
    if (mediaShareToken) gallery.writeShareFile(archiveFolder(id), mediaShareToken, kind, undefined, gallery.txNoFor(id));
    fs.writeFileSync(path.join(archiveFolder(id), kind === "video" ? `video.${ext}` : kind === "boomerang" ? "boomerang.gif" : "session.gif"), body);
    exportCopy(spec.exportKind, `${stamp}_${id}${kind === "boomerang" ? "_boomerang" : ""}.${ext}`, body);
  } catch (err) {
    console.error("[output] Gagal simpan arsip media:", err.message);
  }
  res.json({ sessionId: id, uploadKey: key, downloadUrl: publicFileUrl(urlPath), shareUrl: mediaShareToken ? gallery.shareUrlFor(mediaShareToken) : null, expiresAt: sessionExpiry() });
});

// Klip mentah per foto (Template Animasi): MP4 / WebM / GIF pendek hasil rekaman sekitar jepretan. Satu klip per nomor foto.
const CLIP_TYPES = {
  "video/mp4": { ext: "mp4", magic: (b) => b.slice(4, 8).toString("latin1") === "ftyp" },
  "video/webm": { ext: "webm", magic: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  "image/gif": { ext: "gif", magic: (b) => b.slice(0, 4).toString("latin1") === "GIF8" },
};
app.post("/api/session/clip", express.raw({ type: () => true, limit: "60mb" }), (req, res) => {
  const id = String(req.query.sessionId ?? "");
  const k = SAFE_ID.test(id) ? sessionKeys.get(id) : null;
  if (!k || k.key !== req.query.key || k.until < Date.now()) return rejectUpload(res, "klip", id, k, req.query.key);
  if (settingsStore.load().result?.live === false) return res.status(403).json({ error: "Fitur Live dimatikan di pengaturan." });
  const mime = String(req.headers["content-type"] ?? "").split(";")[0].trim();
  const spec = CLIP_TYPES[mime];
  const body = req.body;
  if (!spec || !Buffer.isBuffer(body) || body.length < 16 || !spec.magic(body)) return res.status(400).json({ error: "Isi file bukan klip yang valid (MP4/WebM/GIF)." });
  if (!db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(id)) return res.status(404).json({ error: "Sesi tidak ditemukan." });
  const extra = req.query.live === "1" ? "live" : req.query.extra === "gifplain" ? "gifplain" : null; // file tambahan sesi (bukan klip per foto)
  const live = !!extra;
  const kindName = extra || "clip";
  const n = live ? 0 : Math.min(40, Math.max(1, parseInt(req.query.n, 10) || 1));

  // klip ke-n sudah ada (retake / unggah ulang) -> timpa
  for (const old of db.prepare("SELECT id, path FROM session_files WHERE session_id = ? AND kind = ? AND idx = ?").all(id, kindName, n)) {
    try { fs.unlinkSync(path.join(config.dataDir, old.path)); } catch { /* sudah tidak ada */ }
    db.prepare("DELETE FROM session_files WHERE id = ?").run(old.id);
  }
  const filename = `${nanoid(16)}.${spec.ext}`;
  const urlPath = `/uploads/${filename}`;
  fs.writeFileSync(path.join(config.dataDir, "uploads", filename), body);
  db.prepare("INSERT INTO session_files (session_id, kind, idx, path) VALUES (?, ?, ?, ?)").run(id, kindName, n, urlPath);
  try {
    if (live) {
      fs.writeFileSync(path.join(archiveFolder(id), `${extra}.${spec.ext}`), body);
      exportCopy(extra === "gifplain" ? "gifs" : "videos", path.join(`${localDate()}_${id}`, `${extra}.${spec.ext}`), body);
      return res.json({ ok: true, url: publicFileUrl(urlPath) });
    }
    fs.mkdirSync(path.join(archiveFolder(id), "clips"), { recursive: true });
    fs.writeFileSync(path.join(archiveFolder(id), "clips", `clip-${n}.${spec.ext}`), body);
    exportCopy("videos", path.join(`${localDate()}_${id}`, "clips", `clip-${n}.${spec.ext}`), body);
  } catch (err) {
    console.error("[output] Gagal simpan arsip klip:", err.message);
  }
  res.json({ ok: true, url: publicFileUrl(urlPath) });
});

// Halaman unduh /s/<token> (+ files.json, all.zip)
require("./cameraBridge").mount(app, { settingsStore, remoteTools: (t, f) => require("./remoteAgent").registerTool(t, f), sessionActive: () => require("./remoteAgent").sessionActive(), frontIdle: () => require("./remoteAgent").frontIdle() });
require("./sharePage").mount(app, { db, backendDir: config.dataDir, getStoreName: () => settingsStore.load().event?.name || db.prepare("SELECT store_name FROM store_settings WHERE id = 1").get()?.store_name || "POPSNAP" });

// ---------- PAYMENT (QRIS via Midtrans) ----------

// Buat transaksi QRIS baru. Harga diambil dari data template di DB
// (BUKAN dari input klien) supaya harga tidak bisa dimanipulasi dari browser.
/** Jumlah cetak maksimum yang boleh dipilih di mode print di depan: pilihan tombol PRINT (1-9), dikurangi cetak otomatis & dibatasi limit per sesi. */
// Berapa lembar cetak TAMBAHAN (berbayar) yang masih boleh dibeli. Satu hitungan untuk "print di depan" dan "Add Print" di akhir:
//  - cetak otomatis (sudah termasuk harga template, gratis) memakai jatah: 1 pekerjaan cetak maks 9 lembar, plus batas per sesi / per event
//  - yang dibeli tidak boleh lebih dari "Jumlah cetak maksimal" di pengaturan
// upfront = sesi belum jalan: cetak otomatis BELUM tercatat tapi akan terpakai, jadi dikurangkan. Akhir sesi: otomatis sudah tercatat di print_jobs.
function printRoom({ sessionId, upfront } = {}) {
  const pr = settingsStore.load().printing;
  const autoN = upfront && pr.auto ? Math.max(1, pr.autoCopies || 1) : 0;
  const q = printQuota(upfront ? null : sessionId); // allowed = sisa per sesi & per event (99 bila batas mati)
  const cap = Math.max(1, Math.min(9, pr.copies || 1));
  return Math.max(0, Math.min(cap, 9 - autoN, q.allowed - autoN));
}
// Add Print TUNAI: tamu membayar ke staf, staf memasukkan PIN kasir (PIN yang sama dengan keluar dari layar penuh) di layar booth.
// Dicatat sebagai transaksi "cash" lunas (mode addprint) dan ikut ke aplikasi kasir. Harga & jumlah dihitung server.
let cashPinFails = [];
app.post("/api/print/cash", (req, res) => {
  const pr = settingsStore.load().printing;
  if (!pr.enabled || !pr.showButton) return res.status(403).json({ error: "Add Print tidak aktif." });
  if (!(pr.price > 0)) return res.status(400).json({ error: "Add Print gratis, tidak perlu konfirmasi tunai." });
  if (!["cash", "both"].includes(pr.payMethod ?? "qris")) return res.status(403).json({ error: "Bayar tunai untuk cetak belum diaktifkan di pengaturan." });
  if (!settingsStore.hasPin()) return res.status(409).json({ error: "PIN kasir belum diatur (Admin > Umum). Tanpa PIN, cetak tunai tidak bisa dikonfirmasi." });
  cashPinFails = cashPinFails.filter((t) => Date.now() - t < 60000);
  if (cashPinFails.length >= 5) return res.status(429).json({ error: "Terlalu banyak percobaan. Tunggu 1 menit." });
  if (!settingsStore.verifyPin(req.body?.pin)) {
    cashPinFails.push(Date.now());
    logActivity("booth (layar penuh)", "print.cash_pin_failed", null, { percobaan: cashPinFails.length }, req);
    return res.status(401).json({ error: "PIN salah." });
  }
  const copies = Math.max(1, Math.min(9, Math.round(Number(req.body?.copies) || 1)));
  const room = printRoom({ sessionId: req.body?.sessionId });
  if (room < 1) return res.status(409).json({ error: "Batas cetak tercapai, cetak tambahan tidak bisa dibeli." });
  if (copies > room) return res.status(400).json({ error: `Cetak tambahan maksimal ${room} lembar.` });
  const amount = pr.price * copies;
  const orderId = cloud.create({ method: "cash", mode: "addprint", templateId: null, amount, status: "paid", isTest: false, sessionId: String(req.body?.sessionId || "").slice(0, 80) || undefined, printCopies: copies, printAmount: amount }); // sessionId: lembar tunai yang dibayar ikut dikurangkan dari hitungan "cetak gratis" (recordFreePrints)
  logActivity("booth (layar penuh)", "print.cash", orderId, { copies, amount }, req);
  res.json({ ok: true, orderId, copies, amount });
});
// Cetak dari layar awal: pelanggan memasukkan KODE UNDUH (10 karakter, sama dengan di halaman /s/<kode>) -> server mengembalikan foto hasilnya.
let lookupFails = [];
// Cari sesi dari kode unduh. 1) database (sesi yang masih tercatat) 2) folder output (arsip PERMANEN: output/<tanggal>/<id>/popsnap-share.json + final.png),
// jadi foto yang sudah dihapus dari uploads/database tetap bisa dicetak selama foldernya masih ada. Mode "limited" membatasi ke N hari sejak sesi dibuat.
function findPrintable(code, pr) {
  const days = Math.max(1, Math.min(3650, Math.round(Number(pr.lookupDays) || 7)));
  const cutoff = pr.lookupMode === "forever" ? 0 : Date.now() - days * 864e5;
  const row = db.prepare("SELECT id, final_image_path, template_id, expires_at, created_at FROM sessions WHERE share_token = ? AND final_image_path IS NOT NULL AND (mode IS NULL OR mode = 'photo')").get(code);
  if (row) {
    const made = Date.parse(String(row.created_at || "").replace(" ", "T") + "Z");
    const fresh = !row.expires_at || row.expires_at >= new Date().toISOString();
    const fileOk = fresh || fs.existsSync(path.join(config.dataDir, String(row.final_image_path).replace(/^\/+/, "")));
    if (fileOk && (!cutoff || !Number.isFinite(made) || made >= cutoff)) return { row };
  }
  const root = outputDir();
  let dates = [];
  try { dates = fs.readdirSync(root).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse(); } catch { return null; }
  const cd = cutoff ? new Date(cutoff) : null;
  const cutDate = cd ? `${cd.getFullYear()}-${String(cd.getMonth() + 1).padStart(2, "0")}-${String(cd.getDate()).padStart(2, "0")}` : "";
  let scanned = 0;
  for (const d of dates) {
    if (cutDate && d < cutDate) break; // tanggal lebih lama dari batas
    let ids = [];
    try { ids = fs.readdirSync(path.join(root, d)); } catch { continue; }
    for (const id of ids) {
      if (++scanned > 20000) return null;
      if (!SAFE_ID.test(id)) continue;
      const sf = path.join(root, d, id, "popsnap-share.json");
      let tok = "";
      try { tok = String(JSON.parse(fs.readFileSync(sf, "utf8")).token || "").toUpperCase(); } catch { continue; }
      if (tok !== code) continue;
      const file = path.join(root, d, id, "final.png");
      if (!fs.existsSync(file)) return null;
      return { archive: { sessionId: id, file } };
    }
  }
  return null;
}
app.post("/api/print/lookup", (req, res) => {
  const pr = settingsStore.load().printing;
  if (!pr.enabled || !pr.showButton || !pr.startButton) return res.status(403).json({ error: "Cetak dari layar awal tidak aktif." });
  lookupFails = lookupFails.filter((t) => Date.now() - t < 60000);
  if (lookupFails.length >= 8) return res.status(429).json({ error: "Terlalu banyak percobaan. Tunggu 1 menit." });
  const code = String(req.body?.code ?? "").toUpperCase().replace(/[^23456789A-HJ-NP-Z]/g, "");
  if (code.length !== 10) return res.status(400).json({ error: "Kode unduh terdiri dari 10 huruf/angka." });
  const f = findPrintable(code, pr);
  if (!f) {
    lookupFails.push(Date.now());
    return res.status(404).json({ error: "Kode tidak ditemukan atau fotonya sudah tidak tersedia." });
  }
  if (f.archive) return res.json({ ok: true, sessionId: f.archive.sessionId, imagePath: `/api/print/archive-image?code=${code}`, template: null });
  const row = f.row;
  const t = row.template_id ? db.prepare("SELECT canvas_width, canvas_height, paper_size FROM templates WHERE id = ?").get(row.template_id) : null;
  res.json({ ok: true, sessionId: row.id, imagePath: row.final_image_path, template: t ? { canvasWidth: t.canvas_width, canvasHeight: t.canvas_height, paperSize: t.paper_size } : null });
});
// Foto dari folder output untuk kode unduh (hanya kalau sesinya tidak ada di uploads lagi); aturan & batas waktu sama dengan /api/print/lookup.
app.get("/api/print/archive-image", (req, res) => {
  const pr = settingsStore.load().printing;
  if (!pr.enabled || !pr.showButton || !pr.startButton) return res.status(403).end();
  const code = String(req.query.code ?? "").toUpperCase().replace(/[^23456789A-HJ-NP-Z]/g, "");
  if (code.length !== 10) return res.status(400).end();
  const f = findPrintable(code, pr);
  if (!f?.archive) return res.status(404).end();
  res.sendFile(f.archive.file);
});
// Antrean cetak (lembar yang sedang dikirim ke printer), dilaporkan layar booth; dibaca admin / Remote.
app.post("/api/print/queue", (req, res) => { require("./printQueue").set(req.body?.pending); res.json({ ok: true }); });
app.get("/api/print/queue", (req, res) => res.json(require("./printQueue").get()));
app.get("/api/print/room", (req, res) => res.json({ max: printRoom({ sessionId: req.query.sessionId, upfront: req.query.upfront === "1" }) }));
app.post("/api/payment/qris", async (req, res) => {
  const { templateId, mode } = req.body ?? {};
  const isPrint = req.body?.kind === "print"; // Add Print: bayar cetakan tambahan di akhir sesi
  const modeKey = ["gif", "boomerang", "video"].includes(mode) ? mode : null;
  const flat = req.body?.flat === true && !isPrint && !modeKey && !templateId; // bayar dulu, template dipilih sesudahnya
  if (!isPrint && !modeKey && !templateId && !flat) return res.status(400).json({ error: "templateId wajib diisi." });

  // Tolak kalau QRIS tidak aktif / internet mati — mencegah "gratis" lewat simulasi tak sengaja
  const pay = await paymentState();
  // Add Print memakai aturan sendiri (printing.payMethod) dan tidak ikut mode pembayaran sesi: cukup QRIS terkonfigurasi + internet hidup.
  const qrisUsable = !!(pay.simulate || (pay.qrisConfigured && pay.online));
  if (isPrint ? !qrisUsable : !pay.methods.includes("qris")) {
    return res.status(403).json({ error: isPrint ? "QRIS sedang tidak aktif atau internet mati. Pilih bayar tunai atau hubungi kasir." : "QRIS sedang tidak aktif. Gunakan voucher dari kasir." });
  }

  // Harga SELALU dari server: harga template (mode foto) atau harga mode (GIF/Boomerang/Video) — bukan dari browser.
  let grossAmount;
  let addPrintCopies = 0; // Add Print di layar hasil: seluruh nominal adalah cetak
  let orderTemplateId = null;
  if (isPrint) {
    const pr = settingsStore.load().printing;
    if (!pr.enabled || !pr.showButton) return res.status(403).json({ error: "Add Print tidak aktif." });
    if (!["qris", "both"].includes(pr.payMethod ?? "qris")) return res.status(403).json({ error: "Add Print tidak dibayar lewat QRIS (cara bayar cetak: tunai)." });
    const copies = Math.max(1, Math.min(9, Math.round(Number(req.body?.copies) || 1)));
    const room = printRoom({ sessionId: req.body?.sessionId });
    if (room < 1) return res.status(409).json({ error: "Batas cetak tercapai, cetak tambahan tidak bisa dibeli." }); // jangan menagih untuk cetakan yang pasti ditolak
    if (copies > room) return res.status(400).json({ error: `Cetak tambahan maksimal ${room} lembar.` });
    addPrintCopies = copies;
    grossAmount = (pr.price || 0) * copies;
    if (grossAmount <= 0) return res.status(400).json({ error: "Add Print gratis / belum diberi harga." });
  } else if (modeKey) {
    const cfg = settingsStore.load().general.modes[modeKey];
    if (!cfg.enabled) return res.status(403).json({ error: "Mode ini tidak aktif." });
    grossAmount = cfg.price || 0;
    if (grossAmount <= 0) return res.status(400).json({ error: "Mode ini gratis / belum diberi harga." });
  } else if (flat) {
    const fp = flatPriceInfo();
    if (!fp.ok) return res.status(409).json({ error: `Alur "bayar dulu" tidak bisa dipakai: ${fp.reason} Samakan harga template atau ubah urutan langkah.` });
    grossAmount = fp.price;
  } else {
    const template = db.prepare("SELECT * FROM templates WHERE id = ?").get(templateId);
    if (!template) return res.status(404).json({ error: "Template tidak ditemukan" });
    orderTemplateId = templateId;
    grossAmount = template.price || 0;
    if (grossAmount <= 0) {
      return res.status(400).json({ error: "Template ini belum diatur harganya. Set harga dulu di Template Editor sebelum bisa menerima pembayaran QRIS." });
    }
  }
  // MODE PRINT DI DEPAN: cetak yang dipilih tamu di layar bayar ditagih bersama sesi (harga cetak dari server, tidak didiskon).
  let printCopies = 0, printExtra = 0;
  if (!isPrint && !modeKey && Number(req.body?.printCopies) > 0) {
    const pr = settingsStore.load().printing;
    const maxN = printRoom({ upfront: true });
    if (!pr.enabled || !pr.upfront || !(pr.price > 0) || maxN < 1) return res.status(403).json({ error: "Mode print di depan tidak aktif." });
    printCopies = Math.round(Number(req.body.printCopies));
    if (printCopies < 1 || printCopies > maxN) return res.status(400).json({ error: `Jumlah cetak harus 1-${maxN}.` });
    printExtra = pr.price * printCopies;
  }
  // Diskon kasir (promo otomatis + kode): dihitung ulang di sini, jadi tidak bisa dipalsukan dari layar. Add Print tidak diskon.
  let promo = null;
  const wantCode = normCode(req.body?.discountCode);
  if (!isPrint) {
    const dq = await discountFor(grossAmount, wantCode);
    if (dq.enabled && wantCode && (dq.unreachable || dq.ok === false)) {
      return res.status(dq.unreachable ? 502 : 400).json({ error: dq.unreachable ? "Diskon belum bisa dicek karena kasir tidak terjangkau. Coba lagi sebentar, atau bayar tanpa kode." : dq.error || "Kode diskon tidak valid." });
    }
    if (dq.enabled && dq.ok !== false && !dq.unreachable && dq.discount > 0 && dq.final >= 1000 && dq.final < grossAmount) {
      promo = { gross: grossAmount, discount: dq.discount, final: dq.final, code: dq.code?.code || null, name: [dq.auto?.name, dq.code?.name].filter(Boolean).join(" + ") || null };
      grossAmount = dq.final; // yang ditagihkan ke QRIS & dicatat sebagai pendapatan
    }
  }
  if (printExtra) { grossAmount += printExtra; if (promo) promo.gross += printExtra; } // total = sesi (setelah diskon) + cetak
  // Nomor transaksi PB-<studio>-<tanggal>-<urut>: dipakai sebagai order_id Midtrans, id sesi, dan nomor di aplikasi kasir.
  const promoOut = { ...(promo ? { grossAmount: promo.gross, discount: promo.discount, promoName: promo.name } : {}), ...(printCopies ? { printCopies, printAmount: printExtra } : {}) };
  const txMode = isPrint ? "addprint" : modeKey || "photo";
  const testPay = isTestPayment(); // dihitung SEKALI per pesanan: simulasi / sandbox = bukan uang asli
  const newTx = () => cloud.create({ method: "qris", mode: txMode, templateId: orderTemplateId, amount: grossAmount, status: "pending", isTest: testPay,
    ...(printCopies ? { nameSuffix: ` + ${printCopies} cetak`, printCopies, printAmount: printExtra } : {}),
    ...(isPrint ? { printCopies: addPrintCopies, printAmount: grossAmount } : {}), // rincian cetak ikut ke kasir & Remote
    ...(promo ? { grossAmount: promo.gross, discount: promo.discount, promoCode: promo.code, promoName: promo.name } : {}) });

  // ---- Mode SIMULASI (hanya kalau diaktifkan manual di pengaturan) ----
  if (settingsStore.load().payment.qris.simulate) {
    const orderId = newTx();
    db.prepare("INSERT INTO payments (order_id, template_id, gross_amount, status) VALUES (?, ?, ?, 'pending')").run(orderId, orderTemplateId, grossAmount);
    setTimeout(() => {
      db.prepare("UPDATE payments SET status = 'paid' WHERE order_id = ?").run(orderId);
      cloud.setStatus(orderId, "paid");
    }, 6000);
    return res.json({ orderId, qrString: `SIMULATED-QRIS-${orderId}`, amount: grossAmount, ...promoOut, simulated: true });
  }

  // ---- DOKU QRIS (SNAP) ----
  if (settingsStore.load().payment.qris.provider === "doku") {
    for (let attempt = 0; attempt < 4; attempt++) {
      const orderId = newTx();
      try {
        const g = await doku.generate({ orderNo: orderId, amount: grossAmount, minutes: 15 });
        db.prepare("INSERT INTO payments (order_id, template_id, gross_amount, status, gateway_ref) VALUES (?, ?, ?, 'pending', ?)").run(orderId, orderTemplateId, grossAmount, g.referenceNo);
        return res.json({ orderId, qrString: g.qrContent, amount: grossAmount, ...promoOut });
      } catch (err) {
        cloud.setStatus(orderId, "failed");
        if (/duplicate|already|sudah|4040/i.test(err.message) && attempt < 3) continue;
        console.error("[doku] Gagal membuat QRIS:", err.message);
        const why = err.name === "AbortError" ? "DOKU tidak menjawab (timeout / internet putus)" : String(err.message || err).replace(/^DOKU gagal membuat QRIS:\s*/, "").slice(0, 200);
        return res.status(500).json({ error: `Gagal membuat QRIS DOKU: ${why}` });
      }
    }
  }

  // ---- Mode ASLI (Midtrans Sandbox/Production) ----
  // Nomor yang pernah dipakai Midtrans (mis. database booth direset saat uji coba) ditolak -> otomatis coba nomor berikutnya.
  let orderId = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    orderId = newTx();
    try {
      const chargeResponse = await getMidtrans().charge({
        payment_type: "qris",
        transaction_details: { order_id: orderId, gross_amount: grossAmount },
      });

      db.prepare("INSERT INTO payments (order_id, template_id, gross_amount, status) VALUES (?, ?, ?, 'pending')").run(orderId, orderTemplateId, grossAmount);

      const qrAction = chargeResponse.actions?.find((a) => a.name === "generate-qr-code");
      return res.json({ orderId, qrImageUrl: qrAction?.url, amount: grossAmount, ...promoOut });
    } catch (err) {
      cloud.setStatus(orderId, "failed");
      const duplicate = /already|duplicate|sudah/i.test(`${err.message} ${err.ApiResponse?.status_message ?? ""}`);
      if (duplicate && attempt < 3) continue;
      console.error("[midtrans] Gagal charge:", err.message);
      return res.status(500).json({ error: "Gagal membuat transaksi QRIS. Cek koneksi internet / key Midtrans." });
    }
  }
});

function mapMidtransStatus({ transaction_status, fraud_status }) {
  if (transaction_status === "settlement" || (transaction_status === "capture" && fraud_status === "accept")) return "paid";
  if (["expire", "cancel", "deny"].includes(transaction_status)) return "expired";
  return "pending";
}

// Dicek berkala oleh frontend (polling tiap 2 detik).
// PC booth ada di balik WiFi/router sehingga webhook Midtrans TIDAK bisa masuk —
// jadi kalau masih pending, backend yang bertanya langsung ke Midtrans (dibatasi 1x/1.5 detik per order).
const dokuQueryErr = new Map();
const lastMidtransCheck = new Map();
setInterval(() => { const t = Date.now() - 10 * 60 * 1000; for (const [k, v] of lastMidtransCheck) if (v < t) lastMidtransCheck.delete(k); }, 10 * 60 * 1000).unref?.(); // order yang tidak pernah selesai tidak menumpuk di memori
app.get("/api/payment/status/:orderId", async (req, res) => {
  const orderId = req.params.orderId;
  let row = db.prepare("SELECT status, gateway_ref FROM payments WHERE order_id = ?").get(orderId);
  const mt = getMidtrans();
  const simulate = settingsStore.load().payment.qris.simulate;
  if (row?.status === "pending" && !simulate && settingsStore.load().payment.qris.provider === "doku" && doku.configured() && Date.now() - (lastMidtransCheck.get(orderId) || 0) > 2000) {
    lastMidtransCheck.set(orderId, Date.now());
    try {
      const st = await doku.queryStatus({ orderNo: orderId, referenceNo: row.gateway_ref });
      if (st !== "pending") {
        db.prepare("UPDATE payments SET status = ? WHERE order_id = ?").run(st, orderId);
        cloud.setStatus(orderId, st);
        row = { status: st };
        lastMidtransCheck.delete(orderId);
      }
    } catch (e) { // internet putus sesaat: coba lagi di polling berikutnya. Pesan dicatat sekali per pesan baru supaya penyebab (token/tanda tangan/jaringan) kelihatan di log.
      if (dokuQueryErr.get(orderId) !== e.message) { dokuQueryErr.set(orderId, e.message); if (dokuQueryErr.size > 200) dokuQueryErr.delete(dokuQueryErr.keys().next().value); console.warn(`[doku] cek status ${orderId} gagal: ${e.message}`); }
    }
    return res.json({ status: row?.status || "pending" });
  }

  if (row?.status === "pending" && mt && !simulate && Date.now() - (lastMidtransCheck.get(orderId) || 0) > 1500) {
    lastMidtransCheck.set(orderId, Date.now());
    try {
      const st = mapMidtransStatus(await mt.transaction.status(orderId));
      if (st !== "pending") {
        db.prepare("UPDATE payments SET status = ? WHERE order_id = ?").run(st, orderId);
        cloud.setStatus(orderId, st);
        row = { status: st };
        lastMidtransCheck.delete(orderId);
      }
    } catch (err) {
      // Internet putus sesaat / transaksi belum terdaftar: abaikan, coba lagi di polling berikutnya
    }
  }
  res.json({ status: row?.status || "pending" });
});


// ---------- Pelunasan QRIS yang menggantung ----------
// Status QRIS hanya diperbarui saat layar pembayaran terbuka (polling). Kalau tamu pergi / layar timeout / listrik mati, transaksi bisa
// tertahan "Menunggu" selamanya, padahal mungkin sudah dibayar atau sudah kedaluwarsa di gateway. Tiap menit booth bertanya ulang ke gateway
// untuk QRIS yang pending > 2 menit: lunas -> "paid", kedaluwarsa -> "expired". QR hidup 15 menit, jadi yang masih pending > 20 menit
// (gateway menjawab pending, atau mode simulasi) ditandai kedaluwarsa.
const QR_GRACE_MIN = 20;
let reconciling = false;
async function reconcilePendingQris() {
  if (reconciling) return;
  reconciling = true;
  try {
    const q = settingsStore.load().payment.qris, simulate = !!q.simulate, mt = getMidtrans();
    for (const { order_no: orderId, created_at } of cloud.stalePendingQris(2)) {
      const ageMin = (Date.now() - Date.parse(created_at)) / 60000;
      let st = null; // null = tidak bisa bertanya ke gateway
      if (!simulate) {
        try {
          if (q.provider === "doku" && doku.configured()) st = await doku.queryStatus({ orderNo: orderId, referenceNo: db.prepare("SELECT gateway_ref FROM payments WHERE order_id = ?").get(orderId)?.gateway_ref });
          else if (mt) st = mapMidtransStatus(await mt.transaction.status(orderId));
        } catch (e) { st = null; }
      }
      if (st === null && !simulate && ageMin <= QR_GRACE_MIN * 3) continue; // gateway tak terjangkau: jangan menebak, coba lagi menit depan (menyerah setelah 1 jam)
      if (st === "pending" || st === null) { if (ageMin < QR_GRACE_MIN) continue; st = "expired"; }
      db.prepare("UPDATE payments SET status = ? WHERE order_id = ? AND status = 'pending'").run(st, orderId);
      cloud.setStatus(orderId, st);
      if (st === "paid") console.warn(`[qris] ${orderId} ternyata sudah dibayar setelah layar pembayaran ditutup: tercatat lunas (cek apakah tamu sudah mendapat foto).`);
    }
  } catch (e) { console.warn("[qris] pelunasan gagal:", e.message); }
  finally { reconciling = false; }
}
// Pengaman: QRIS yang ditandai "expired" (mis. karena jawaban gateway tidak terbaca) dicek ulang tiap 10 menit selama 24 jam.
// Kalau gateway ternyata menjawab lunas, status diperbaiki jadi "paid" (dan dicatat peringatan). Gateway yang menjawab batal/gagal: tetap expired.
let recheckingExpired = false;
async function recheckExpiredQris() {
  if (recheckingExpired) return;
  recheckingExpired = true;
  try {
    const q = settingsStore.load().payment.qris, mt = getMidtrans();
    if (q.simulate) return;
    for (const { order_no: orderId } of cloud.recentExpiredQris(24, 20)) {
      let st = null;
      try {
        if (q.provider === "doku" && doku.configured()) st = await doku.queryStatus({ orderNo: orderId, referenceNo: db.prepare("SELECT gateway_ref FROM payments WHERE order_id = ?").get(orderId)?.gateway_ref });
        else if (mt) st = mapMidtransStatus(await mt.transaction.status(orderId));
      } catch { st = null; }
      if (st !== "paid") continue;
      db.prepare("UPDATE payments SET status = 'paid' WHERE order_id = ? AND status IN ('pending','expired')").run(orderId);
      cloud.setStatus(orderId, "paid");
      console.warn(`[qris] ${orderId} tadinya kedaluwarsa tetapi ternyata LUNAS di gateway: status diperbaiki jadi lunas (cek apakah tamu sudah mendapat foto).`);
      try { logActivity("payment", "payment.qris.recovered", orderId, {}, null); } catch { /* log aktivitas opsional */ }
    }
  } catch (e) { console.warn("[qris] cek ulang kedaluwarsa gagal:", e.message); }
  finally { recheckingExpired = false; }
}
setInterval(recheckExpiredQris, 10 * 60 * 1000).unref?.();
setTimeout(recheckExpiredQris, 90 * 1000).unref?.();
setInterval(reconcilePendingQris, 60 * 1000).unref?.();
setTimeout(reconcilePendingQris, 20 * 1000).unref?.();

app.post("/api/payment/doku/test", requirePerm("payment.gateway"), async (req, res) => res.json(await doku.testConnection()));

// Webhook (opsional) — kalau PC booth punya URL publik. Tanpa ini pun pembayaran tetap terdeteksi lewat polling di atas.
app.post("/api/payment/notification", async (req, res) => {
  const mt = getMidtrans();
  if (!mt) return res.json({ ok: true, note: "Midtrans belum dikonfigurasi, webhook diabaikan" });
  try {
    const statusResponse = await mt.transaction.notification(req.body);
    db.prepare("UPDATE payments SET status = ? WHERE order_id = ?").run(mapMidtransStatus(statusResponse), statusResponse.order_id);
    cloud.setStatus(statusResponse.order_id, mapMidtransStatus(statusResponse));
    res.json({ ok: true });
  } catch (err) {
    console.error("[midtrans] Gagal proses notifikasi:", err.message);
    res.status(500).json({ error: "Gagal memproses notifikasi" });
  }
});

// ---------- Sinkron transaksi ke aplikasi kasir (Pengaturan > Pembayaran) ----------
app.get("/api/cloud/status", requirePerm("payment.gateway"), (req, res) => res.json(cloud.status()));
// Admin: paksa cek ulang satu QRIS (pending / kedaluwarsa) ke gateway. Lunas -> status diperbaiki jadi lunas.
app.post("/api/cloud/transactions/:orderNo/recheck", requirePerm("payment.gateway"), async (req, res) => {
  const orderId = String(req.params.orderNo || "");
  const tx = db.prepare("SELECT method, status FROM tx_log WHERE order_no = ?").get(orderId);
  if (!tx || tx.method !== "qris") return res.status(404).json({ error: "Transaksi QRIS tidak ditemukan." });
  if (tx.status === "paid") return res.json({ ok: true, status: "paid", changed: false });
  const q = settingsStore.load().payment.qris, mt = getMidtrans();
  if (q.simulate) return res.status(400).json({ error: "Mode simulasi aktif: tidak ada gateway untuk ditanya." });
  let st = null;
  try {
    if (q.provider === "doku" && doku.configured()) st = await doku.queryStatus({ orderNo: orderId, referenceNo: db.prepare("SELECT gateway_ref FROM payments WHERE order_id = ?").get(orderId)?.gateway_ref });
    else if (mt) st = mapMidtransStatus(await mt.transaction.status(orderId));
    else return res.status(400).json({ error: "Gateway QRIS belum dikonfigurasi." });
  } catch (e) { return res.status(502).json({ error: `Gateway tidak menjawab: ${String(e.message || e).slice(0, 160)}` }); }
  if (st === "paid") {
    db.prepare("UPDATE payments SET status = 'paid' WHERE order_id = ? AND status IN ('pending','expired')").run(orderId);
    cloud.setStatus(orderId, "paid");
    try { logActivity("payment", "payment.qris.recheck", orderId, { to: "paid" }, req); } catch { /* opsional */ }
    return res.json({ ok: true, status: "paid", changed: true });
  }
  res.json({ ok: true, status: tx.status, gateway: st, changed: false });
});
app.get("/api/cloud/transactions", requirePerm("payment.gateway"), (req, res) => res.json({ transactions: cloud.recent(Number(req.query.limit) || 30) }));
app.post("/api/cloud/test", requirePerm("payment.gateway"), async (req, res) => res.json(await cloud.testConnection()));
app.post("/api/cloud/sync", requirePerm("payment.gateway"), async (req, res) => {
  const r = await cloud.pushPending({ force: true });
  res.json({ ...r, status: cloud.status() });
});
cloud.start();
// Remote Booth (opsional, mati kalau belum diatur): sambung KELUAR ke server popsnap-remote. Lihat remoteAgent.js.
const remoteAgent = require("./remoteAgent");
remoteAgent.mount(app, requirePerm);
require("./archiveTransfer").mount(app, { requirePerm, outputDir, db, logActivity, upload });
require("./voucherTransfer").mount(app, { requirePerm, db, logActivity });
remoteAgent.setSessionHealth(sessionHealth);
// Alat yang boleh dipanggil dari Remote Booth (daftar tetap, dicek lagi oleh remoteSpec.validateTool)
remoteAgent.registerTool("templates.list", () => ({ ok: true, message: "Daftar template dibaca", data: { templates: db.prepare("SELECT id, name, category, price, favorite FROM templates ORDER BY favorite DESC, category, name").all().map((t) => ({ id: t.id, name: t.name, category: t.category, price: t.price, live: !!t.favorite })) } }));
remoteAgent.registerTool("templates.prices", (p) => {
  const r = applyTemplatePrices(p.items);
  if (r.error) return { ok: false, error: r.error };
  logActivity("remote", "template.price.bulk", `${r.changed.length} template`, { sample: r.changed.slice(0, 5) });
  return { ok: true, message: `${r.changed.length} harga diubah, ${r.unchanged} sama`, data: { changed: r.changed.length } };
});
remoteAgent.registerTool("test.start", (p) => {
  if (!remoteAgent.frontAlive()) return { ok: false, error: "Layar kiosk tidak terhubung (aplikasi booth belum terbuka)." };
  if (remoteAgent.sessionActive()) return { ok: false, error: "Ada tamu yang sedang berfoto. Coba lagi setelah sesinya selesai." };
  const r = startTestRun(p, "remote");
  if (r.error) return { ok: false, error: r.error };
  logActivity("remote", "test.run.start", r.run.id, r.run.options);
  remoteAgent.pushFront({ type: "test_run", id: r.run.id, options: r.run.options });
  return { ok: true, message: "Uji coba dimulai di layar booth", data: { run: r.run } };
});
remoteAgent.registerTool("vouchers.create", (p) => {
  const { codes, expiresAt } = createVouchers({ count: p.count, createdBy: "remote", source: "cashier", note: p.note || null, ...parseVoucherOptions(p) });
  logActivity("remote", "voucher.create", codes.join(", "), { jumlah: p.count, catatan: p.note || undefined, hari: p.expiryDays, maksPakai: p.maxUses });
  return { ok: true, message: `${codes.length} voucher dibuat`, data: { codes, expiresAt, maxUses: p.maxUses ?? 1 } };
});
remoteAgent.registerTool("vouchers.list", () => ({ ok: true, message: "Daftar voucher dibaca", data: { vouchers: db.prepare("SELECT * FROM vouchers ORDER BY created_at DESC, rowid DESC LIMIT 30").all().map((r) => { const v = formatVoucher(r); const z = (t) => (t && !/[zZ+]/.test(t) ? String(t).replace(" ", "T") + "Z" : t); return { ...v, createdAt: z(v.createdAt), usedAt: z(v.usedAt) }; }) } }));
remoteAgent.registerTool("vouchers.void", (p) => {
  const r = db.prepare("UPDATE vouchers SET voided = 1 WHERE code = ? AND used = 0 AND voided = 0").run(p.code);
  if (r.changes === 0) return { ok: false, error: "Voucher tidak ditemukan atau sudah dipakai / dibatalkan." };
  logActivity("remote", "voucher.void", p.code);
  return { ok: true, message: "Voucher dibatalkan" };
});
// Event (Pengaturan > Umum > EVENT) dari Remote: lihat, mulai, akhiri
const eventsSnap = () => { const cur = events.current(); return { current: cur ? { ...cur, ...events.stats(cur.id) } : null, past: events.list(10).filter((e) => e.id !== cur?.id) }; };
remoteAgent.registerTool("events.list", () => ({ ok: true, message: "Event dibaca", data: eventsSnap() }));
remoteAgent.registerTool("events.start", (p) => {
  const r = events.start(p.name, { stopVouchers: p.stopVouchers === true });
  settingsStore.update({ event: { name: r.event.name } });
  logActivity("remote", "event.start", r.event.name, { sebelumnya: r.previous?.name || null, voucherDihentikan: r.stoppedVouchers });
  return { ok: true, message: `Event "${r.event.name}" dimulai` + (r.stoppedVouchers ? `, ${r.stoppedVouchers} voucher lama dihentikan` : ""), data: eventsSnap() };
});
remoteAgent.registerTool("events.end", () => {
  const ended = events.end();
  if (!ended) return { ok: false, error: "Tidak ada event yang sedang berjalan." };
  logActivity("remote", "event.end", ended.name, events.stats(ended.id));
  return { ok: true, message: `Event "${ended.name}" diakhiri`, data: eventsSnap() };
});
remoteAgent.registerTool("test.last", () => ({ ok: true, message: "Laporan uji dibaca", data: { last: testRun.last() } }));
remoteAgent.registerTool("tools.storage", (p) => ({ ok: true, message: "Penyimpanan dibaca", data: getStorage(!!p.fresh) }));
remoteAgent.registerTool("tools.archive_cleanup", (p) => {
  const r = archiveCleanup(p.days);
  if (r.error) return { ok: false, error: r.error };
  logActivity("remote", "storage.archive-cleanup", "arsip foto lama", { lebihTuaDariHari: r.days, hariDihapus: r.removedDays, bytes: r.freedBytes });
  return { ok: true, message: `${r.removedDays} folder tanggal dihapus (${(r.freedBytes / 1048576).toFixed(1)} MB)` + (r.failed ? `, ${r.failed} gagal` : ""), data: r };
});
remoteAgent.registerTool("logs.read", async (p) => {
  const appLog = require("./appLog");
  const r = await appLog.readLog({ date: p.date, level: p.level, tail: p.tail, from: p.from, to: p.to, q: p.q });
  if (r.error) return { ok: false, error: r.error };
  let activity = [];
  if (p.activity) {
    try {
      const [y, m, d] = r.date.split("-").map(Number), a0 = new Date(y, m - 1, d), a1 = new Date(y, m - 1, d + 1);
      const hm = (iso) => { const t = new Date(iso); return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; };
      activity = db.prepare("SELECT at, username, action, target, detail FROM activity_log WHERE at >= ? AND at < ? ORDER BY at ASC LIMIT 300").all(a0.toISOString(), a1.toISOString())
        .map((x) => ({ t: hm(x.at), user: x.username || "", action: x.action, target: x.target || "", detail: appLog.redact(x.detail || "").slice(0, 200) }))
        .filter((x) => (!p.from || x.t >= p.from) && (!p.to || x.t <= p.to) && (!p.q || JSON.stringify(x).toLowerCase().includes(p.q.toLowerCase())));
    } catch { /* tabel aktivitas tidak terbaca: log file tetap dikirim */ }
  }
  if (JSON.stringify(r).length + JSON.stringify(activity).length > 380000) activity = []; // batas kirim ke Remote 400 KB
  return { ok: true, message: `${r.shown} baris log ${r.date}${r.truncated ? " (dipotong, persempit jam / cari)" : ""}`, data: { ...r, activity } };
});
remoteAgent.registerTool("tools.cleanup_orphans", () => {
  const r = cleanupOrphanedFiles();
  logActivity("remote", "files.cleanup", "file tidak terpakai", { dihapus: r.deletedCount });
  return { ok: true, message: `${r.deletedCount} file tidak terpakai dihapus` + (r.skipped ? `, ${r.skipped} dilewati` : ""), data: r };
});
remoteAgent.start();

// ---------- POPSNAP Galeri: unggah hasil sesi ke cloud + halaman QR (Pengaturan > Pembayaran) ----------
app.get("/api/gallery/status", requirePerm("payment.gateway"), (req, res) => res.json(gallery.status()));
app.post("/api/gallery/test", requirePerm("payment.gateway"), async (req, res) => res.json(await gallery.testConnection()));
app.post("/api/gallery/sync", requirePerm("payment.gateway"), async (req, res) => { const r = await gallery.run({ force: true }); res.json({ ...r, status: gallery.status() }); });
app.get("/api/gallery/archive", requirePerm("payment.gateway"), (req, res) => res.json({ ready: gallery.ready(), sessions: gallery.listArchive(outputDir(), Number(req.query.days) || 14) }));
app.post("/api/gallery/archive/upload", requirePerm("payment.gateway"), (req, res) => {
  const r = gallery.uploadArchive(outputDir(), req.body?.date, req.body?.id, req.body?.redo === true);
  res.status(r.ok ? 200 : 400).json(r);
});
gallery.start();
library.start();
app.get("/api/library/status", requirePerm("settings.manage"), (req, res) => res.json(library.status()));
app.post("/api/library/sync", requirePerm("settings.manage"), (req, res) => { const r = library.syncNow(); res.status(r.ok ? 200 : 500).json({ ...r, status: library.status() }); });
app.post("/api/library/restore", requirePerm("settings.manage"), (req, res) => {
  try {
    const out = library.restore({ settings: req.body?.settings !== false, templates: req.body?.templates !== false });
    logActivity(req.user, "library.restore", "folder pustaka", out, req);
    res.json({ ...out, status: library.status() });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- Sync ringkasan ke server pusat (opsional) ----------
// Jalan tiap 5 menit. Kalau CLOUD_SYNC_URL gak diisi di .env, fungsi ini
// gak ngapa-ngapain (toko berdiri sendiri, gak lapor kemana-mana).
// Kalau internet lagi mati, gagal diam-diam dan coba lagi 5 menit berikutnya
// — gak pernah bikin operasional toko keganggu cuma gara-gara sync gagal.
async function syncToCloud() {
  if (!config.cloudSyncUrl) return;

  try {
    const store = db.prepare("SELECT * FROM store_settings WHERE id = 1").get();
    const today = localDate();
    const todaySessions = db.prepare("SELECT COUNT(*) as count FROM sessions WHERE created_at LIKE ?").get(`${today}%`).count;
    const todayRevenue = cloud.todayRevenue(today); // dari tx_log: sama dengan kasir (ikut edit & hapus di kasir)
    const totalSessionsAllTime = db.prepare("SELECT COUNT(*) as count FROM sessions").get().count;

    await fetch(`${config.cloudSyncUrl}/api/sync/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Api-Key": config.cloudSyncApiKey || "" },
      body: JSON.stringify({
        storeId: store.store_id,
        storeName: store.store_name,
        todaySessions,
        todayRevenue,
        totalSessionsAllTime,
        reportedAt: new Date().toISOString(),
      }),
    });
  } catch (err) {
    // Diam-diam gagal (misal gak ada internet) — coba lagi tick berikutnya
    console.log("[cloud sync] Gagal lapor ke server pusat (normal kalau lagi offline):", err.message);
  }
}
cloud.setOnChanged(() => { syncToCloud(); }); // edit/hapus di kasir -> dashboard pusat ikut langsung, tidak menunggu 5 menit
setInterval(syncToCloud, 5 * 60 * 1000);
syncToCloud(); // langsung coba sekali pas backend baru nyala, gak nunggu 5 menit pertama
// Hapus sesi yang masa simpannya sudah lewat. Jalan 30 detik setelah backend menyala lalu tiap 2 jam — PC booth sering dinyalakan
// hanya beberapa jam per hari, jadi pembersihan "tiap 6 jam" bisa tidak pernah sempat jalan dan folder uploads menumpuk.
// Satu file yang gagal dihapus (terkunci / izin) tidak boleh menghentikan yang lain, apalagi membuat backend crash.
function cleanupExpiredSessions() {
  try {
    const nowIso = new Date().toISOString(); // expires_at disimpan format ISO ("...T..."), jangan dibandingkan dengan datetime('now') yang memakai spasi
    const expired = db.prepare("SELECT * FROM sessions WHERE expires_at < ?").all(nowIso);
    let removed = 0, failed = 0;
    for (const s of expired) {
      const extra = db.prepare("SELECT path FROM session_files WHERE session_id = ?").all(s.id).map((r) => r.path);
      let ok = true;
      for (const p of [s.final_image_path, s.gif_path, s.video_path, ...extra]) {
        if (!p) continue;
        const filePath = path.join(config.dataDir, p);
        try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (err) { ok = false; console.warn(`[cleanup] gagal hapus ${p}: ${err.code || err.message}`); }
      }
      if (!ok) { failed++; continue; } // catatan dipertahankan, dicoba lagi di putaran berikut
      db.prepare("DELETE FROM session_files WHERE session_id = ?").run(s.id);
      db.prepare("DELETE FROM sessions WHERE id = ?").run(s.id);
      removed++;
    }
    if (removed || failed) console.log(`[cleanup] Hapus ${removed} sesi yang lewat retensi${failed ? `, ${failed} ditunda (file terkunci)` : ""}.`);
  } catch (err) { console.error("[cleanup] gagal:", err.message); }
}
setTimeout(cleanupExpiredSessions, 30 * 1000);
setInterval(cleanupExpiredSessions, 2 * 60 * 60 * 1000);

// ---------- CADANGAN DATABASE HARIAN ----------
// Salinan konsisten (VACUUM INTO) database sesi, voucher, template, dan pengaturan ke <data>/backups/popsnap-TANGGAL.db, sekali sehari,
// simpan 14 terakhir. Cadangan inilah yang dipakai kalau database rusak (listrik mati saat menulis) atau salah hapus.
function backupDb() {
  try {
    const dir = path.join(config.dataDir, "backups");
    fs.mkdirSync(dir, { recursive: true });
    const name = `popsnap-${new Date().toISOString().slice(0, 10)}.db`;
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      console.log(`[backup] ${name}`);
    }
    const all = fs.readdirSync(dir).filter((f) => /^popsnap-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of all.slice(0, Math.max(0, all.length - 14))) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* abaikan */ } }
  } catch (err) { console.error("[backup] gagal:", err.message); }
}
setTimeout(backupDb, 15000);
setInterval(backupDb, 6 * 60 * 60 * 1000);

// Pastikan folder arsip permanen ada sejak backend nyala
try { fs.mkdirSync(outputDir(), { recursive: true }); } catch (err) { console.error("[arsip] Folder arsip tidak bisa dibuat:", err.message); }

// Penangkap error terakhir: selalu balas JSON (tanpa ini Express membalas HTML dan booth hanya bisa menampilkan pesan umum).
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  console.error(`[error] ${req.method} ${req.originalUrl.split("?")[0]} -> ${status} ${err.type || ""} ${err.message}`);
  const msg = err.type === "entity.too.large" ? "Data sesi terlalu besar untuk diterima server (cek resolusi kamera)." : status >= 500 ? "Terjadi kesalahan di server booth." : err.message;
  res.status(status).json({ error: msg });
});


// Windows CMD: klik / blok teks di jendela (QuickEdit) MEMBEKUKAN proses Node sampai ditekan Enter -> backend "tersendat" bermenit-menit
// dan render hasil ikut menggantung. Matikan QuickEdit untuk console ini (best-effort; tidak berlaku di exe tanpa jendela CMD).
function disableConsoleQuickEdit() {
  if (process.platform !== "win32" || !process.stdin.isTTY || process.env.POPSNAP_KEEP_QUICKEDIT === "1") return;
  try {
    const ps = "Add-Type -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern IntPtr GetStdHandle(int h); [DllImport(\"kernel32.dll\")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport(\"kernel32.dll\")] public static extern bool SetConsoleMode(IntPtr h, uint m);' -Name K -Namespace W; "
      + "$h=[W.K]::GetStdHandle(-10); $m=[uint32]0; if ([W.K]::GetConsoleMode($h,[ref]$m)) { $m=($m -band (-bnot 0x40)) -bor 0x80; [void][W.K]::SetConsoleMode($h,$m) }";
    const { spawn } = require("child_process");
    const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { stdio: ["inherit", "ignore", "ignore"], windowsHide: true });
    c.on("error", () => {});
  } catch { /* abaikan */ }
}

app.listen(config.port, () => {
  console.log(`POPSNAP backend jalan di http://localhost:${config.port}`);
  disableConsoleQuickEdit();
  console.log(`Alamat LAN buat QR/gambar (dites bisa diakses HP lain di WiFi sama): http://${config.publicHost}:${config.port}`);
  console.log(`Arsip foto permanen tersimpan di: ${outputDir()}`);
  if (config.publicHost === "localhost") {
    console.log("[peringatan] Gagal deteksi IP LAN otomatis — QR download kemungkinan gak bisa dibuka dari HP lain. Set PUBLIC_HOST manual di .env.");
  }
});
