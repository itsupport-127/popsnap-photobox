// Salinan folder event: _asli tidak ikut disalin; ganti template menyegarkan salinan file yang berubah.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const ef = require("../eventFolders");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "evref-"));
const src = path.join(root, "2026-01-01", "S1"); fs.mkdirSync(path.join(src, "_asli"), { recursive: true }); fs.mkdirSync(path.join(src, "raw"));
fs.writeFileSync(path.join(src, "final.png"), "LAMA"); fs.writeFileSync(path.join(src, "raw", "shot-1.jpg"), "r");
fs.writeFileSync(path.join(src, "_asli", "final.png"), "ASLI"); fs.writeFileSync(path.join(src, "_asli", "manifest.json"), "{}");
ef.mirrorSession({ outRoot: root, eventName: "Nikah", srcDir: src });
const dst = path.join(root, "_EVENT", "Nikah", "2026-01-01_S1");
assert.ok(fs.existsSync(path.join(dst, "final.png")) && fs.existsSync(path.join(dst, "raw", "shot-1.jpg")));
assert.ok(!fs.existsSync(path.join(dst, "_asli")), "_asli tidak disalin ke folder event");
// ganti template: file lama dipindah, file baru ditulis (inode baru) -> salinan event harus ikut baru
fs.renameSync(path.join(src, "final.png"), path.join(src, "_asli", "final-lama.png")); fs.writeFileSync(path.join(src, "final.png"), "BARU");
assert.strictEqual(fs.readFileSync(path.join(dst, "final.png"), "utf8"), "LAMA", "sebelum disegarkan masih versi lama");
assert.strictEqual(ef.refreshFiles({ outRoot: root, eventName: "Nikah", srcDir: src, names: ["final.png", "_asli", "tidak-ada.png"] }), 1);
assert.strictEqual(fs.readFileSync(path.join(dst, "final.png"), "utf8"), "BARU");
assert.ok(!fs.existsSync(path.join(dst, "_asli")));
fs.rmSync(root, { recursive: true, force: true });
console.log("ok  event-refresh: _asli dilewati, salinan event disegarkan");
