// Tes: node reset-pay-pin.js menghapus HANYA PIN Pembayaran (pengaturan lain utuh) dan mencatat di Log.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { DatabaseSync } = require("node:sqlite");

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "popsnap-rpp-"));
const run = () => spawnSync(process.execPath, [path.join(__dirname, "..", "reset-pay-pin.js")], { env: { ...process.env, POPSNAP_DATA: DATA }, encoding: "utf8" });

try {
  // 1. belum ada PIN: tidak mengubah apa pun
  const r0 = run();
  assert.strictEqual(r0.status, 0, r0.stderr);
  assert.match(r0.stdout, /belum dibuat/);

  // 2. ada PIN + pengaturan lain
  const dbf = path.join(DATA, "db", "popsnap.db");
  const d = new DatabaseSync(dbf);
  d.prepare("INSERT INTO app_settings (key, value) VALUES ('main', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ general: { boothName: "Vintage", security: { payPinHash: "abc", payPinSalt: "def", pinLength: 6 } }, session: { totalShots: 6 } }));
  d.close();
  const r1 = run();
  assert.strictEqual(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /berhasil dihapus/);

  const d2 = new DatabaseSync(dbf);
  const cfg = JSON.parse(d2.prepare("SELECT value FROM app_settings WHERE key='main'").get().value);
  assert.strictEqual(cfg.general.security.payPinHash, undefined, "hash PIN hilang");
  assert.strictEqual(cfg.general.security.payPinSalt, undefined, "salt PIN hilang");
  assert.strictEqual(cfg.general.boothName, "Vintage", "pengaturan lain utuh");
  assert.strictEqual(cfg.general.security.pinLength, 6, "pengaturan keamanan lain utuh");
  assert.strictEqual(cfg.session.totalShots, 6);
  const logRow = d2.prepare("SELECT * FROM activity_log WHERE action='payment_pin.reset_cli'").get();
  assert.ok(logRow, "tercatat di Log");
  d2.close();

  // 3. dijalankan lagi: aman
  assert.match(run().stdout, /belum dibuat/);
  console.log("ok  reset-pay-pin: PIN Pembayaran dihapus lewat perintah, pengaturan lain utuh, tercatat di Log");
} finally {
  fs.rmSync(DATA, { recursive: true, force: true });
}
