// Uji cari foto lewat kode unduh untuk tombol Cetak di layar awal.  node test/print-lookup.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-lk-")); process.env.POPSNAP_DATA = DATA;
const db = require("../db"), S = require("../settings");
S.update({ printing: { enabled: true, showButton: true, startButton: true } });
db.prepare("INSERT INTO sessions (id, final_image_path, mode, share_token, expires_at) VALUES ('s-lk-1', '/uploads/x.png', 'photo', 'K7M2QX9ABC', ?)").run(new Date(Date.now() + 864e5).toISOString());
db.prepare("INSERT INTO sessions (id, final_image_path, mode, share_token, expires_at) VALUES ('s-lk-2', '/uploads/y.png', 'photo', 'ABCDEFGHJK', ?)").run(new Date(Date.now() - 864e5).toISOString());
db.close?.();
(async () => {
  const PORT = 4800 + Math.floor(Math.random() * 90), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), OUTPUT_DIR: path.join(DATA, "out"), POPSNAP_LIBRARY: path.join(DATA, "lib") }, stdio: "ignore" });
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const post = (b) => fetch(B + "/api/print/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const done = (c) => { srv.kill(); process.exit(c); };
  try {
    let r = await post({ code: "k7m2 qx9a bc" }); // huruf kecil & spasi dimaklumi
    assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.sessionId, "s-lk-1"); assert.strictEqual(r.body.imagePath, "/uploads/x.png");
    assert.strictEqual((await post({ code: "ABC" })).status, 400, "kode pendek ditolak");
    assert.strictEqual((await post({ code: "ABCDEFGHJK" })).status, 404, "sesi kedaluwarsa tidak bisa dicetak");
    for (let i = 0; i < 8; i++) await post({ code: "ZZZZZZZZZZ" });
    assert.strictEqual((await post({ code: "K7M2QX9ABC" })).status, 429, "dibatasi setelah banyak kode salah");
    console.log("ok  print-lookup");
    done(0);
  } catch (e) { console.error("GAGAL:", e.message); done(1); }
})();
