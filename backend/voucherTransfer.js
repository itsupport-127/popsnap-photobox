// Ekspor / impor voucher sebagai CSV (dibuka di Excel). Ekspor: voucher.manage. Impor: tools.maintenance (Admin) - impor bisa membuat ribuan voucher sekaligus.
//  - Ekspor: semua voucher (kode, status, masa berlaku, batas & jumlah pemakaian, catatan, ...).
//  - Impor : membuat voucher dari CSV. Kode yang SUDAH ada dilewati (tidak pernah ditimpa). Ada mode "cek dulu" (dryRun) sebelum benar-benar disimpan.
const CODE_RE = /^[A-Z0-9]{4,24}$/;
const MAX_ROWS = 5000;
const COLS = ["code", "status", "created_at", "expires_at", "max_uses", "use_count", "used_at", "note", "source", "reference", "created_by"];
// nama kolom lain yang dikenali saat impor (huruf besar/kecil & spasi/garis bawah diabaikan)
const ALIAS = {
  code: ["code", "kode", "kodevoucher", "voucher"], status: ["status"], expires_at: ["expiresat", "expires", "kedaluwarsa", "berlakusampai", "masaberlaku"],
  max_uses: ["maxuses", "maksimalpakai", "maxpakai", "makspakai", "maks", "max", "bataspakai"], use_count: ["usecount", "sudahdipakai", "terpakai", "dipakai"],
  used_at: ["usedat"], note: ["note", "catatan", "keterangan"], reference: ["reference", "referensi"],
};

const cell = (v) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // cegah rumus Excel dari teks catatan
  return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Pecah teks CSV (pemisah koma / titik koma / tab, tanda kutip ganda, BOM). Mengembalikan array baris (array sel). */
function parseCsv(text) {
  let t = String(text || "").replace(/^\uFEFF/, "");
  const first = t.split(/\r?\n/, 1)[0];
  const delim = [";", "\t", ","].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.some((x) => x.trim() !== "")) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

