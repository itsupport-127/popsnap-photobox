// Ekspor / impor banyak sesi hasil (arsip foto) sebagai ZIP. Semua butuh izin tools.maintenance; unduhan memakai token sekali pakai (link biasa, tanpa memuat ZIP ke memori).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createZipWriter, readZipEntries, extractEntry } = require("./zipLite");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RESULT_FILES = ["final.png", "print.jpg", "session.gif", "gifplain.gif", "video.mp4", "live.gif", "popsnap-share.json"];
const LIMIT = 3.8 * 1024 * 1024 * 1024; // tanpa ZIP64
const MAX_SESSIONS = 5000;
// Entri ZIP yang BOLEH diimpor (selain ini diabaikan): tidak ada jalur ../ atau nama aneh yang bisa lolos.
const IMPORT_RE = /^(\d{4}-\d{2}-\d{2})\/([A-Za-z0-9_-]{1,64})\/(final\.png|print\.jpg|session\.gif|gifplain\.gif|video\.mp4|live\.gif|popsnap-share\.json|raw\/shot-\d{1,3}\.(?:jpe?g|png)|clips\/clip-\d{1,3}\.[a-z0-9]{2,5})$/i;

function mount(app, { requirePerm, outputDir, db, logActivity, upload }) {
  const dirOf = (date, id) => (DATE_RE.test(String(date)) && SAFE_ID.test(String(id)) ? path.join(outputDir(), String(date), String(id)) : null);
  const guard = requirePerm("tools.maintenance");

  const eventNames = () => {
    const m = new Map();
    try { for (const r of db.prepare("SELECT s.id AS id, e.name AS name FROM sessions s JOIN events e ON e.id = s.event_id WHERE s.event_id IS NOT NULL").all()) m.set(r.id, r.name); } catch { /* tanpa event */ }
    return m;
  };
  function filesOf(dir, include) { // [{ name (di dalam ZIP, relatif sesi), abs, size }]
    const out = [];
    const add = (rel) => { const p = path.join(dir, rel); try { const st = fs.statSync(p); if (st.isFile()) out.push({ rel, abs: p, size: st.size }); } catch { /* tidak ada */ } };
    if (include.result !== false) for (const f of RESULT_FILES) add(f);
    for (const [flag, sub] of [["raw", "raw"], ["clips", "clips"]]) {
      if (!include[flag]) continue;
      let names = []; try { names = fs.readdirSync(path.join(dir, sub)); } catch { continue; }
      for (const n of names.sort()) if (/^[\w.-]+$/.test(n)) add(`${sub}/${n}`);
    }
    return out;
  }

  // Daftar sesi di arsip. Filter: from/to (tanggal), event (nama; "__none" = tanpa event), date (satu tanggal).
  app.get("/api/archive/list", guard, (req, res) => {
    const from = DATE_RE.test(String(req.query.from ?? "")) ? String(req.query.from) : null, to = DATE_RE.test(String(req.query.to ?? "")) ? String(req.query.to) : null;
    const one = DATE_RE.test(String(req.query.date ?? "")) ? String(req.query.date) : null;
    const evq = req.query.event != null && String(req.query.event) !== "" ? String(req.query.event) : null;
    const names = eventNames(), seen = new Set(); let dates = [];
    try { dates = fs.readdirSync(outputDir()).filter((d) => DATE_RE.test(d)).sort().reverse(); } catch { /* belum ada */ }
    const sessions = []; let more = false;
    for (const d of dates) {
      if (one && d !== one) continue;
      if (from && d < from) continue;
      if (to && d > to) continue;
      let ids = []; try { ids = fs.readdirSync(path.join(outputDir(), d)); } catch { continue; }
      for (const id of ids.sort()) {
        if (!SAFE_ID.test(id) || /^TEST-/i.test(id)) continue;
        const dir = path.join(outputDir(), d, id);
        try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
        const ev = names.get(id) || "";
        if (evq === "__none" ? !!ev : (evq && ev !== evq)) continue;
        const has = RESULT_FILES.filter((f) => fs.existsSync(path.join(dir, f)));
        let raw = 0; try { raw = fs.readdirSync(path.join(dir, "raw")).length; } catch { /* */ }
        if (!has.length && !raw) continue;
        if (sessions.length >= MAX_SESSIONS) { more = true; break; }
        sessions.push({ date: d, id, event: ev, hasFinal: has.includes("final.png"), files: has, raw });
      }
      if (more) break;
    }
    for (const n of names.values()) seen.add(n);
    res.json({ sessions, more, events: [...seen].sort() });
  });

  const tokens = new Map(); // token -> { items, include, exp }
  setInterval(() => { const n = Date.now(); for (const [k, v] of tokens) if (v.exp < n) tokens.delete(k); }, 60000).unref?.();

  // Siapkan ekspor: hitung jumlah file & ukuran, keluarkan token unduhan (berlaku 10 menit, sekali pakai).
  app.post("/api/archive/export/prepare", guard, (req, res) => {
    const list = Array.isArray(req.body?.sessions) ? req.body.sessions : [];
    const include = { result: req.body?.include?.result !== false, raw: req.body?.include?.raw === true, clips: req.body?.include?.clips === true };
    if (!list.length) return res.status(400).json({ error: "Pilih minimal satu sesi." });
    if (list.length > MAX_SESSIONS) return res.status(400).json({ error: `Maksimal ${MAX_SESSIONS} sesi per ZIP.` });
    const names = eventNames(), items = []; let bytes = 0, files = 0;
    for (const s of list) {
      const dir = dirOf(s?.date, s?.id); if (!dir || !fs.existsSync(dir)) continue;
      const fl = filesOf(dir, include); if (!fl.length) continue;
      items.push({ date: String(s.date), id: String(s.id), event: names.get(String(s.id)) || "", files: fl });
      bytes += fl.reduce((a, f) => a + f.size, 0); files += fl.length;
    }
    if (!items.length) return res.status(404).json({ error: "Tidak ada file untuk diekspor dengan pilihan ini." });
    if (bytes > LIMIT) return res.status(413).json({ error: `Total ${(bytes / 1073741824).toFixed(1)} GB — melebihi batas 3,8 GB per ZIP. Pilih rentang yang lebih kecil lalu ekspor beberapa kali.`, bytes });
    const token = crypto.randomBytes(24).toString("hex");
    tokens.set(token, { items, include, exp: Date.now() + 10 * 60000 });
    logActivity(req.user, "archive.export_prepare", `${items.length} sesi`, { files, bytes }, req);
    res.json({ ok: true, token, sessions: items.length, files, bytes });
  });

  app.get("/api/archive/export/download", async (req, res) => {
    const t = tokens.get(String(req.query.token ?? ""));
    if (!t || t.exp < Date.now()) return res.status(410).send("Link kedaluwarsa. Siapkan ekspor lagi.");
    tokens.delete(String(req.query.token)); // sekali pakai
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="popsnap-hasil-sesi-${stamp}.zip"`);
    const w = createZipWriter(res);
    try {
      const csv = ["tanggal;id_sesi;event;file"];
      for (const it of t.items) for (const f of it.files) csv.push(`${it.date};${it.id};${String(it.event).replace(/[;\r\n]/g, " ")};${f.rel}`);
      await w.addBuffer("_daftar.csv", Buffer.from("﻿" + csv.join("\r\n") + "\r\n", "utf8"));
      const skipped = []; // file yang hilang / berubah / rusak: dilewati, ZIP tetap jadi, daftarnya di _dilewati.txt
      for (const it of t.items) for (const f of it.files) {
        if (res.destroyed) return;
        const nm = `${it.date}/${it.id}/${f.rel}`;
        try {
          if (Date.now() - fs.statSync(f.abs).mtimeMs < 8000) { skipped.push(`${nm}: baru saja ditulis (sesi masih berjalan?), ekspor ulang nanti`); continue; }
          const r = await w.addFile(nm, f.abs);
          if (!r.ok) skipped.push(`${nm}: ${r.reason} (file di ZIP ini RUSAK, abaikan)`);
        } catch (e) { if (res.destroyed) return; skipped.push(`${nm}: ${e.code === "ENOENT" ? "file sudah tidak ada" : e.message}`); }
      }
      if (skipped.length) await w.addBuffer("_dilewati.txt", Buffer.from("﻿File berikut TIDAK ikut (atau rusak) di ZIP ini:\r\n\r\n" + skipped.join("\r\n") + "\r\n", "utf8"));
      await w.finish(); res.end();
      if (skipped.length) console.warn(`[arsip] ekspor selesai, ${skipped.length} file dilewati`);
    } catch (e) { console.error("[arsip] ekspor gagal:", e.message); res.destroy(e); }
  });

  // Impor ZIP hasil sesi ke arsip. TIDAK PERNAH menimpa file yang sudah ada; hanya entri berpola <tanggal>/<id sesi>/<file dikenal>.
  app.post("/api/archive/import", guard, upload.single("file"), async (req, res) => {
    const tmp = req.file?.path;
    if (!tmp) return res.status(400).json({ error: "Pilih file ZIP." });
    const rep = { sessions: 0, files: 0, skippedExisting: 0, ignored: 0, failed: [] };
    try {
      const entries = readZipEntries(tmp), touched = new Set();
      // Ruang disk: perkirakan ukuran file yang akan ditulis; sisakan 500 MB supaya booth tidak kehabisan disk di tengah sesi
      try {
        let need = 0;
        for (const e of entries) { const m = !e.name.endsWith("/") && IMPORT_RE.exec(e.name.replace(/\\/g, "/").replace(/^[^/]+\/(?=\d{4}-\d{2}-\d{2}\/)/, "")); if (m) need += e.size; }
        fs.mkdirSync(outputDir(), { recursive: true });
        const st = fs.statfsSync(outputDir()), free = Number(st.bavail) * Number(st.bsize);
        if (need + 500 * 1048576 > free) return res.status(507).json({ error: `Ruang disk tidak cukup: butuh ±${(need / 1073741824).toFixed(1)} GB, sisa ${(free / 1073741824).toFixed(1)} GB (500 MB disisakan untuk booth).` });
      } catch { /* statfs tidak tersedia: lanjut tanpa cek */ }
      for (const e of entries) {
        if (e.name.endsWith("/")) continue;
        const m = IMPORT_RE.exec(e.name.replace(/\\/g, "/").replace(/^[^/]+\/(?=\d{4}-\d{2}-\d{2}\/)/, "")); // boleh ada satu folder pembungkus di depan
        if (!m) { if (e.name !== "_daftar.csv") rep.ignored++; continue; }
        const rel = m[3].toLowerCase().replace(/\.jpeg$/, ".jpg"), dir = dirOf(m[1], m[2]);
        if (!dir) { rep.ignored++; continue; }
        const dest = path.join(dir, rel);
        if (!dest.startsWith(dir + path.sep)) { rep.ignored++; continue; }
        if (fs.existsSync(dest)) { rep.skippedExisting++; continue; }
        try {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          await extractEntry(tmp, e, dest);
          rep.files++; touched.add(`${m[1]}/${m[2]}`);
        } catch (err) { rep.failed.push(`${e.name}: ${err.message}`); }
      }
      rep.sessions = touched.size;
      logActivity(req.user, "archive.import", `${rep.sessions} sesi`, { files: rep.files, skipped: rep.skippedExisting, failed: rep.failed.length }, req);
      res.json({ ok: true, ...rep, failed: rep.failed.slice(0, 20) });
    } catch (e) { res.status(400).json({ error: e.message || "ZIP tidak bisa dibaca." }); }
    finally { try { fs.rmSync(tmp, { force: true }); } catch { /* */ } }
  });

  // Hapus sesi pilihan dari arsip. Tanpa confirm:true hanya MENGHITUNG (dryRun) lalu tidak menghapus apa pun.
  // Sesi yang baru saja aktif (< 20 menit) dilewati. Salinan di folder event (_EVENT) & catatan transaksi tidak ikut dihapus.
  const ACTIVE_MS = 20 * 60000;
  function dirInfo(dir) { // ukuran total & waktu ubah terbaru (folder, file, dan subfolder langsung)
    let bytes = 0, files = 0, newest = 0;
    const walk = (d, depth) => {
      let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      try { newest = Math.max(newest, fs.statSync(d).mtimeMs); } catch { /* */ }
      for (const e of ents) {
        const fp = path.join(d, e.name);
        if (e.isDirectory()) { if (depth < 4) walk(fp, depth + 1); }
        else if (e.isFile()) { try { const st = fs.statSync(fp); bytes += st.size; files++; newest = Math.max(newest, st.mtimeMs); } catch { /* */ } }
      }
    };
    walk(dir, 0);
    return { bytes, files, newest };
  }
  app.post("/api/archive/delete", guard, (req, res) => {
    const list = Array.isArray(req.body?.sessions) ? req.body.sessions : [];
    if (!list.length) return res.status(400).json({ error: "Pilih minimal satu sesi." });
    if (list.length > MAX_SESSIONS) return res.status(400).json({ error: `Maksimal ${MAX_SESSIONS} sesi sekali hapus.` });
    const dryRun = req.body?.confirm !== true;
    const rep = { dryRun, sessions: 0, files: 0, bytes: 0, active: 0, missing: 0, failed: [] };
    const seen = new Set(), dates = new Set();
    for (const s of list) {
      const dir = dirOf(s?.date, s?.id); if (!dir) { rep.missing++; continue; }
      const key = `${s.date}/${s.id}`; if (seen.has(key)) continue; seen.add(key);
      let isDir = false; try { isDir = fs.statSync(dir).isDirectory(); } catch { /* */ }
      if (!isDir) { rep.missing++; continue; }
      const info = dirInfo(dir);
      if (Date.now() - info.newest < ACTIVE_MS) { rep.active++; continue; }
      if (!dryRun) {
        try { fs.rmSync(dir, { recursive: true, force: true }); dates.add(path.dirname(dir)); }
        catch (e) { rep.failed.push(`${key}: ${e.code || e.message}`); continue; }
        // folder sudah tiada: hentikan antrean unggah galeri sesi ini (kalau tidak, gagal terus & muncul sebagai peringatan di Remote)
        try { db.prepare("UPDATE gallery_sync SET state = 'done', last_error = NULL WHERE session_id = ? AND state = 'active'").run(String(s.id)); } catch { /* tabel belum ada */ }
      }
      rep.sessions++; rep.files += info.files; rep.bytes += info.bytes;
    }
    for (const d of dates) { try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch { /* */ } } // folder tanggal yang kosong ikut dibersihkan
    if (!dryRun) logActivity(req.user, "archive.delete", `${rep.sessions} sesi`, { files: rep.files, bytes: rep.bytes, dilewatiAktif: rep.active, gagal: rep.failed.length }, req);
    res.json({ ok: true, ...rep, failed: rep.failed.slice(0, 20) });
  });
}
module.exports = { mount };
