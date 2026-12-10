// Uji ADD PRINT lepas dari mode pembayaran sesi: cara bayar cetak (qris | cash | both), tunai dikonfirmasi PIN kasir.
//   node test/print-cash.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-cash-")); process.env.POPSNAP_DATA = DATA;

(async () => {
  const settings = require("../settings"), db = require("../db");
  // Mode pembayaran SESI sengaja "voucher": dulu ini membuat Add Print berbayar gagal ("QRIS tidak aktif").
  settings.update({ payment: { mode: "voucher", qris: { simulate: true } }, printing: { enabled: true, showButton: true, price: 5000, copies: 5, payMethod: "cash", limit: { enabled: true, perEvent: 5000, perSession: 4 } } });
  db.close?.();
  const PORT = 4900 + Math.floor(Math.random() * 90), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  const j = async (u, body) => { const r = await fetch(B + u, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const done = (c) => { srv.kill(); process.exit(c); };
  let TOKEN = "";
  const upd = async (patch) => { const r = await fetch(B + "/api/settings", { method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + TOKEN }, body: JSON.stringify(patch) }); assert.strictEqual(r.status, 200, "ubah pengaturan: " + r.status + " " + (await r.text()).slice(0, 200)); };
  const tx = (id) => { const d = new (require("node:sqlite").DatabaseSync)(path.join(DATA, "db", "popsnap.db")); const r = d.prepare("SELECT method, mode, amount, status, print_copies, print_amount, session_id, is_test FROM tx_log WHERE order_no = ?").get(id); d.close(); return r; };
  try {
    TOKEN = (await (await fetch(B + "/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin1", password: "Rahasia123!", storeName: "Tes" }) })).json()).token;
    assert(TOKEN, "setup admin gagal");
    // 1) belum ada PIN kasir (instalasi baru punya PIN bawaan, jadi dihapus dulu): tunai tidak bisa dikonfirmasi
    await upd({ general: { security: { clearPin: true } } });
    let p = await j("/api/print/cash", { copies: 2, sessionId: "S1", pin: "1234" }); assert.strictEqual(p.status, 409, "tanpa PIN terpasang -> 409: " + JSON.stringify(p.body));
    await upd({ general: { security: { pin: "4321" } } });
    // 2) PIN salah ditolak & tidak mencatat transaksi; PIN benar mencatat tunai lunas
    p = await j("/api/print/cash", { copies: 2, sessionId: "S1", pin: "0000" }); assert.strictEqual(p.status, 401);
    p = await j("/api/print/cash", { copies: 2, sessionId: "S1", nominal: 1, pin: "4321" });
    assert(p.status === 200 && p.body.ok && p.body.amount === 10000 && p.body.copies === 2, JSON.stringify(p.body)); // harga dari server
    assert.deepStrictEqual({ ...tx(p.body.orderId) }, { method: "cash", mode: "addprint", amount: 10000, status: "paid", print_copies: 2, print_amount: 10000, session_id: "S1", is_test: 0 });
    // 3) batas jumlah: > sisa jatah per sesi (4 - 0) ditolak
    p = await j("/api/print/cash", { copies: 9, sessionId: "S1", pin: "4321" }); assert.strictEqual(p.status, 400, JSON.stringify(p.body));
    // 4) Add Print QRIS saat cara bayar = tunai: ditolak
    p = await j("/api/payment/qris", { kind: "print", copies: 1, sessionId: "S1" }); assert.strictEqual(p.status, 403, "payMethod cash -> QRIS cetak ditolak: " + JSON.stringify(p.body));
    // 5) cara bayar = qris: QRIS cetak jalan walau mode SESI = voucher; tunai ditolak
    await upd({ printing: { payMethod: "qris" } });
    p = await j("/api/payment/qris", { kind: "print", copies: 2, sessionId: "S1" }); assert(p.status === 200 && p.body.amount === 10000, "QRIS cetak di mode sesi voucher: " + p.status + " " + JSON.stringify(p.body));
    p = await j("/api/print/cash", { copies: 1, sessionId: "S1", pin: "4321" }); assert.strictEqual(p.status, 403);
    // 6) both: dua-duanya boleh
    await upd({ printing: { payMethod: "both" } });
    assert.strictEqual((await j("/api/payment/qris", { kind: "print", copies: 1, sessionId: "S1" })).status, 200);
    assert.strictEqual((await j("/api/print/cash", { copies: 1, sessionId: "S1", pin: "4321" })).status, 200);
    // 7) harga 0 (gratis): tunai tidak relevan; fitur nonaktif ditolak
    await upd({ printing: { price: 0 } });
    assert.strictEqual((await j("/api/print/cash", { copies: 1, sessionId: "S1", pin: "4321" })).status, 400);
    await upd({ printing: { price: 5000, enabled: false } });
    assert.strictEqual((await j("/api/print/cash", { copies: 1, sessionId: "S1", pin: "4321" })).status, 403);
    // 8) nilai payMethod ngawur diabaikan (tetap nilai sebelumnya)
    await upd({ printing: { enabled: true, payMethod: "bitcoin" } });
    assert.strictEqual((await j("/api/print/cash", { copies: 1, sessionId: "S1", pin: "4321" })).status, 200, "payMethod tetap both");
    // 9) percobaan PIN salah berulang dikunci 1 menit
    for (let i = 0; i < 5; i++) await j("/api/print/cash", { copies: 1, sessionId: "S9", pin: "9999" });
    assert.strictEqual((await j("/api/print/cash", { copies: 1, sessionId: "S9", pin: "4321" })).status, 429);
    console.log("ok  print-cash: tunai+PIN, QRIS cetak lepas dari mode sesi, payMethod qris/cash/both, batas, kunci PIN");
    done(0);
  } catch (e) { console.error("GAGAL:", e.message, "\n", log.split("\n").slice(-6).join("\n")); done(1); }
})();