function mount(app, { requirePerm, db, logActivity }) {
  const guard = requirePerm("voucher.manage"), adminGuard = requirePerm("tools.maintenance");

  app.get("/api/voucher/export", guard, (req, res) => {
    const rows = db.prepare("SELECT * FROM vouchers ORDER BY created_at DESC, rowid DESC").all();
    const status = (r) => (r.voided ? "voided" : (r.used || (r.max_uses > 0 && r.use_count >= r.max_uses)) ? "used" : r.expires_at && r.expires_at < new Date().toISOString() ? "expired" : "active");
    const lines = [COLS.join(";")]; // titik koma: dibuka rapi di Excel berbahasa Indonesia (pemisah daftar ";"); impor mengenali koma & titik koma
    for (const r of rows) lines.push(COLS.map((c) => cell(c === "status" ? status(r) : r[c])).join(";"));
    logActivity(req.user, "voucher.export", `${rows.length} voucher`, null, req);
    res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="popsnap-voucher-${new Date().toISOString().slice(0, 10)}.csv"` });
    res.send("\uFEFF" + lines.join("\r\n") + "\r\n");
  });

  app.post("/api/voucher/import", adminGuard, (req, res) => {
    const text = req.body?.csv;
    if (typeof text !== "string" || !text.trim()) return res.status(400).json({ error: "Isi CSV kosong." });
    const dryRun = req.body?.dryRun !== false; // aman: tanpa tanda eksplisit dryRun:false, tidak ada yang disimpan
    const rows = parseCsv(text);
    if (rows.length < 2) return res.status(400).json({ error: "CSV harus punya baris judul dan minimal satu voucher." });
    if (rows.length - 1 > MAX_ROWS) return res.status(400).json({ error: `Maksimal ${MAX_ROWS} voucher sekali impor.` });
    const norm = (h) => String(h).toLowerCase().replace(/[^a-z]/g, "");
    const idx = {};
    rows[0].forEach((h, i) => { const n = norm(h); for (const [k, al] of Object.entries(ALIAS)) if (idx[k] === undefined && al.includes(n)) idx[k] = i; });
    const known = new Set(Object.values(idx));
    const ignoredColumns = rows[0].filter((h, i) => !known.has(i) && String(h).trim() && !["createdat", "source", "createdby"].includes(norm(h))).map((h) => String(h).trim().slice(0, 30)).slice(0, 10); // kolom yang tidak dikenali (supaya salah ketik judul kolom ketahuan)
    if (idx.code === undefined) return res.status(400).json({ error: "Kolom kode tidak ditemukan. Baris pertama harus berisi judul kolom, minimal \"code\" atau \"kode\"." });
    const get = (r, k) => (idx[k] === undefined ? "" : String(r[idx[k]] ?? "").trim().replace(/^'(?=[=+\-@])/, ""));
    const exists = db.prepare("SELECT 1 FROM vouchers WHERE code = ?");
    const ins = db.prepare("INSERT INTO vouchers (code, used, voided, created_by, source, note, reference, expires_at, max_uses, use_count, used_at) VALUES (?, ?, ?, ?, 'import', ?, ?, ?, ?, ?, ?)");
    const seen = new Set(), invalid = [], dup = [], toAdd = [];
    for (const [n, r] of rows.slice(1).entries()) {
      const line = n + 2;
      const code = get(r, "code").toUpperCase().replace(/\s+/g, "");
      if (!CODE_RE.test(code)) { invalid.push({ line, reason: `kode "${code.slice(0, 30)}" tidak valid (4–24 huruf/angka)` }); continue; }
      if (seen.has(code) || exists.get(code)) { dup.push(code); continue; }
      let expires = null; const ex = get(r, "expires_at");
      if (ex) {
        const d = /^\d{4}-\d{2}-\d{2}$/.test(ex) ? new Date(`${ex}T23:59:59`) : new Date(ex);
        if (isNaN(d)) { invalid.push({ line, reason: `tanggal kedaluwarsa "${ex.slice(0, 30)}" tidak dikenali` }); continue; }
        expires = d.toISOString();
      }
      const mu = get(r, "max_uses"), uc = get(r, "use_count"), st = get(r, "status").toLowerCase();
      if ((mu && !/^\d{1,3}$/.test(mu)) || (uc && !/^\d{1,3}$/.test(uc))) { invalid.push({ line, reason: "batas/jumlah pemakaian harus angka 0–999" }); continue; }
      const maxUses = mu === "" ? 1 : Number(mu); // kosong = sekali pakai (aturan lama), 0 = tak terbatas
      let useCount = uc === "" ? (st === "used" ? Math.max(1, maxUses) : 0) : Number(uc);
      if (maxUses > 0 && useCount > maxUses) useCount = maxUses;
      let usedIso = null; if (useCount > 0) { const d = new Date(get(r, "used_at")); usedIso = isNaN(d) ? new Date().toISOString() : d.toISOString(); }
      seen.add(code);
      toAdd.push([code, useCount > 0 && maxUses > 0 && useCount >= maxUses ? 1 : 0, st === "voided" ? 1 : 0, req.user?.username ?? null, get(r, "note").slice(0, 100) || null, get(r, "reference").slice(0, 100) || null, expires, maxUses, useCount, usedIso]);
    }
    if (!dryRun && toAdd.length) {
      db.exec("BEGIN");
      try { for (const a of toAdd) ins.run(...a); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); return res.status(500).json({ error: "Gagal menyimpan voucher: " + e.message }); }
      logActivity(req.user, "voucher.import", `${toAdd.length} voucher`, { dilewati: dup.length, tidakValid: invalid.length }, req);
    }
    res.json({ dryRun, added: toAdd.length, duplicates: dup.length, invalid: invalid.slice(0, 20), invalidCount: invalid.length, ignoredColumns });
  });
}

module.exports = { mount, parseCsv };
