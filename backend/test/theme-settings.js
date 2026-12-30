// Uji: tema (warna / font / gambar per slot) - bawaan kosong, validasi ketat, hapus lewat "", ikut ke layar booth,
// dan daftar id sama dengan frontend/src/theme/slotMeta.js.
process.env.POPSNAP_DATA = process.env.PAPYRUS_DATA = require("fs").mkdtempSync(require("os").tmpdir() + "/theme-");
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const settings = require("../settings");
const IDS = require("../themeSlots");

assert.deepStrictEqual(settings.load().display.theme, { name: "", colors: {}, fonts: {}, images: {} }, "bawaan: tema kosong = POPSNAP bawaan");
console.log("ok  bawaan: tema kosong");

settings.update({ display: { theme: { name: "  Wedding Dina  ", colors: { muted: "#1a7f5a", accent: "#fff8e7" }, fonts: { display: "/uploads/asset-abc.woff2" }, images: { decorSesi: "/uploads/asset-1.png", bg: "/uploads/asset-2.jpg" } } } });
let t = settings.load().display.theme;
assert.strictEqual(t.name, "Wedding Dina");
assert.deepStrictEqual(t.colors, { muted: "#1A7F5A", accent: "#FFF8E7" });
assert.deepStrictEqual(t.fonts, { display: "/uploads/asset-abc.woff2" });
assert.deepStrictEqual(t.images, { decorSesi: "/uploads/asset-1.png", bg: "/uploads/asset-2.jpg" });
assert.deepStrictEqual(settings.forKiosk().display.theme, t, "layar booth menerima tema");
console.log("ok  tersimpan (nama dirapikan, hex jadi huruf besar) dan sampai ke layar booth");

settings.update({ display: { theme: { colors: { muted: "red", flash: "#12345", primary: "#00FF00" }, fonts: { display: "/uploads/asset-x.png", body: "http://evil/x.woff2" }, images: { decorSesi: "http://evil/x.png", decorWelcome: "/uploads/a.woff2", hacker: "/uploads/asset-3.png", logo: "/uploads/asset-4.png" } } } });
t = settings.load().display.theme;
assert.deepStrictEqual(t.colors, { muted: "#1A7F5A", accent: "#FFF8E7" }, "warna tidak valid ditolak, nilai lama tetap; 4 warna lama TIDAK disimpan di tema");
assert.deepStrictEqual(t.fonts, { display: "/uploads/asset-abc.woff2" }, "font harus berekstensi font & dari /uploads");
assert.deepStrictEqual(t.images, { decorSesi: "/uploads/asset-1.png", bg: "/uploads/asset-2.jpg" }, "gambar luar / ekstensi salah / id asing / logo (milik merek) ditolak");
console.log("ok  alamat luar, ekstensi salah, id asing, hex salah ditolak");

settings.update({ display: { startScreen: { stretch: "contain" } } });
assert.deepStrictEqual(settings.load().display.theme.colors.muted, "#1A7F5A", "mengubah pengaturan lain tidak mereset tema");

settings.update({ display: { theme: { colors: { muted: "" }, fonts: { display: "" }, images: { decorSesi: "" } } } });
t = settings.load().display.theme;
assert.deepStrictEqual(t.colors, { accent: "#FFF8E7" }); assert.deepStrictEqual(t.fonts, {}); assert.deepStrictEqual(t.images, { bg: "/uploads/asset-2.jpg" });
console.log("ok  \"\" menghapus satu nilai (kembali ke bawaan), lainnya tetap");

settings.update({ display: { theme: { name: "x".repeat(200) } } });
assert.strictEqual(settings.load().display.theme.name.length, 40);

// id backend == id frontend
const src = fs.readFileSync(path.join(__dirname, "../../frontend/src/theme/slotMeta.js"), "utf8");
const ids = (block) => [...src.slice(src.indexOf(block)).split("];")[0].matchAll(/\bid: "([A-Za-z]+)"/g)].map((m) => m[1]);
assert.deepStrictEqual(ids("export const THEME_COLORS").filter((i) => !IDS.LEGACY_COLOR_IDS.includes(i)), IDS.COLOR_IDS, "id warna tambahan sama");
assert.deepStrictEqual(ids("export const THEME_COLORS").filter((i) => IDS.LEGACY_COLOR_IDS.includes(i)).sort(), [...IDS.LEGACY_COLOR_IDS].sort(), "4 warna lama ada di frontend");
assert.deepStrictEqual(ids("export const THEME_FONTS"), IDS.FONT_IDS, "id font sama");
const slotBlock = src.slice(src.indexOf("export const THEME_SLOTS")).split("\n];")[0];
const feSlots = [...slotBlock.matchAll(/\{ id: "([A-Za-z]+)"(, brand: true)?/g)].filter((m) => !m[2]).map((m) => m[1]);
assert.deepStrictEqual(feSlots, IDS.SLOT_IDS, "id slot gambar sama (kecuali logo = milik merek)");
console.log("ok  id tema backend = frontend");
console.log("theme-settings: SEMUA LULUS");
