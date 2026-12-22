// Uji: Sesi belum selesai (daftar + foto + buat ulang), lama simpan uploads (0 = tak terbatas), antrean cetak.   node test/sesi-belum-selesai.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-sbs-")); process.env.POPSNAP_DATA = DATA;
const OUT = path.join(DATA, "output"); process.env.OUTPUT_DIR = OUT;
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
const mk = (id, files, extra = {}) => { const d = path.join(OUT, today, id); for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); } for (const [f, c] of Object.entries(extra)) fs.writeFileSync(path.join(d, f), c); };
mk("S-HILANG", { "tangkapan/foto-1.jpg": "A", "tangkapan/foto-2.jpg": "B" }, { "sesi.json": JSON.stringify({ templateId: "tpl1" }) });
mk("S-SELESAI", { "tangkapan/foto-1.jpg": "A", "final.png": "F" });
mk("S-RAW", { "raw/shot-1.jpg": "R" });
mk("TEST-1", { "tangkapan/foto-1.jpg": "A" });
(async () => {
  const PORT = 5100 + Math.floor(Math.random() * 100), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore","pipe","pipe"] }); let LOG = ""; srv.stdout.on("data", (d) => (LOG += d)); srv.stderr.on("data", (d) => (LOG += d));
  const j = async (u, body, tok, method) => { const r = await fetch(B + u, { method: method || (body ? "POST" : "GET"), headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); let b = null; try { b = await r.clone().json(); } catch { /* */ } return { status: r.status, body: b, res: r }; };
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  try {
    assert.strictEqual((await j("/api/session/unfinished")).status, 401, "butuh login");
    const tok = (await j("/api/auth/setup", { username: "admin", password: "Passw0rd!x1", storeName: "T" })).body.token; assert(tok);
    const l = (await j("/api/session/unfinished", null, tok)).body;
    assert.deepStrictEqual(l.sessions.map((s) => s.id).sort(), ["S-HILANG", "S-RAW"], "hanya sesi tanpa final.png & bukan TEST");
    const h = l.sessions.find((s) => s.id === "S-HILANG"); assert.strictEqual(h.templateId, "tpl1"); assert.strictEqual(h.shots.length, 2);
    const ph = await j(`/api/session/unfinished/photo?date=${today}&id=S-HILANG&file=${encodeURIComponent("tangkapan/foto-2.jpg")}`, null, tok);
    assert.strictEqual(await ph.res.text(), "B");
    assert.strictEqual((await j(`/api/session/unfinished/photo?date=${today}&id=S-HILANG&file=${encodeURIComponent("../sesi.json")}`, null, tok)).status, 400, "path traversal ditolak");
    const png = "data:image/png;base64," + Buffer.from("PNGX").toString("base64");
    assert.strictEqual((await j("/api/session/rebuild", { date: today, id: "S-HILANG", image: "data:image/jpeg;base64,QQ==" }, tok)).status, 400, "harus PNG");
    const rb = await j("/api/session/rebuild", { date: today, id: "S-HILANG", templateId: "tpl1", image: png, printJpeg: "data:image/jpeg;base64," + Buffer.from("JPG").toString("base64"), gif: "data:image/gif;base64," + Buffer.from("GIF89a-x").toString("base64"), video: "data:video/mp4;base64," + Buffer.concat([Buffer.from([0,0,0,24]), Buffer.from("ftypisom"), Buffer.alloc(16)]).toString("base64") }, tok);
    assert.strictEqual(rb.status, 200, JSON.stringify(rb.body));
    assert.strictEqual(fs.readFileSync(path.join(OUT, today, "S-HILANG", "final.png"), "utf8"), "PNGX");
    assert.deepStrictEqual(rb.body.made, ["final.png", "print.jpg", "session.gif", "video.mp4"]);
    assert.strictEqual(fs.readFileSync(path.join(OUT, today, "S-HILANG", "print.jpg"), "utf8"), "JPG");
    assert.strictEqual(fs.readFileSync(path.join(OUT, today, "S-HILANG", "session.gif"), "utf8"), "GIF89a-x");
    const again = await j("/api/session/rebuild", { date: today, id: "S-HILANG", image: png }, tok);
    assert.strictEqual(again.status, 200); assert.deepStrictEqual(again.body.made, [], "tidak menimpa apa pun yang sudah ada");
    assert.strictEqual(fs.readFileSync(path.join(OUT, today, "S-HILANG", "final.png"), "utf8"), "PNGX", "final.png tidak ditimpa");
    fs.rmSync(path.join(OUT, today, "S-HILANG", "session.gif"));
    const fill = await j("/api/session/rebuild", { date: today, id: "S-HILANG", gif: "data:image/gif;base64," + Buffer.from("GIF89a-y").toString("base64") }, tok);
    assert.deepStrictEqual(fill.body.made, ["session.gif"], "melengkapi file yang hilang tanpa final.png baru");
    const f2 = await j("/api/session/rebuild", { date: today, id: "S-HILANG", gifPlain: "data:image/gif;base64," + Buffer.from("GIF89a-p").toString("base64") }, tok);
    assert.deepStrictEqual(f2.body.made, ["gifplain.gif"], "GIF polos (gaya both) disimpan sebagai gifplain.gif");
    mk("S-PNG", { "raw/shot-1.jpg": "x" });
    assert.strictEqual((await j("/api/session/rebuild", { date: today, id: "S-PNG", image: "x" }, tok)).status, 400, "sesi belum selesai tetap butuh PNG");
    assert.deepStrictEqual((await j("/api/session/unfinished", null, tok)).body.sessions.map((s) => s.id), ["S-PNG", "S-RAW"], "setelah dibuat ulang hilang dari daftar");
    // capture-backup menulis sesi.json
    const cb = await j("/api/session/capture-backup", { sessionId: "S-BARU", n: 1, photo: "data:image/jpeg;base64,QUJD", templateId: "tplZ" });
    assert.strictEqual(cb.status, 200);
    const sj = JSON.parse(fs.readFileSync(path.join(OUT, today, "S-BARU", "sesi.json"), "utf8")); assert.strictEqual(sj.templateId, "tplZ"); assert.strictEqual(sj.shots, 1);
    // klip live ke disk
    const jpg = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200 + n, 7)]);
    const fr = [jpg(1), jpg(2), jpg(3)];
    const head = Buffer.from(JSON.stringify({ fps: 10, shutterT: 5000, ts: [4000, 5000, 6000], sizes: fr.map((f) => f.length) }));
    const len = Buffer.alloc(4); len.writeUInt32BE(head.length);
    const postClip = (q, body) => fetch(B + "/api/session/clip-backup?" + q, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body });
    assert.strictEqual((await postClip("sessionId=S-BARU&n=0", Buffer.concat([len, head, ...fr]))).status, 200);
    assert.ok(fs.existsSync(path.join(OUT, today, "S-BARU", "tangkapan", "klip-0", "f-0003.jpg")));
    assert.strictEqual((await postClip("sessionId=S-BARU&n=0", Buffer.concat([len, head, fr[0]]))).status, 400, "ukuran tidak cocok");
    assert.strictEqual((await postClip("sessionId=..%2Fx&n=0", Buffer.concat([len, head, ...fr]))).status, 400, "id berbahaya");
    const ul = (await j("/api/session/unfinished?days=14", null, tok)).body.sessions.find((x) => x.id === "S-BARU");
    assert.deepStrictEqual(ul.clips, [0]); assert.deepStrictEqual(ul.idx, {});
    const phk = (f) => fetch(B + "/api/session/unfinished/photo?date=" + today + "&id=S-BARU&file=" + encodeURIComponent(f), { headers: { Authorization: "Bearer " + tok } });
    assert.strictEqual((await phk("tangkapan/klip-0/f-0002.jpg")).status, 200);
    assert.strictEqual((await phk("tangkapan/klip-0/meta.json")).status, 200);
    for (const bad of ["tangkapan/../sesi.json", "tangkapan/klip-0/../../sesi.json", "../sesi.json", "tangkapan/./foto-1.jpg/x/y"]) assert.ok([400, 404].includes((await phk(bad)).status), "path berbahaya ditolak: " + bad);
    // mode manual: pilih tanggal -> semua folder sesi (termasuk yang sudah ada final.png, ditandai hasFinal)
    mk("S-SUDAH", { "final.png": "PNG", "raw/shot-1.jpg": "x" });
    const man = (await j("/api/session/unfinished?date=" + today, null, tok)).body.sessions;
    assert.strictEqual(man.find((x) => x.id === "S-SUDAH")?.hasFinal, true);
    assert.ok(man.some((x) => x.id === "S-BARU" && !x.hasFinal));
    assert.ok(!(await j("/api/session/unfinished?days=14", null, tok)).body.sessions.some((x) => x.id === "S-SUDAH"), "mode otomatis tetap menyembunyikan yang sudah selesai");
    assert.deepStrictEqual((await j("/api/session/unfinished?date=2001-01-01", null, tok)).body.sessions, []);
    assert.ok((await j("/api/session/archive-dates", null, tok)).body.dates.includes(today));
    const phs = (id, f) => fetch(B + "/api/session/unfinished/photo?date=" + today + "&id=" + id + "&file=" + encodeURIComponent(f), { headers: { Authorization: "Bearer " + tok } });
    assert.strictEqual((await phs("S-SUDAH", "final.png")).status, 200, "final.png bisa dipratinjau");
    assert.strictEqual((await phs("S-SUDAH", "sesi.json")).status, 400, "file lain tetap ditolak");
    assert.strictEqual((await phs("S-SUDAH", "video.mp4")).status, 404);
    const hs = (await j("/api/session/unfinished?date=" + today, null, tok)).body.sessions.find((x) => x.id === "S-HILANG");
    assert.deepStrictEqual([hs.has.final, hs.has.print, hs.has.gif, hs.has.gifplain, hs.has.video], [true, true, true, true, true], "daftar menyebut file yang sudah ada");
    assert.strictEqual((await phs("S-HILANG", "gifplain.gif")).status, 200); assert.strictEqual((await phs("S-HILANG", "video.mp4")).status, 200);
    // ganti template (file lama diamankan di _asli) lalu kembalikan ke awal
    mk("S-GANTI", { "final.png": "PNG-LAMA", "print.jpg": "JPG-LAMA", "session.gif": "GIF89a-lama", "raw/shot-1.jpg": "x", "raw/shot-2.jpg": "y" }, { "sesi.json": JSON.stringify({ templateId: "tplAsli" }) });
    const SG = path.join(OUT, today, "S-GANTI");
    const lst0 = (await j("/api/session/unfinished?date=" + today, null, tok)).body.sessions.find((x) => x.id === "S-GANTI");
    assert.strictEqual(lst0.templateId, "tplAsli"); assert.strictEqual(lst0.replaced, false); assert.strictEqual(lst0.originalTemplateId, "tplAsli");
    const gif = (t) => "data:image/gif;base64," + Buffer.from("GIF89a-" + t).toString("base64");
    const rp1 = await j("/api/session/rebuild", { date: today, id: "S-GANTI", templateId: "tplBaru", replace: true, image: png, printJpeg: "data:image/jpeg;base64," + Buffer.from("JPG-BARU").toString("base64"), gif: gif("baru"), gifPlain: gif("polos") }, tok);
    assert.strictEqual(rp1.status, 200, JSON.stringify(rp1.body)); assert.deepStrictEqual(rp1.body.made.sort(), ["final.png", "gifplain.gif", "print.jpg", "session.gif"]);
    assert.strictEqual(fs.readFileSync(path.join(SG, "final.png"), "utf8"), "PNGX"); assert.strictEqual(fs.readFileSync(path.join(SG, "_asli", "final.png"), "utf8"), "PNG-LAMA");
    assert.ok(!fs.existsSync(path.join(SG, "_asli", "gifplain.gif")), "yang tidak ada di awal tidak masuk _asli");
    // ganti lagi: yang asli tetap yang pertama
    await j("/api/session/rebuild", { date: today, id: "S-GANTI", templateId: "tplC", replace: true, image: "data:image/png;base64," + Buffer.from("PNG-C").toString("base64") }, tok);
    assert.strictEqual(fs.readFileSync(path.join(SG, "_asli", "final.png"), "utf8"), "PNG-LAMA", "asli tidak tertimpa penggantian kedua");
    const lst1 = (await j("/api/session/unfinished?date=" + today, null, tok)).body.sessions.find((x) => x.id === "S-GANTI");
    assert.deepStrictEqual([lst1.replaced, lst1.templateId, lst1.originalTemplateId], [true, "tplC", "tplAsli"]);
    // melengkapi (tanpa replace) tidak mengubah template / tidak menimpa
    await j("/api/session/rebuild", { date: today, id: "S-GANTI", templateId: "tplZ", image: png }, tok);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(SG, "sesi.json"), "utf8")).templateId, "tplC", "lengkapi tidak mengganti template");
    const rs = await j("/api/session/restore-original", { date: today, id: "S-GANTI" }, tok);
    assert.strictEqual(rs.status, 200, JSON.stringify(rs.body));
    assert.strictEqual(fs.readFileSync(path.join(SG, "final.png"), "utf8"), "PNG-LAMA"); assert.strictEqual(fs.readFileSync(path.join(SG, "print.jpg"), "utf8"), "JPG-LAMA"); assert.strictEqual(fs.readFileSync(path.join(SG, "session.gif"), "utf8"), "GIF89a-lama");
    assert.ok(!fs.existsSync(path.join(SG, "gifplain.gif")), "file yang baru dibuat dihapus saat kembali"); assert.ok(!fs.existsSync(path.join(SG, "_asli")));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(SG, "sesi.json"), "utf8")).templateId, "tplAsli");
    assert.strictEqual((await j("/api/session/restore-original", { date: today, id: "S-GANTI" }, tok)).status, 409, "belum pernah diganti");
    // ketahanan: catatan _asli ditulis sebelum file dipindah; restore bisa diulang; klip terlambat setelah final diabaikan
    mk("S-TAHAN", { "final.png": "ASLI1", "print.jpg": "JPG1", "raw/shot-1.jpg": "x", "raw/shot-2.jpg": "y" });
    const ST = path.join(OUT, today, "S-TAHAN");
    await j("/api/session/rebuild", { date: today, id: "S-TAHAN", templateId: "t2", replace: true, image: png, printJpeg: "data:image/jpeg;base64," + Buffer.from("JPG2").toString("base64") }, tok);
    const mfst = JSON.parse(fs.readFileSync(path.join(ST, "_asli", "manifest.json"), "utf8"));
    assert.deepStrictEqual([mfst.had.sort(), mfst.replaced.sort()], [["final.png", "print.jpg"], ["final.png", "print.jpg"]]);
    // simulasi percobaan kembalikan yang terputus: final.png asli sudah kembali, print.jpg belum
    fs.renameSync(path.join(ST, "_asli", "final.png"), path.join(ST, "final.png"));
    const rs2 = await j("/api/session/restore-original", { date: today, id: "S-TAHAN" }, tok);
    assert.strictEqual(rs2.status, 200, "restore bisa diulang walau sebagian sudah kembali");
    assert.strictEqual(fs.readFileSync(path.join(ST, "print.jpg"), "utf8"), "JPG1"); assert.strictEqual(fs.readFileSync(path.join(ST, "final.png"), "utf8"), "ASLI1");
    assert.ok(!fs.existsSync(path.join(ST, "_asli")));
    const late = await postClip("sessionId=S-TAHAN&n=0", Buffer.concat([len, head, ...fr]));
    assert.strictEqual(late.status, 200); assert.ok(!fs.existsSync(path.join(ST, "tangkapan")), "klip terlambat tidak menghidupkan folder tangkapan");
    // hasil kurang lengkap: sudah ada final.png tapi GIF belum ada -> muncul di daftar otomatis (ditandai incomplete)
    mk("S-KURANG", { "final.png": "PNG", "raw/shot-1.jpg": "a", "raw/shot-2.jpg": "b" });
    const kur = (await j("/api/session/unfinished?days=14", null, tok)).body.sessions.find((x) => x.id === "S-KURANG");
    assert.ok(kur && kur.hasFinal && kur.incomplete, "kurang GIF terdeteksi");
    fs.writeFileSync(path.join(OUT, today, "S-KURANG", "session.gif"), "GIF89a-z");
    // gaya GIF bawaan "Keduanya": GIF polos juga wajib ada, baru dianggap utuh
    assert.ok((await j("/api/session/unfinished?days=14", null, tok)).body.sessions.find((x) => x.id === "S-KURANG")?.incomplete, "kurang GIF polos terdeteksi");
    fs.writeFileSync(path.join(OUT, today, "S-KURANG", "gifplain.gif"), "GIF89a-p");
    // klip Live masih tersimpan tapi video belum ada -> kurang; setelah ada -> utuh
    fs.mkdirSync(path.join(OUT, today, "S-KURANG", "tangkapan", "klip-1"), { recursive: true });
    fs.writeFileSync(path.join(OUT, today, "S-KURANG", "tangkapan", "klip-1", "meta.json"), "{}");
    assert.ok((await j("/api/session/unfinished?days=14", null, tok)).body.sessions.find((x) => x.id === "S-KURANG")?.incomplete, "kurang video Live terdeteksi");
    fs.writeFileSync(path.join(OUT, today, "S-KURANG", "video.mp4"), "MP4");
    assert.ok(!(await j("/api/session/unfinished?days=14", null, tok)).body.sessions.some((x) => x.id === "S-KURANG"), "lengkap -> hilang dari daftar");
    // penyelesaian otomatis (kiosk): mati secara bawaan; kalau aktif hanya melengkapi, tidak pernah mengganti template
    assert.strictEqual((await j("/api/settings", null, tok)).body.general.autoComplete, true, "bawaan: penyelesaian otomatis menyala");
    await j("/api/settings", { general: { autoComplete: false } }, tok, "PUT");
    const kl = await fetch(B + "/api/kiosk/auto-complete/list"); assert.deepStrictEqual(await kl.json(), { enabled: false, sessions: [] }, "saat dimatikan: kosong");
    assert.strictEqual((await fetch(B + "/api/kiosk/auto-complete/photo?date=" + today + "&id=S-HILANG&file=final.png")).status, 403, "foto ditolak saat mati");
    assert.strictEqual((await fetch(B + "/api/kiosk/auto-complete/rebuild", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date: today, id: "S-GANTI", replace: true, image: png }) })).status, 403, "rebuild ditolak saat mati");
    await j("/api/settings", { general: { autoComplete: true, autoCompleteIdleMin: 2 } }, tok, "PUT");
    assert.strictEqual((await j("/api/settings", null, tok)).body.general.autoCompleteIdleMin, 2);
    // sesi baru-berakhir (< 20 menit) belum diurus otomatis, yang lama dan template-nya diketahui diurus
    mk("S-OTO", { "raw/shot-1.jpg": "a", "raw/shot-2.jpg": "b" }, { "sesi.json": JSON.stringify({ templateId: "tplOto", updatedAt: "2020-01-01T00:00:00Z" }) });
    const old = new Date(Date.now() - 3600e3); fs.utimesSync(path.join(OUT, today, "S-OTO", "raw", "shot-1.jpg"), old, old); fs.utimesSync(path.join(OUT, today, "S-OTO", "raw", "shot-2.jpg"), old, old); fs.utimesSync(path.join(OUT, today, "S-OTO", "sesi.json"), old, old); fs.utimesSync(path.join(OUT, today, "S-OTO", "raw"), old, old); fs.utimesSync(path.join(OUT, today, "S-OTO"), old, old);
    const kl2 = await (await fetch(B + "/api/kiosk/auto-complete/list")).json();
    assert.strictEqual(kl2.enabled, true); assert.ok(kl2.sessions.some((x) => x.id === "S-OTO"), "sesi lama dengan template diketahui masuk antrean otomatis");
    assert.ok(!kl2.sessions.some((x) => x.id === "S-GANTI" || x.id === "S-SUDAH"), "yang sudah lengkap / tidak aman tidak ikut");
    const rbo = await fetch(B + "/api/kiosk/auto-complete/rebuild", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date: today, id: "S-HILANG", replace: true, templateId: "x", image: "data:image/png;base64," + Buffer.from("PNG-OTO").toString("base64") }) });
    assert.strictEqual((await rbo.json()).replaced, false, "replace dipaksa mati");
    assert.strictEqual(fs.readFileSync(path.join(OUT, today, "S-HILANG", "final.png"), "utf8"), "PNGX", "final.png yang ada tidak ditimpa otomatis");
    await j("/api/settings", { general: { autoComplete: false } }, tok, "PUT");
    // antrean cetak
    await j("/api/print/queue", { pending: 3 }); assert.strictEqual((await j("/api/print/queue")).body.pending, 3);
    await j("/api/print/queue", { pending: -5 }); assert.strictEqual((await j("/api/print/queue")).body.pending, 0);
    // lama simpan uploads: 0 = tak terbatas disimpan & dibaca
    await j("/api/settings", { general: { uploadsDays: 0 } }, tok, "PUT");
    assert.strictEqual((await j("/api/settings", null, tok)).body.general.uploadsDays, 0);
    await j("/api/settings", { general: { uploadsDays: 30 } }, tok, "PUT");
    assert.strictEqual((await j("/api/settings", null, tok)).body.general.uploadsDays, 30);
    console.log("ok  sesi-belum-selesai: daftar, foto, buat ulang, sesi.json, antrean cetak, lama simpan uploads");
    srv.kill(); process.exit(0);
  } catch (e) { console.error("GAGAL", e, LOG.slice(-1500)); srv.kill(); process.exit(1); }
})();
