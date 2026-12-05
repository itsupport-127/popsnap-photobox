// Uji PIN khusus menu Pembayaran: kunci dijaga SERVER (423 tanpa token), batas percobaan, ganti/hapus PIN, token per akun.
//   node test/payment-pin.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-")); process.env.POPSNAP_DATA = DATA;
(async () => {
  const PORT = 4900 + Math.floor(Math.random() * 90), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const done = (c) => { srv.kill(); process.exit(c); };
  try {
    const setup = await (await fetch(B + "/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin1", password: "Rahasia123!", storeName: "T" }) })).json();
    const H = (extra = {}) => ({ "Content-Type": "application/json", Authorization: "Bearer " + setup.token, ...extra });
    const call = (m, p, body, extra) => fetch(B + p, { method: m, headers: H(extra), body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

    // 1. belum ada PIN: semuanya terbuka seperti biasa
    let r = await call("GET", "/api/payment-pin/status"); assert.deepStrictEqual([r.body.set, r.body.unlocked], [false, true]);
    r = await call("PUT", "/api/settings/payment-mode", { mode: "none" }); assert.strictEqual(r.status, 200, "tanpa PIN: boleh ganti mode");
    await call("PUT", "/api/settings/payment-mode", { mode: "voucher" });
    // 2. buat PIN (validasi panjang)
    assert.strictEqual((await call("POST", "/api/payment-pin/set", { pin: "123" })).status, 400);
    assert.strictEqual((await call("POST", "/api/payment-pin/set", { pin: "pinku-123" })).status, 200);
    r = await call("GET", "/api/payment-pin/status"); assert.deepStrictEqual([r.body.set, r.body.unlocked], [true, false]);
    // 3. terkunci: perubahan ditolak di server (423) tanpa token
    r = await call("PUT", "/api/settings/payment-mode", { mode: "none" }); assert.strictEqual(r.status, 423); assert.strictEqual(r.body.locked, true);
    r = await call("PUT", "/api/settings", { payment: { qris: { simulate: true } } }); assert.strictEqual(r.status, 423);
    r = await call("POST", "/api/settings/pos-api-key/regenerate", {}); assert.strictEqual(r.status, 423);
    r = await call("GET", "/api/settings"); assert.strictEqual(r.status, 200); assert.strictEqual(r.body.payment.pos.apiKey, "", "API key kasir tidak dikirim saat terkunci");
    assert.strictEqual(r.body.general.security.payPinSet, true); assert(!JSON.stringify(r.body).includes("payPinHash"), "hash PIN tidak boleh keluar");
    // pengaturan non-pembayaran tetap bisa diubah saat terkunci
    r = await call("PUT", "/api/settings", { session: { totalShots: 4 } }); assert.strictEqual(r.status, 200);
    // PIN Pembayaran tidak bisa diubah lewat PUT /api/settings (bypass)
    await call("PUT", "/api/settings", { general: { security: { clearPayPin: true } } });
    assert.strictEqual((await call("GET", "/api/payment-pin/status")).body.set, true, "tidak boleh dihapus lewat pengaturan umum");
    // 4. PIN salah -> ditolak, lalu dibatasi 5x
    for (let i = 0; i < 5; i++) assert.strictEqual((await call("POST", "/api/payment-pin/verify", { pin: "salah" })).status, 403);
    assert.strictEqual((await call("POST", "/api/payment-pin/verify", { pin: "pinku-123" })).status, 429, "setelah 5x salah: ditahan walau PIN benar");
    // (reset percobaan: mulai server baru dengan data sama)
    srv.kill(); await new Promise((r) => setTimeout(r, 500));
    const srv2 = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
    for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
    const done2 = (c) => { srv2.kill(); process.exit(c); };
    try {
      const login = await (await fetch(B + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin1", password: "Rahasia123!" }) })).json();
      setup.token = login.token;
      // 5. PIN benar -> token; dengan token perubahan lolos; token milik sesi/akun sama
      r = await call("POST", "/api/payment-pin/verify", { pin: "pinku-123" }); assert.strictEqual(r.status, 200); assert(r.body.token && r.body.expiresInSec > 0);
      const U = { "X-Payment-Unlock": r.body.token };
      assert.strictEqual((await call("GET", "/api/payment-pin/status", undefined, U)).body.unlocked, true);
      assert.strictEqual((await call("PUT", "/api/settings/payment-mode", { mode: "none" }, U)).status, 200);
      assert.strictEqual((await call("PUT", "/api/settings/payment-mode", { mode: "voucher" }, { "X-Payment-Unlock": "tokenpalsu" })).status, 423, "token palsu ditolak");
      r = await call("GET", "/api/settings", undefined, U); assert(r.body.payment.pos.apiKey.length > 8, "terbuka: API key tampil");
      // 6. ganti PIN: wajib PIN lama; token lama hangus
      assert.strictEqual((await call("POST", "/api/payment-pin/set", { pin: "baru-4567", current: "keliru" })).status, 403);
      assert.strictEqual((await call("POST", "/api/payment-pin/set", { pin: "baru-4567", current: "pinku-123" })).status, 200);
      assert.strictEqual((await call("PUT", "/api/settings/payment-mode", { mode: "voucher" }, U)).status, 423, "token lama hangus setelah PIN diganti");
      r = await call("POST", "/api/payment-pin/verify", { pin: "baru-4567" }); assert.strictEqual(r.status, 200);
      const U2 = { "X-Payment-Unlock": r.body.token };
      // kunci manual
      await call("POST", "/api/payment-pin/lock", {}, U2);
      assert.strictEqual((await call("PUT", "/api/settings/payment-mode", { mode: "voucher" }, U2)).status, 423, "setelah dikunci manual");
      // 7. hapus PIN: wajib PIN yang benar, lalu terbuka lagi
      assert.strictEqual((await call("POST", "/api/payment-pin/clear", { current: "x" })).status, 403);
      assert.strictEqual((await call("POST", "/api/payment-pin/clear", { current: "baru-4567" })).status, 200);
      assert.strictEqual((await call("PUT", "/api/settings/payment-mode", { mode: "voucher" })).status, 200);
      // 7b. Lupa PIN: buat PIN lagi, reset dengan password AKUN (bukan PIN). Salah -> 403 (bukan 401), benar -> PIN hilang + kunci batal + tercatat
      assert.strictEqual((await call("POST", "/api/payment-pin/set", { pin: "lupa-1234" })).status, 200);
      assert.strictEqual((await call("POST", "/api/payment-pin/reset", { password: "salah-banget" })).status, 403, "password salah ditolak");
      assert.strictEqual((await call("POST", "/api/payment-pin/reset", { password: "lupa-1234" })).status, 403, "PIN bukan password akun");
      const rs = await call("POST", "/api/payment-pin/reset", { password: "Rahasia123!" });
      assert.strictEqual(rs.status, 200); assert.strictEqual(rs.body.set, false);
      assert.strictEqual((await call("GET", "/api/payment-pin/status")).body.set, false, "PIN terhapus");
      assert.strictEqual((await call("PUT", "/api/settings/payment-mode", { mode: "voucher" })).status, 200, "menu terbuka lagi");
      const acts = (await call("GET", "/api/admin/activity")).body; const al = Array.isArray(acts) ? acts : acts.items || acts.rows || [];
      assert.ok(al.some((a) => a.action === "payment_pin.reset"), "reset tercatat di Log");
      assert.ok(al.some((a) => a.action === "payment_pin.reset_failed"), "percobaan salah tercatat di Log");
      // 8. tanpa login ditolak
      assert.strictEqual((await fetch(B + "/api/payment-pin/status")).status, 401);
      console.log("ok  payment-pin: terkunci di server (423), token, batas 5x salah, ganti/hapus PIN, API key disembunyikan saat terkunci");
      done2(0);
    } catch (e) { console.error("GAGAL:", e.message, "\n", log.split("\n").slice(-6).join("\n")); done2(1); }
  } catch (e) { console.error("GAGAL:", e.message, "\n", log.split("\n").slice(-8).join("\n")); done(1); }
})();
