// Uji cari foto lewat kode unduh untuk tombol Cetak di layar awal.  node test/print-lookup.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-lk-")); process.env.POPSNAP_DATA = DATA;
const db = require("../db"), S = require("../settings");
S.update({ printing: { enabled: true, showButton: true, startButton: true } });
db.prepare("INSERT INTO sessions (id, final_image_path, mode, share_token, expires_at) VALUES ('s-lk-1', '/uploads/x.png', 'photo', 'K7M2QX9ABC', ?)").run(new Date(Date.now() + 864e5).toISOString());
db.prepare("INSERT INTO sessions (id, final_image_path, mode, share_token, expires_at) VALUES ('s-lk-2', '/uploads/y.png', 'photo', 'ABCDEFGHJK', ?)").run(new Date(Date.now() - 864e5).toISOString());
// arsip folder output: sesi sudah tidak ada di database, tapi final.png + popsnap-share.json masih ada
const OUT = path.join(DATA, "out"); const ds = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const mkArc = (date, id, token) => { const f = path.join(OUT, date, id); fs.mkdirSync(f, { recursive: true }); fs.writeFileSync(path.join(f, "final.png"), "PNGDATA"); fs.writeFileSync(path.join(f, "popsnap-share.json"), JSON.stringify({ token, mode: "photo" })); };
mkArc(ds(new Date()), "arc-new", "ARCNEWCDEF");
mkArc(ds(new Date(Date.now() - 30 * 864e5)), "arc-old", "QRSTUVWXYZ");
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
    // folder output: batas 7 hari -> arsip baru bisa dicetak, arsip 30 hari lalu tidak
    r = await post({ code: "ARCNEWCDEF" });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.sessionId, "arc-new"); assert(/archive-image/.test(r.body.imagePath));
    let im = await fetch(B + r.body.imagePath); assert.strictEqual(im.status, 200); assert.strictEqual(await im.text(), "PNGDATA");
    assert.strictEqual((await post({ code: "QRSTUVWXYZ" })).status, 404, "arsip lewat batas hari ditolak");
    assert.strictEqual((await fetch(B + "/api/print/archive-image?code=QRSTUVWXYZ")).status, 404);
    for (let i = 0; i < 8; i++) await post({ code: "ZZZZZZZZZZ" });
    assert.strictEqual((await post({ code: "K7M2QX9ABC" })).status, 429, "dibatasi setelah banyak kode salah");
    console.log("ok  print-lookup (dibatasi hari)");
    srv.kill(); await new Promise((r) => setTimeout(r, 500));
    // mode "selama file masih ada": arsip lama juga bisa
    require("child_process").execFileSync(process.execPath, ["-e", `require(${JSON.stringify(path.join(__dirname, "..", "settings"))}).update({ printing: { lookupMode: "forever" } })`], { env: process.env, stdio: "ignore" });
    const srv2 = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT + 1), OUTPUT_DIR: OUT, POPSNAP_LIBRARY: path.join(DATA, "lib") }, stdio: "ignore" });
    const B2 = `http://127.0.0.1:${PORT + 1}`;
    for (let i = 0; i < 60; i++) { try { await fetch(B2 + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
    const rr = await fetch(B2 + "/api/print/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "QRSTUVWXYZ" }) });
    srv2.kill(); assert.strictEqual(rr.status, 200, "mode selamanya: arsip lama bisa dicetak");
    console.log("ok  print-lookup (selama file ada)");
    done(0);
  } catch (e) { console.error("GAGAL:", e.message); done(1); }
})();
