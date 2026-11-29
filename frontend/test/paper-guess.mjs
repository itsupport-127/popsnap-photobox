// node test/paper-guess.mjs : tebakan kertas dari ukuran gambar
import assert from "node:assert";
import { guessPaperFromImage } from "../src/admin/paperGuess.js";
const PAPERS = [{ id: "2x6", label: "2 x 6 (strip)", w: 2, h: 6 }, { id: "4x6", label: "4 x 6 (4R)", w: 4, h: 6 }, { id: "5x7", label: "5 x 7", w: 5, h: 7 }, { id: "6x8", label: "6 x 8", w: 6, h: 8 }, { id: "8x10", label: "8 x 10", w: 8, h: 10 }, { id: "a4", label: "A4", w: 8.27, h: 11.69 }, { id: "custom", label: "Custom" }];
const g = (w, h) => guessPaperFromImage(w, h, PAPERS, [150, 200, 300, 600]);
const pick = (r) => [r.paperSize, r.orientation, r.dpi];
assert.deepStrictEqual(pick(g(1796, 1206)), ["4x6", "landscape", 300], "postcard papyrus 1796x1206");
assert.deepStrictEqual(pick(g(1205, 1796)), ["4x6", "portrait", 300], "papyrus 2 strip 1205x1796");
assert.deepStrictEqual(pick(g(1800, 1200)), ["4x6", "landscape", 300]);
assert.deepStrictEqual(pick(g(600, 1800)), ["2x6", "portrait", 300], "strip 2x6");
assert.deepStrictEqual(pick(g(1200, 1800)), ["4x6", "portrait", 300]);
assert.deepStrictEqual(pick(g(600, 900)), ["4x6", "portrait", 150], "4x6 pada 150 dpi");
assert.deepStrictEqual(pick(g(2480, 3508)), ["a4", "portrait", 300], "A4 300 dpi");
const c = g(1000, 1000); assert.deepStrictEqual([c.paperSize, c.customW, c.customH], ["custom", 1000, 1000], "persegi -> custom");
assert.strictEqual(g(0, 5), null);
console.log("ok  tebakan kertas dari gambar: 4x6 / 2x6 / A4, orientasi, dpi, custom untuk rasio tak dikenal");
