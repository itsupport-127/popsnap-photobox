// Salinan per event: <folder hasil>/_EVENT/<Nama event>/<tanggal>_<id sesi>/... berisi file yang sama dengan arsip normal
// (<folder hasil>/<tanggal>/<id sesi>/). Memakai hard link (tidak memakan ruang disk dobel); kalau gagal, disalin biasa.
// Arsip normal TIDAK berubah, jadi cetak lewat kode, galeri, Sesi belum selesai, dan pembersihan tetap bekerja seperti biasa.
const fs = require("fs"), path = require("path");

const ROOT_NAME = "_EVENT";
const SKIP = new Set(["tangkapan", "sesi.json", "_asli"]); // salinan pengaman & catatan internal tidak perlu di folder event

/** Nama event -> nama folder aman untuk Windows. */
function safeName(name) {
  const s = String(name ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 60);
  return s || "";
}

function linkOrCopy(src, dst) {
  try { fs.linkSync(src, dst); return true; } catch { /* beda drive / tidak didukung */ }
  try { fs.copyFileSync(src, dst); return true; } catch { return false; }
}

/** Sinkronkan satu folder sesi ke folder event. Hanya menambah file yang belum ada. Mengembalikan jumlah file baru. */
function mirrorSession({ outRoot, eventName, srcDir }) {
  const en = safeName(eventName);
  if (!en || !fs.existsSync(srcDir)) return 0;
  const id = path.basename(srcDir), date = path.basename(path.dirname(srcDir));
  const dst = path.join(outRoot, ROOT_NAME, en, `${date}_${id}`);
  let n = 0;
  const walk = (s, d) => {
    let ents = []; try { ents = fs.readdirSync(s, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (SKIP.has(e.name)) continue;
      const sp = path.join(s, e.name), dp = path.join(d, e.name);
      if (e.isDirectory()) { walk(sp, dp); continue; }
      if (!e.isFile() || fs.existsSync(dp)) continue;
      try { fs.mkdirSync(d, { recursive: true }); } catch { return; }
      if (linkOrCopy(sp, dp)) n++;
    }
  };
  walk(srcDir, dst);
  return n;
}

/** Ganti template: timpa salinan file yang berubah (hapus tautan lama lalu tautkan/salin versi baru). */
function refreshFiles({ outRoot, eventName, srcDir, names }) {
  const en = safeName(eventName);
  if (!en || !fs.existsSync(srcDir)) return 0;
  const id = path.basename(srcDir), date = path.basename(path.dirname(srcDir));
  const dst = path.join(outRoot, ROOT_NAME, en, `${date}_${id}`);
  let n = 0;
  for (const name of names) {
    const sp = path.join(srcDir, name), dp = path.join(dst, name);
    if (SKIP.has(name) || !fs.existsSync(sp) || !fs.existsSync(dp)) continue; // hanya file yang memang sudah ada di folder event
    try { fs.rmSync(dp, { force: true }); } catch { continue; }
    if (linkOrCopy(sp, dp)) n++;
  }
  return n;
}

/** Pindahkan folder event saat event diganti namanya. Mengembalikan { moved, note } atau { error } (error = jangan ubah nama; belum ada yang berubah).
 *  sharedWithOther: ada event LAIN dengan nama folder yang sama (folder dipakai bersama) -> folder tidak dipindah. */
function renameEventFolder({ outRoot, oldName, newName, sharedWithOther = false }) {
  const a = safeName(oldName), b = safeName(newName);
  if (!b) return { error: "Nama event tidak valid untuk nama folder." };
  if (a === b) return { moved: false };
  const from = path.join(outRoot, ROOT_NAME, a), to = path.join(outRoot, ROOT_NAME, b);
  if (!a || !fs.existsSync(from)) return { moved: false };
  if (sharedWithOther) return { moved: false, note: `Folder _EVENT/${a} dipakai event lain dengan nama sama, jadi tidak dipindah.` };
  if (fs.existsSync(to)) return { error: `Folder _EVENT/${b} sudah ada. Pakai nama lain, atau gabungkan foldernya manual dulu.` };
  try { fs.renameSync(from, to); return { moved: true }; }
  catch (e) { return { error: `Folder _EVENT/${a} tidak bisa dipindah (${e.code || e.message}). Tutup folder itu di Explorer / program lain lalu coba lagi. Nama event belum diubah.` }; }
}

module.exports = { mirrorSession, refreshFiles, renameEventFolder, safeName, ROOT_NAME };
