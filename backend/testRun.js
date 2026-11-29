// ==========================================================
// Uji coba alur penuh: satu "proses uji" aktif pada satu waktu.
//  - start(): admin / Remote memulai uji -> dapat id acak (pengganti token untuk melapor dari layar kiosk).
//  - Layar kiosk menjalankan alur (Start -> ... -> Hasil) dan melapor tiap langkah ke /api/test-run/:id/report.
//  - Sesi uji memakai id "TEST-<idUji>-xxxx": server mengenalinya dan TIDAK mengirimnya ke kasir / laporan / izin sosmed.
//    Unggah ke galeri hanya kalau dipilih, dan nomor transaksinya "UJICOBA-..." sehingga mudah dikenali di galeri.
// ==========================================================
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const config = require("./config");

const TTL_MS = 25 * 60 * 1000;      // uji otomatis dihentikan kalau tidak selesai
const MAX_STEPS = 60;
const PAYMENT = ["skip", "qris"];
const PHOTO = ["ask", "auto", "manual"];

const runs = new Map();              // id -> run (aktif + beberapa yang terakhir, untuk mengenali sesi uji yang masih mengunggah)
let activeId = null;
const file = () => path.join(config.dataDir, "test-run-last.json");

function normOptions(o = {}) {
  return {
    payment: PAYMENT.includes(o.payment) ? o.payment : "skip",   // skip = gratis; qris = pembayaran QRIS (hanya kalau gateway Sandbox/simulasi)
    photo: PHOTO.includes(o.photo) ? o.photo : "ask",            // ask = tester memilih otomatis/manual saat sesi foto
    gallery: o.gallery === true,
    print: o.print === true,
  };
}
const clip = (s, n) => String(s ?? "").slice(0, n);

function expireIfNeeded() {
  const r = activeId && runs.get(activeId);
  if (r && Date.now() - r.startedAt > TTL_MS) finish(r.id, "expired");
}
function active() { expireIfNeeded(); return activeId ? runs.get(activeId) || null : null; }

function start(options, by) {
  const cur = active();
  if (cur) finish(cur.id, "replaced");
  const id = crypto.randomBytes(5).toString("hex");
  const run = { id, options: normOptions(options), by: clip(by, 40), startedAt: Date.now(), status: "running", steps: [], finishedAt: null, note: "" };
  runs.set(id, run);
  activeId = id;
  for (const [k, v] of runs) if (runs.size > 6 && k !== activeId && v.status !== "running") runs.delete(k);
  return view(run);
}

/** Catat satu langkah: { key, label, status: ok|fail|skip|info, ms, detail }. Langkah dengan key sama diperbarui. */
function report(id, step) {
  const r = runs.get(id);
  if (!r || r.status !== "running") return null;
  const s = { key: clip(step.key, 30), label: clip(step.label, 80), status: ["ok", "fail", "skip", "info"].includes(step.status) ? step.status : "info", ms: Math.max(0, Math.min(3600000, Number(step.ms) || 0)), detail: clip(step.detail, 300), at: Date.now() };
  if (!s.key) return null;
  const i = r.steps.findIndex((x) => x.key === s.key);
  if (i >= 0) r.steps[i] = s; else if (r.steps.length < MAX_STEPS) r.steps.push(s);
  return view(r);
}

function finish(id, how) {
  const r = runs.get(id);
  if (!r || r.status !== "running") return r ? view(r) : null;
  r.finishedAt = Date.now();
  r.status = how === "done" ? (r.steps.some((s) => s.status === "fail") ? "failed" : "passed") : how; // stopped | expired | replaced
  if (activeId === id) activeId = null;
  try { fs.writeFileSync(file(), JSON.stringify(view(r))); } catch { /* laporan tidak tersimpan: tidak mengganggu */ }
  return view(r);
}

function view(r) {
  return { id: r.id, options: r.options, by: r.by, startedAt: r.startedAt, finishedAt: r.finishedAt, status: r.status, steps: r.steps };
}
function last() {
  const a = active();
  if (a) return view(a);
  let newest = null;
  for (const r of runs.values()) if (!newest || r.startedAt > newest.startedAt) newest = r;
  if (newest) return view(newest);
  try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return null; }
}

/** Id sesi uji: TEST-<idUji>-<acak>. Dikenali hanya kalau idUji itu memang pernah dibuat server ini (aktif atau baru selesai). */
function runOfSession(sessionId) {
  const m = /^TEST-([0-9a-f]{10})-[A-Za-z0-9]{4,40}$/.exec(String(sessionId ?? ""));
  return m ? runs.get(m[1]) || null : null;
}
const isTestSession = (sessionId) => !!runOfSession(sessionId);
/** Boleh diunggah ke galeri? Hanya kalau uji itu memilih "galeri". */
const galleryAllowed = (sessionId) => runOfSession(sessionId)?.options.gallery === true;

module.exports = { start, report, finish, active, last, view, isTestSession, galleryAllowed, normOptions, runOfSession };
