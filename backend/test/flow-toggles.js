// Uji pengaturan alur: stiker / check foto / mirror (default & pilihan tamu) tersaring benar.  node test/flow-toggles.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert");
process.env.POPSNAP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-flow-"));
const S = require("../settings");
let g = S.load().general;
assert.strictEqual(g.editorStickers, true); assert.strictEqual(g.checkPhotos, true); assert.strictEqual(g.mirrorDefault, "camera"); assert.strictEqual(g.mirrorChoice, true);
S.update({ general: { editorStickers: false, checkPhotos: false, mirrorDefault: "on", mirrorChoice: false } });
g = S.load().general;
assert.strictEqual(g.editorStickers, false); assert.strictEqual(g.checkPhotos, false); assert.strictEqual(g.mirrorDefault, "on"); assert.strictEqual(g.mirrorChoice, false);
S.update({ general: { mirrorDefault: "ngawur" } });
assert.strictEqual(S.load().general.mirrorDefault, "on", "nilai tidak valid ditolak, nilai lama tetap");
assert.strictEqual(S.forKiosk().general.checkPhotos, false, "kiosk menerima pengaturan");
console.log("ok  flow-toggles");
process.exit(0);
