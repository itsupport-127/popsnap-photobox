// Uji: pengaturan tombol "Ganti Bingkai" (display.capture.frameChange): bawaan aktif, bisa dimatikan, nilai ngawur ditolak, sampai ke layar booth.
process.env.PAPYRUS_DATA = require("fs").mkdtempSync(require("os").tmpdir() + "/fc-");
const assert = require("assert");
const settings = require("../settings");

assert.strictEqual(settings.load().display.capture.frameChange, true, "bawaan: aktif");
settings.update({ display: { capture: { frameChange: false } } });
assert.strictEqual(settings.load().display.capture.frameChange, false, "bisa dimatikan");
assert.strictEqual(settings.forKiosk().display.capture.frameChange, false, "sampai ke layar booth");
settings.update({ display: { capture: { frameChange: "ngawur" } } });
assert.strictEqual(settings.load().display.capture.frameChange, false, "nilai bukan boolean ditolak, nilai lama tetap");
settings.update({ display: { capture: { frameChange: true } } });
assert.strictEqual(settings.load().display.capture.frameChange, true);
assert.strictEqual(settings.load().display.capture.hideCancel, false, "hideCancel (Darurat) tidak ikut berubah");
console.log("ok  frame-change-settings");
