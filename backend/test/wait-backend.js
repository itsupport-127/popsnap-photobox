// Uji waitForBackend (electron/main.js): menunggu sampai backend menjawab, berhenti saat keluar, menyerah setelah batas waktu.
//   node test/wait-backend.js
const fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
const src = fs.readFileSync(path.join(__dirname, "..", "..", "electron", "main.js"), "utf8");
const m = /\/\/ <waitForBackend>([\s\S]*?)\/\/ <\/waitForBackend>/.exec(src);
assert(m, "penanda <waitForBackend> tidak ditemukan di electron/main.js");
const waitForBackend = new Function(`${m[1]}; return waitForBackend;`)();

(async () => {
  const port = 5100 + Math.floor(Math.random() * 400), url = `http://127.0.0.1:${port}/x`;
  // 1) backend baru nyala setelah ~1,2 dtk: harus menunggu, lalu siap
  let srv;
  setTimeout(() => { srv = http.createServer((q, r) => { r.statusCode = 200; r.end("{}"); }).listen(port, "127.0.0.1"); }, 1200);
  const t0 = Date.now();
  const r1 = await waitForBackend({ url, maxMs: 10000, intervalMs: 100 });
  assert.strictEqual(r1.ready, true, "harus siap"); assert(Date.now() - t0 >= 1000, "tidak boleh langsung lolos sebelum backend nyala");
  srv.close();
  // 2) tidak pernah nyala: menyerah setelah maxMs (tidak menggantung)
  const t1 = Date.now();
  const r2 = await waitForBackend({ url: `http://127.0.0.1:${port + 1}/x`, maxMs: 700, intervalMs: 100 });
  assert.strictEqual(r2.ready, false); assert(Date.now() - t1 < 2500, "harus berhenti sekitar maxMs");
  // 3) aplikasi ditutup saat menunggu: berhenti segera
  let stop = false; setTimeout(() => (stop = true), 300);
  const r3 = await waitForBackend({ url: `http://127.0.0.1:${port + 1}/x`, maxMs: 10000, intervalMs: 100, shouldStop: () => stop });
  assert.strictEqual(r3.stopped, true);
  // 4) backend menjawab tapi error (500): belum dianggap siap
  const bad = http.createServer((q, r) => { r.statusCode = 500; r.end(); }).listen(port + 2, "127.0.0.1");
  const r4 = await waitForBackend({ url: `http://127.0.0.1:${port + 2}/x`, maxMs: 500, intervalMs: 100 });
  assert.strictEqual(r4.ready, false); bad.close();
  console.log("ok  wait-backend: menunggu sampai siap, menyerah setelah batas, berhenti saat aplikasi ditutup, 500 = belum siap");
})().catch((e) => { console.error("GAGAL", e.message); process.exit(1); });
