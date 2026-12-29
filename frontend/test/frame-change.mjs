// node test/frame-change.mjs : uji alur "Ganti Bingkai" / "Darurat" di sessionMachine (di-bundle dengan vite/rollup-esbuild dulu)
import assert from "node:assert";
import { build } from "vite";
import { pathToFileURL } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "fc-"));
await build({ configFile: false, logLevel: "silent", build: { outDir: dir, emptyOutDir: true, minify: false, lib: { entry: path.resolve("src/state/sessionMachine.js"), formats: ["es"], fileName: "sm" } } });
const out = path.join(dir, "sm.js");
const M = await import(pathToFileURL(out).href);
const { sessionReducer: R, createInitialSession, STATES, canChangeFrame } = M;

const tplA = { id: "A", price: 35000, canvasWidth: 600, canvasHeight: 1800 };
const tplB = { id: "B", price: 35000, canvasWidth: 1800, canvasHeight: 1200 };
let s = createInitialSession();
s = { ...s, state: STATES.TEMPLATE_SELECT, selectedCategory: "strip2", selectedTemplate: tplA, paymentStatus: "pending" };
s = R(s, { type: "PAYMENT_SUCCESS", payload: { sessionId: "S1" } });
assert.equal(s.paidPrice, 35000, "harga bayar tercatat");
s = { ...s, state: STATES.PHOTO_SESSION }; // sampai sesi foto
assert.ok(canChangeFrame(s), "boleh ganti sebelum foto pertama");

// foto sudah diambil -> tidak boleh
assert.ok(!canChangeFrame(R(s, { type: "CAPTURE_SHOT", payload: { photo: "x" } })), "tidak boleh setelah foto pertama");
assert.equal(R(R(s, { type: "CAPTURE_SHOT", payload: { photo: "x" } }), { type: "CHANGE_FRAME" }).state, STATES.PHOTO_SESSION, "CHANGE_FRAME ditolak setelah ada foto");

// ganti bingkai
let c = R(s, { type: "CHANGE_FRAME" });
assert.equal(c.state, STATES.TEMPLATE_CATEGORY);
assert.equal(c.paymentStatus, "paid"); assert.equal(c.sessionId, "S1");
assert.equal(c.frameChange.price, 35000); assert.equal(c.selectedTemplate, null); assert.ok(c.frameChanged);
// TEMPLATE_DONE tanpa pilih template: tetap di tempat
assert.equal(R(c, { type: "TEMPLATE_DONE" }).state, STATES.TEMPLATE_CATEGORY);
c = R(c, { type: "SELECT_CATEGORY", payload: { categoryId: "land" } });
c = R(c, { type: "SELECT_TEMPLATE", payload: { template: tplB } });
assert.equal(c.orientation, "landscape");
const back = R(c, { type: "TEMPLATE_DONE" });
assert.equal(back.state, STATES.PHOTO_SESSION, "langsung ke sesi foto, tanpa bayar lagi");
assert.equal(back.selectedTemplate.id, "B"); assert.equal(back.paymentStatus, "paid"); assert.equal(back.frameChange, null);
assert.equal(back.restartN, 1, "layar sesi foto dibuat baru");
assert.ok(!canChangeFrame(back), "maksimal 1x per pembayaran");

// abort: kembali ke bingkai semula, jatah tidak terpakai
let a = R(R(s, { type: "CHANGE_FRAME" }), { type: "FRAME_CHANGE_ABORT" });
assert.equal(a.state, STATES.PHOTO_SESSION); assert.equal(a.selectedTemplate.id, "A"); assert.equal(a.frameChanged, false); assert.ok(canChangeFrame(a));

// foto yang terlambat selesai setelah pindah layar tidak boleh masuk
assert.equal(R(R(s, { type: "CHANGE_FRAME" }), { type: "CAPTURE_SHOT", payload: { photo: "late" } }).shots.length, 0);

// belum lunas / template tunggal admin -> tidak boleh
assert.ok(!canChangeFrame({ ...s, paymentStatus: "pending" }));
assert.ok(!canChangeFrame({ ...s, autoTemplate: true }));
assert.ok(!canChangeFrame({ ...s, reviewReached: true }));

// Darurat > mulai ulang: foto dibuang, bayar & bingkai tetap
let d = { ...s, shots: ["a", "b"], shotIndex: 2, retakesUsed: 1 };
d = R(d, { type: "RESTART_SESSION" });
assert.equal(d.shots.length, 0); assert.equal(d.shotIndex, 0); assert.equal(d.retakesUsed, 0);
assert.equal(d.state, STATES.PHOTO_SESSION); assert.equal(d.paymentStatus, "paid"); assert.equal(d.selectedTemplate.id, "A"); assert.equal(d.restartN, 1);
// tidak boleh dipakai setelah "Check your photos" / di luar sesi foto
assert.equal(R({ ...s, reviewReached: true, shots: ["a"] }, { type: "RESTART_SESSION" }).shots.length, 1);
assert.equal(R({ ...s, state: STATES.EDITOR, shots: ["a"] }, { type: "RESTART_SESSION" }).shots.length, 1);
console.log("frame-change: semua tes lulus");
