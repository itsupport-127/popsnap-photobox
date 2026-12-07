// Kamera putus tanpa pesan ERROR (log CCM 6 Des): ensure() harus mengirim CONNECT lagi, dan menghormati batas waktu singkat (status).
const assert = require("assert");
const { NativeBridge } = require("../nativeBridge");
(async () => {
  const b = Object.create(NativeBridge.prototype);
  const sent = [];
  Object.assign(b, { proc: {}, ready: true, connected: false, error: "", log() {} });
  b.start = () => ""; b.send = (c) => { sent.push(c); if (sent.length >= 2) b.connected = true; };
  await b.ensure("x"); // tersambung setelah CONNECT kedua
  assert(sent.length >= 2 && sent.every((c) => c === "CONNECT"), "CONNECT diulang walau tanpa ERROR");
  const c = Object.create(NativeBridge.prototype);
  Object.assign(c, { proc: {}, ready: true, connected: false, error: "", log() {} });
  c.start = () => ""; c.send = () => {};
  const t0 = Date.now();
  await assert.rejects(c.ensure("x", undefined, 1000), /belum tersambung/);
  assert(Date.now() - t0 < 2500, "batas waktu singkat dihormati");
  console.log("ok  native-reconnect: CONNECT diulang tanpa ERROR; status tidak menahan 12 dtk");
})().catch((e) => { console.error(e); process.exit(1); });
