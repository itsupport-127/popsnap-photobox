// Uji: transaksi QRIS "Menunggu" / "Kedaluwarsa" ikut terkirim ke kasir (kasir yang memutuskan: hanya "paid" dihitung pendapatan).
//   node test/qris-pending.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
process.env.POPSNAP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-"));
const settingsStore = require("../settings");
const cloud = require("../cloudSync");
const db = require("../db");

(async () => {
  const got = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const j = JSON.parse(b || "{}"); got.push(...(j.transactions || []));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ results: (j.transactions || []).map((t) => ({ order_no: t.order_no, ok: true })) }));
    });
  }).listen(0);
  await new Promise((r) => srv.on("listening", r));
  settingsStore.update({ payment: { cloud: { enabled: true, url: `http://127.0.0.1:${srv.address().port}`, token: "tkn", studioCode: "S" } } });

  const no = cloud.create({ method: "qris", templateId: null, amount: 15000, status: "pending", isTest: false });
  assert.strictEqual(cloud.status().pending, 1, "QRIS menunggu masuk antrean kirim");
  let r = await cloud.pushPending({ force: true });
  assert(r.ok && r.sent === 1, JSON.stringify(r));
  assert.deepStrictEqual(got.map((t) => [t.order_no, t.status, t.paid_at]), [[no, "pending", null]], "terkirim sebagai pending tanpa paid_at");
  assert.strictEqual(cloud.status().pending, 0);

  // pending -> lunas: terkirim lagi sebagai paid
  cloud.setStatus(no, "paid"); got.length = 0;
  assert.strictEqual(cloud.status().pending, 1, "perubahan status masuk antrean lagi");
  await cloud.pushPending({ force: true });
  assert.strictEqual(got[0].status, "paid"); assert(got[0].paid_at);

  // kedaluwarsa juga terkirim; lunas tidak mundur
  const no2 = cloud.create({ method: "qris", amount: 1000, status: "pending", isTest: true });
  cloud.setStatus(no2, "expired"); cloud.setStatus(no, "expired"); got.length = 0;
  await cloud.pushPending({ force: true });
  const by = Object.fromEntries(got.map((t) => [t.order_no, t]));
  assert.strictEqual(by[no2].status, "expired"); assert.strictEqual(by[no2].is_test, true);
  assert(!by[no], "yang sudah lunas tidak mundur menjadi expired");

  // kandidat pelunasan: hanya QRIS pending yang lebih tua dari batas
  const old = cloud.create({ method: "qris", amount: 1000, status: "pending" });
  db.prepare("UPDATE tx_log SET created_at = ? WHERE order_no = ?").run(new Date(Date.now() - 30 * 60000).toISOString(), old);
  const fresh = cloud.create({ method: "qris", amount: 1000, status: "pending" });
  const stale = cloud.stalePendingQris(2).map((x) => x.order_no);
  assert(stale.includes(old) && !stale.includes(fresh), "hanya yang sudah lewat batas umur");
  // pengaman: yang kedaluwarsa dalam 24 jam dicek ulang, dan expired -> paid diizinkan (paid -> expired tidak)
  const exp1 = cloud.create({ method: "qris", amount: 1000, status: "pending" }); cloud.setStatus(exp1, "expired");
  const exp2 = cloud.create({ method: "qris", amount: 1000, status: "pending" }); cloud.setStatus(exp2, "expired");
  db.prepare("UPDATE tx_log SET created_at = ? WHERE order_no = ?").run(new Date(Date.now() - 30 * 3600000).toISOString(), exp2);
  const re = cloud.recentExpiredQris(24).map((x) => x.order_no);
  assert(re.includes(exp1) && !re.includes(exp2) && !re.includes(old), "hanya kedaluwarsa < 24 jam");
  cloud.setStatus(exp1, "paid");
  assert.strictEqual(db.prepare("SELECT status FROM tx_log WHERE order_no = ?").get(exp1).status, "paid", "expired bisa diperbaiki jadi lunas");
  assert(!cloud.recentExpiredQris(24).map((x) => x.order_no).includes(exp1), "sesudah lunas tidak dicek lagi");
  console.log("ok  QRIS menunggu / kedaluwarsa terkirim ke kasir, status naik tanpa mundur, kandidat pelunasan benar");
  srv.close(); process.exit(0);
})().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
