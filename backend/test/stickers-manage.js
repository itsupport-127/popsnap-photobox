// Uji manajemen stiker: ganti kalau sama (replace/skip/add), pindah kategori massal, hapus massal (pilihan / kategori / semua), hapus kategori (+stikernya).
//   node test/stickers-manage.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-")); process.env.POPSNAP_DATA = DATA;
// PNG 1x1 valid (dua varian beda isi supaya file berbeda)
const PNG = (n) => Buffer.from(n === 1 ? "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" : "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

(async () => {
  const PORT = 4900 + Math.floor(Math.random() * 90), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const done = (code) => { srv.kill(); process.exit(code); };
  try {
    const setup = await (await fetch(B + "/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin1", password: "Rahasia123!", storeName: "T" }) })).json();
    const A = { Authorization: "Bearer " + setup.token }, J = { ...A, "Content-Type": "application/json" };
    const json = (m, p, body, h = J) => fetch(B + p, { method: m, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
    const up = async (files, categoryId, onDuplicate) => {
      const f = new FormData();
      if (categoryId) f.append("categoryId", categoryId);
      if (onDuplicate) f.append("onDuplicate", onDuplicate);
      for (const [name, n] of files) f.append("images", new Blob([PNG(n)], { type: "image/png" }), name);
      const r = await fetch(B + "/api/stickers", { method: "POST", headers: A, body: f });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };
    const list = async () => (await fetch(B + "/api/stickers")).json();
    const diskFiles = () => fs.readdirSync(path.join(DATA, "uploads")).filter((x) => x.startsWith("stk-"));

    const c1 = (await json("POST", "/api/sticker-categories", { label: "Ulang Tahun" })).body.created;
    const c2 = (await json("POST", "/api/sticker-categories", { label: "Wisuda" })).body.created;

    // --- ganti kalau sama (bawaan) ---
    let r = await up([["topi.png", 1], ["balon.png", 1]], c1);
    assert.strictEqual(r.body.added, 2); assert.strictEqual(r.body.replaced, 0);
    const topi0 = r.body.stickers.find((s) => s.name === "topi");
    r = await up([["TOPI.png", 2]], c1); // nama sama (tanpa peduli huruf besar/kecil), kategori sama
    assert.strictEqual(r.body.replaced, 1, "harus mengganti"); assert.strictEqual(r.body.added, 0);
    assert.strictEqual(r.body.stickers.length, 2, "jumlah stiker tidak bertambah");
    const topi1 = r.body.stickers.find((s) => s.id === topi0.id);
    assert(topi1, "id stiker harus tetap"); assert.notStrictEqual(topi1.url, topi0.url, "gambar harus berganti"); assert.strictEqual(topi1.categoryId, c1);
    assert.strictEqual(diskFiles().length, 2, "file lama harus terhapus dari disk");
    // nama sama tapi KATEGORI lain = stiker lain
    r = await up([["topi.png", 1]], c2); assert.strictEqual(r.body.added, 1); assert.strictEqual(r.body.replaced, 0);
    // skip
    r = await up([["topi.png", 2]], c1, "skip"); assert.strictEqual(r.body.skipped, 1); assert.strictEqual(r.body.added + r.body.replaced, 0);
    assert.strictEqual(diskFiles().length, 3, "file yang dilewati tidak boleh tertinggal");
    // add (boleh dobel)
    r = await up([["topi.png", 2]], c1, "add"); assert.strictEqual(r.body.added, 1);
    assert.strictEqual((await list()).stickers.length, 4);

    // --- pindah kategori massal ---
    let all = (await list()).stickers; // topi(c1), balon(c1), topi(c2), topi(c1 dobel)
    const ids = all.filter((s) => s.categoryId === c1).map((s) => s.id);
    assert.strictEqual((await json("POST", "/api/stickers/bulk-move", { ids, categoryId: c2 }, { "Content-Type": "application/json" })).status, 401, "tanpa login ditolak");
    assert.strictEqual((await json("POST", "/api/stickers/bulk-move", { ids, categoryId: "tidakada" })).status, 400);
    let m = await json("POST", "/api/stickers/bulk-move", { ids, categoryId: c2 }); assert.strictEqual(m.body.moved, 3);
    assert.strictEqual((await list()).stickers.filter((s) => s.categoryId === c2).length, 4);
    m = await json("POST", "/api/stickers/bulk-move", { scope: c2, categoryId: null }); assert.strictEqual(m.body.moved, 4); // semua isi satu kategori -> Lainnya
    assert.strictEqual((await list()).uncategorized, 4);
    assert.strictEqual((await json("POST", "/api/stickers/bulk-move", {})).status, 400, "tanpa ids/scope ditolak");

    // --- hapus massal ---
    all = (await list()).stickers;
    let d = await json("POST", "/api/stickers/bulk-delete", { ids: [all[0].id, all[1].id, "tidakada"] }); assert.strictEqual(d.body.deleted, 2);
    assert.strictEqual(diskFiles().length, 2, "file stiker terhapus dari disk");
    await json("POST", "/api/stickers/bulk-move", { scope: "none", categoryId: c1 });
    d = await json("POST", "/api/stickers/bulk-delete", { scope: c1 }); assert.strictEqual(d.body.deleted, 2); assert.strictEqual(d.body.stickers.length, 0);
    assert.strictEqual(diskFiles().length, 0);

    // --- hapus kategori: bawaan (stiker pindah) vs ikut dihapus ---
    await up([["a.png", 1], ["b.png", 1]], c1);
    d = await json("DELETE", `/api/sticker-categories/${c1}`); assert.strictEqual(d.body.removedStickers, 0);
    assert.strictEqual(d.body.stickers.length, 2); assert.strictEqual(d.body.uncategorized, 2);
    const c3 = (await json("POST", "/api/sticker-categories", { label: "Natal" })).body.created;
    await up([["c.png", 1]], c3);
    d = await json("DELETE", `/api/sticker-categories/${c3}?withStickers=1`); assert.strictEqual(d.body.removedStickers, 1);
    assert.strictEqual(d.body.stickers.length, 2); assert.strictEqual(diskFiles().length, 2);

    // --- hapus semua kategori (+ stikernya) ---
    const c4 = (await json("POST", "/api/sticker-categories", { label: "K4" })).body.created;
    const c5 = (await json("POST", "/api/sticker-categories", { label: "K5" })).body.created;
    await up([["d.png", 1]], c4); await up([["e.png", 1]], c5);
    assert.strictEqual((await json("POST", "/api/sticker-categories/bulk-delete", {})).status, 400);
    d = await json("POST", "/api/sticker-categories/bulk-delete", { ids: [c4] }); assert.strictEqual(d.body.deletedCategories, 1); assert.strictEqual(d.body.stickers.length, 4, "stiker kategori itu pindah, tidak hilang");
    d = await json("POST", "/api/sticker-categories/bulk-delete", { all: true, withStickers: true }); assert.strictEqual(d.body.categories.length, 0); assert.strictEqual(d.body.removedStickers, 0 + 1 /* e.png di K5 */);
    // hapus SEMUA stiker
    d = await json("POST", "/api/stickers/bulk-delete", { scope: "all" }); assert.strictEqual(d.body.stickers.length, 0); assert.strictEqual(diskFiles().length, 0);

    console.log("ok  stickers-manage: ganti/lewati/tambah, pindah massal, hapus massal, hapus kategori (+stiker), hapus semua");
    done(0);
  } catch (e) { console.error("GAGAL:", e.message, "\n", log.split("\n").slice(-8).join("\n")); done(1); }
})();
