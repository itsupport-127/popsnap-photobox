// Uji: ekspor / impor banyak sesi (ZIP).   node test/archive-transfer.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn, execSync } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-arc-")); process.env.POPSNAP_DATA = DATA;
const OUT = path.join(DATA, "output"); process.env.OUTPUT_DIR = OUT;
const mk = (d, id, files) => { for (const [f, c] of Object.entries(files)) { const p = path.join(OUT, d, id, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); const old = new Date(Date.now() - 3600e3); fs.utimesSync(p, old, old); } };
mk("2026-03-01", "S-A", { "final.png": "PNG-A", "session.gif": "GIF89a-a", "video.mp4": "MP4-A", "raw/shot-1.jpg": "R1", "raw/shot-2.jpg": "R2", "popsnap-share.json": "{}", "tangkapan/foto-1.jpg": "T" });
mk("2026-03-02", "S-B", { "final.png": "PNG-B", "print.jpg": "JPG-B" });
mk("2026-03-05", "S-C", { "final.png": "PNG-C" });
mk("2026-03-05", "TEST-1", { "final.png": "X" });
(async () => {
  const PORT = 5200 + Math.floor(Math.random() * 100), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "pipe"] }); let LOG = ""; srv.stdout.on("data", (d) => (LOG += d));
  const j = async (u, body, tok, method) => { const r = await fetch(B + u, { method: method || (body ? "POST" : "GET"), headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); let b = null; try { b = await r.clone().json(); } catch { /* */ } return { status: r.status, body: b, res: r }; };
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  try {
    assert.strictEqual((await j("/api/archive/list")).status, 401, "butuh login");
    const tok = (await j("/api/auth/setup", { username: "admin", password: "Passw0rd!x1", storeName: "T" })).body.token;
    const all = (await j("/api/archive/list", null, tok)).body.sessions; assert.deepStrictEqual(all.map((s) => s.id).sort(), ["S-A", "S-B", "S-C"], "TEST- tidak ikut");
    assert.deepStrictEqual((await j("/api/archive/list?from=2026-03-02&to=2026-03-04", null, tok)).body.sessions.map((s) => s.id), ["S-B"], "rentang tanggal");
    assert.strictEqual((await j("/api/archive/list?date=2026-03-01", null, tok)).body.sessions[0].raw, 2);
    assert.strictEqual((await j("/api/archive/export/prepare", { sessions: [] }, tok)).status, 400);
    assert.strictEqual((await j("/api/archive/export/prepare", { sessions: [{ date: "../x", id: "S-A" }, { date: "2026-03-01", id: "../S-A" }] }, tok)).status, 404, "id/tanggal berbahaya diabaikan");
    const pr = await j("/api/archive/export/prepare", { sessions: [{ date: "2026-03-01", id: "S-A" }, { date: "2026-03-02", id: "S-B" }], include: { result: true, raw: true } }, tok);
    assert.strictEqual(pr.status, 200); assert.strictEqual(pr.body.sessions, 2); assert.strictEqual(pr.body.files, 8, "final,gif,mp4,share,raw1,raw2 + final,print");
    const dl = await fetch(B + "/api/archive/export/download?token=" + pr.body.token); assert.strictEqual(dl.status, 200);
    const zp = path.join(DATA, "e.zip"); fs.writeFileSync(zp, Buffer.from(await dl.arrayBuffer()));
    assert.strictEqual((await fetch(B + "/api/archive/export/download?token=" + pr.body.token)).status, 410, "token sekali pakai");
    const names = execSync(`unzip -Z1 "${zp}"`).toString().split("\n").filter(Boolean).sort();
    assert.ok(names.includes("2026-03-01/S-A/final.png") && names.includes("2026-03-01/S-A/raw/shot-2.jpg") && names.includes("_daftar.csv") && !names.some((n) => n.includes("tangkapan")), names.join(","));
    execSync(`unzip -tq "${zp}"`);
    // ekspor tetap jadi walau ada file hilang / baru ditulis: dilewati + dicatat di _dilewati.txt
    mk("2026-03-05", "S-SKIP", { "final.png": "F", "print.jpg": "P", "session.gif": "G" });
    const ps = await j("/api/archive/export/prepare", { sessions: [{ date: "2026-03-05", id: "S-SKIP" }] }, tok); assert.strictEqual(ps.body.files, 3);
    fs.rmSync(path.join(OUT, "2026-03-05", "S-SKIP", "print.jpg")); // hilang setelah prepare
    fs.writeFileSync(path.join(OUT, "2026-03-05", "S-SKIP", "session.gif"), "G2"); // baru ditulis (mtime sekarang)
    const dls = await fetch(B + "/api/archive/export/download?token=" + ps.body.token); assert.strictEqual(dls.status, 200);
    const zs = path.join(DATA, "skip.zip"); fs.writeFileSync(zs, Buffer.from(await dls.arrayBuffer()));
    execSync(`unzip -tq "${zs}"`);
    const ns = execSync(`unzip -Z1 "${zs}"`).toString().split("\n").filter(Boolean);
    assert.ok(ns.includes("2026-03-05/S-SKIP/final.png") && !ns.includes("2026-03-05/S-SKIP/print.jpg") && !ns.includes("2026-03-05/S-SKIP/session.gif") && ns.includes("_dilewati.txt"), ns.join(","));
    const rep = execSync(`unzip -p "${zs}" _dilewati.txt`).toString(); assert.ok(rep.includes("print.jpg") && rep.includes("session.gif"), rep);
    fs.rmSync(path.join(OUT, "2026-03-05"), { recursive: true });
    // hapus sesi pilihan: dryRun dulu, lalu hapus; sesi aktif (baru) dilewati; folder tanggal kosong ikut hilang
    mk("2026-03-06", "S-DEL1", { "final.png": "FFFF", "raw/shot-1.jpg": "RR" }); mk("2026-03-06", "S-DEL2", { "final.png": "F" });
    const oldT = new Date(Date.now() - 3600e3); for (const d of ["S-DEL1", "S-DEL1/raw", "S-DEL2"]) fs.utimesSync(path.join(OUT, "2026-03-06", d), oldT, oldT); // folder ikut "lama" (mtime folder berubah saat file dibuat)
    fs.writeFileSync(path.join(OUT, "2026-03-06", "S-DEL2", "final.png"), "F2"); // sesi ini baru diubah -> dianggap aktif
    const dsel = [{ date: "2026-03-06", id: "S-DEL1" }, { date: "2026-03-06", id: "S-DEL2" }, { date: "2026-03-06", id: "S-NONE" }, { date: "../x", id: "S-DEL1" }];
    const d0 = await j("/api/archive/delete", { sessions: dsel }, tok); assert.strictEqual(d0.body.dryRun, true); assert.strictEqual(d0.body.sessions, 1); assert.strictEqual(d0.body.active, 1); assert.strictEqual(d0.body.missing, 2); assert.strictEqual(d0.body.bytes, 6);
    assert.ok(fs.existsSync(path.join(OUT, "2026-03-06", "S-DEL1", "final.png")), "dryRun tidak menghapus");
    const { DatabaseSync } = require("node:sqlite"); const gdb = new DatabaseSync(path.join(require("./../config").dataDir, "db", "popsnap.db"));
    gdb.prepare("INSERT OR REPLACE INTO gallery_sync (session_id, token, mode, state, attempts, last_error, created_at) VALUES ('S-DEL1','tok1','photo','active',5,'gagal',?)").run(Date.now());
    gdb.prepare("INSERT OR REPLACE INTO gallery_sync (session_id, token, mode, state, attempts, last_error, created_at) VALUES ('S-DEL2','tok2','photo','active',5,'gagal',?)").run(Date.now());
    const d1 = await j("/api/archive/delete", { sessions: dsel, confirm: true }, tok); assert.strictEqual(d1.body.sessions, 1);
    assert.strictEqual(gdb.prepare("SELECT state FROM gallery_sync WHERE session_id='S-DEL1'").get().state, "done", "antrean galeri sesi terhapus dihentikan");
    assert.strictEqual(gdb.prepare("SELECT state FROM gallery_sync WHERE session_id='S-DEL2'").get().state, "active", "sesi yang tidak terhapus tetap antre"); gdb.close();
    assert.ok(!fs.existsSync(path.join(OUT, "2026-03-06", "S-DEL1")) && fs.existsSync(path.join(OUT, "2026-03-06", "S-DEL2")), "yang aktif tetap ada");
    fs.rmSync(path.join(OUT, "2026-03-06"), { recursive: true });
    assert.strictEqual((await j("/api/archive/delete", { sessions: [] }, tok)).status, 400);
    // impor ke arsip KOSONG (hapus dulu) lalu impor lagi (tidak menimpa)
    fs.rmSync(path.join(OUT, "2026-03-01"), { recursive: true }); fs.rmSync(path.join(OUT, "2026-03-02"), { recursive: true });
    const imp = async (file) => { const fd = new FormData(); fd.append("file", new Blob([fs.readFileSync(file)]), "x.zip"); const r = await fetch(B + "/api/archive/import", { method: "POST", headers: { Authorization: "Bearer " + tok }, body: fd }); return { status: r.status, body: await r.json() }; };
    const r1 = await imp(zp); assert.strictEqual(r1.status, 200, JSON.stringify(r1.body)); assert.strictEqual(r1.body.files, 8); assert.strictEqual(r1.body.sessions, 2);
    assert.strictEqual(fs.readFileSync(path.join(OUT, "2026-03-01", "S-A", "raw", "shot-2.jpg"), "utf8"), "R2");
    const r2 = await imp(zp); assert.strictEqual(r2.body.files, 0); assert.strictEqual(r2.body.skippedExisting, 8, "tidak menimpa");
    // ZIP jahat: jalur ../ dan nama tak dikenal diabaikan
    const ev = path.join(DATA, "evil"); fs.mkdirSync(path.join(ev, "2026-03-09", "S-Z"), { recursive: true });
    fs.writeFileSync(path.join(ev, "2026-03-09", "S-Z", "final.png"), "OK"); fs.writeFileSync(path.join(ev, "2026-03-09", "S-Z", "evil.exe"), "X"); fs.writeFileSync(path.join(ev, "x.txt"), "x");
    execSync(`cd "${ev}" && python3 - <<'PY'
import zipfile
z = zipfile.ZipFile("../evil.zip", "w")
z.write("2026-03-09/S-Z/final.png"); z.write("2026-03-09/S-Z/evil.exe")
z.writestr("../../escape.txt", "x"); z.writestr("2026-03-09/../../escape2.png", "x"); z.writestr("2026-03-09/S-Z/raw/../../../up.png", "x"); z.writestr("Folder/2026-03-10/S-W/final.png", "W")
z.close()
PY`);
    const r3 = await imp(path.join(DATA, "evil.zip")); assert.strictEqual(r3.status, 200, JSON.stringify(r3.body));
    assert.deepStrictEqual([r3.body.files, r3.body.sessions], [2, 2], JSON.stringify(r3.body));
    assert.ok(fs.existsSync(path.join(OUT, "2026-03-10", "S-W", "final.png")), "satu folder pembungkus diizinkan");
    assert.ok(!fs.existsSync(path.join(OUT, "2026-03-09", "S-Z", "evil.exe")) && !fs.existsSync(path.join(DATA, "escape.txt")) && !fs.existsSync(path.join(OUT, "escape2.png")));
    assert.strictEqual((await imp(path.join(DATA, "e.zip").replace("e.zip", "x.txt").replace("x.txt", "evil/x.txt"))).status, 400, "bukan ZIP ditolak");
    console.log("ok  archive-transfer: daftar/filter, ekspor ZIP, impor tanpa menimpa, ZIP jahat diabaikan");
    srv.kill(); process.exit(0);
  } catch (e) { console.error("GAGAL", e, LOG.slice(-1500)); srv.kill(); process.exit(1); }
})();
