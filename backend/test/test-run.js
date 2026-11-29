// Uji: uji coba alur penuh (/api/test-run/*): izin, QRIS hanya sandbox, laporan langkah, sesi TEST- tidak masuk kasir/galeri (kecuali dipilih), nomor UJICOBA-.
//   node test/test-run.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-")); process.env.POPSNAP_DATA = DATA;

(async () => {
  const db = require("../db");
  const ins = db.prepare("INSERT INTO templates (id, name, category, background_url, canvas_width, canvas_height, price, favorite) VALUES (?, ?, 'PhotoBox', '/x.png', 1200, 1800, ?, ?)");
  ins.run("t1", "Strip A", 25000, 1); ins.run("t2", "Strip B", 30000, 1); ins.run("t3", "Kotak C", 0, 0);
  db.close?.();
  const PORT = 4900 + Math.floor(Math.random() * 90), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const done = (code) => { srv.kill(); process.exit(code); };
  try {
    const setup = await (await fetch(B + "/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin1", password: "Rahasia123!", storeName: "T" }) })).json();
    const H = { "Content-Type": "application/json", Authorization: "Bearer " + setup.token };
    const J = { "Content-Type": "application/json" };
    const post = (p, body, h = H) => fetch(B + p, { method: "POST", headers: h, body: JSON.stringify(body ?? {}) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
    const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    assert.strictEqual((await fetch(B + "/api/test-run/info")).status, 401, "info butuh login");
    assert.strictEqual((await post("/api/test-run/start", { options: {} }, J)).status, 401, "start butuh login");
    const info = await (await fetch(B + "/api/test-run/info", { headers: H })).json();
    assert.strictEqual(info.qrisSandbox, true, "default test: gateway sandbox");
    // galeri belum diatur -> pilihan galeri ditolak
    assert.strictEqual((await post("/api/test-run/start", { options: { gallery: true } })).status, 400);

    const s1 = await post("/api/test-run/start", { options: { payment: "skip", photo: "auto", gallery: false, print: true, bogus: 1 } });
    assert.strictEqual(s1.status, 200); const run = s1.body.run;
    assert.deepStrictEqual(run.options, { payment: "skip", photo: "auto", gallery: false, print: true });
    assert(/^[0-9a-f]{10}$/.test(run.id));
    // laporan: id salah ditolak, langkah dicatat, langkah dengan key sama diperbarui
    assert.strictEqual((await post("/api/test-run/aaaaaaaaaa/report", { step: { key: "x", status: "ok" } }, J)).status, 404);
    assert.strictEqual((await post(`/api/test-run/${run.id}/report`, { step: { key: "welcome", label: "Layar awal", status: "ok", ms: 12 } }, J)).status, 200);
    await post(`/api/test-run/${run.id}/report`, { step: { key: "welcome", label: "Layar awal", status: "ok", ms: 99, detail: "d" } }, J);
    await post(`/api/test-run/${run.id}/report`, { step: { key: "photo", label: "Sesi foto", status: "bahaya", ms: -5 } }, J);

    // sesi uji: id TEST-<idUji>-xxxx. Dikenali -> masuk arsip tapi tidak ke kasir / izin sosmed
    const sid = `TEST-${run.id}-1a2b3c4d`;
    const f = await post("/api/session/finish", { sessionId: sid, finalImage: PNG, finalJpeg: PNG, paymentMethod: "free", socialConsent: 1 }, J);
    assert.strictEqual(f.status, 200, JSON.stringify(f.body)); assert.strictEqual(f.body.sessionId, sid);
    const d2 = new (require("node:sqlite").DatabaseSync)(path.join(DATA, "db", "popsnap.db"));
    const q = (sql, ...a) => d2.prepare(sql).all(...a);
    assert.strictEqual(q("SELECT id FROM sessions WHERE id = ?", sid).length, 1, "sesi uji tersimpan di arsip lokal");
    assert.strictEqual(q("SELECT * FROM gallery_sync WHERE session_id = ?", sid).length, 0, "tidak diantre ke galeri (tidak dipilih)");
    // sesi dengan id TEST- yang idUji-nya tidak dikenal diperlakukan sebagai sesi biasa (tidak bisa dipakai untuk menyelundupkan flag uji)
    const sid2 = "TEST-ffffffffff-1a2b3c4d";
    assert.strictEqual((await post("/api/session/finish", { sessionId: sid2, finalImage: PNG, paymentMethod: "free" }, J)).status, 200);
    assert.strictEqual(q("SELECT 1 FROM tx_log WHERE session_id = ?", sid).length, 0, "sesi uji TIDAK membuat transaksi (kasir / laporan)");
    assert.strictEqual(q("SELECT 1 FROM tx_log WHERE session_id = ?", sid2).length, 1, "pembanding: sesi biasa membuat transaksi");
    d2.close();

    // nomor transaksi galeri untuk sesi uji
    const tx = require("child_process").execFileSync(process.execPath, ["-e", `process.stdout.write(String(require("./gallerySync").txNoFor(${JSON.stringify(sid)})))`], { cwd: path.join(__dirname, ".."), env: { ...process.env, POPSNAP_DATA: DATA } }).toString().trim().split("\n").pop();
    assert.strictEqual(tx, "UJICOBA-1A2B3C4D");

    // selesai
    const fin = await post(`/api/test-run/${run.id}/report`, { finish: "done" }, J);
    assert.strictEqual(fin.body.run.status, "passed", "tanpa langkah gagal = lulus");
    assert.deepStrictEqual(fin.body.run.steps.map((x) => [x.key, x.status, x.ms, x.detail]), [["welcome", "ok", 99, "d"], ["photo", "info", 0, ""]], "key sama diperbarui; status asing -> info; ms tidak negatif");
    assert.strictEqual((await post(`/api/test-run/${run.id}/report`, { step: { key: "z", status: "ok" } }, J)).status, 404, "uji yang sudah selesai tidak menerima laporan");
    const last = await (await fetch(B + "/api/test-run/last", { headers: H })).json();
    assert.strictEqual(last.last.id, run.id);
    // uji dengan langkah gagal -> failed; dihentikan -> stopped
    const r2 = (await post("/api/test-run/start", { options: {} })).body.run;
    await post(`/api/test-run/${r2.id}/report`, { step: { key: "photo", label: "Sesi foto", status: "fail", detail: "kamera" } }, J);
    assert.strictEqual((await post(`/api/test-run/${r2.id}/report`, { finish: "done" }, J)).body.run.status, "failed");
    const r3 = (await post("/api/test-run/start", { options: {} })).body.run;
    assert.strictEqual((await post(`/api/test-run/${r3.id}/report`, { finish: "stopped" }, J)).body.run.status, "stopped");
    // QRIS uang asli (Production) tidak boleh diuji
    const act = await (await fetch(B + "/api/admin/activity?limit=50", { headers: H })).json();
    const acts = (act.rows || act.items || act).map((a) => a.action);
    assert(acts.includes("test.run.start") && acts.includes("test.run.finish"), "tercatat di log: " + acts.join(","));
    console.log("ok  uji coba alur penuh: izin, opsi dirapikan, laporan langkah, sesi TEST- terpisah dari kasir/galeri, nomor UJICOBA-, lulus/gagal/dihentikan");
    done(0);
  } catch (e) { console.error("GAGAL:", e.message, "\n", log.slice(-600)); done(1); }
})();
