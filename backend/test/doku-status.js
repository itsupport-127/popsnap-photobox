// Uji: pembacaan status DOKU qr-mpm-query (00 lunas; 05/06 batal; paidTime terisi = lunas; lainnya pending).  node test/doku-status.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http"), crypto = require("crypto");
process.env.POPSNAP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-"));
const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
let reply = {};
const srv = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.includes("access-token")) return res.end(JSON.stringify({ accessToken: "tok", expiresIn: 900 }));
    res.end(JSON.stringify(reply));
  });
}).listen(0, async () => {
  process.env.DOKU_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  const settingsStore = require("../settings");
  settingsStore.update({ payment: { qris: { provider: "doku", doku: { clientId: "c", secretKey: "s", privateKey, merchantId: "m", terminalId: "t" } } } });
  const doku = require("../doku");
  assert(doku.configured());
  const q = async (r) => { reply = r; return doku.queryStatus({ orderNo: "PB-1", referenceNo: "R1" }); };
  assert.strictEqual(await q({ latestTransactionStatus: "00" }), "paid");
  assert.strictEqual(await q({ latestTransactionStatus: "03" }), "pending");
  assert.strictEqual(await q({ latestTransactionStatus: "05" }), "expired");
  assert.strictEqual(await q({ latestTransactionStatus: "06", paidTime: "2026-11-30T01:00:00+07:00" }), "expired", "batal/gagal tidak dianggap lunas walau ada paidTime");
  assert.strictEqual(await q({ latestTransactionStatus: "99", paidTime: "2026-11-30T01:00:00+07:00" }), "paid", "kode tak dikenal + paidTime = lunas");
  assert.strictEqual(await q({ latestTransactionStatus: "03", paidTime: "" }), "pending", "paidTime kosong tidak dihitung");
  assert.strictEqual(await q({}), "pending");
  console.log("ok  status DOKU dibaca benar (00, 05/06, paidTime, pending)");
  srv.close(); process.exit(0);
});
