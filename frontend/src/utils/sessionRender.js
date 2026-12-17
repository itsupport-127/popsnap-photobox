// Membuat ulang file hasil sebuah sesi dari foto-foto (dan klip Live kalau ada) yang tersimpan di folder arsip.
// Dipakai Admin > Alat > Sesi belum selesai DAN penyelesaian otomatis saat booth menganggur.
// api = { photo(file) -> dataURL, clip(i) -> {frames, shutterT, fps}|null, settings() -> pengaturan }
import { composeImage } from "./composeImage";
import { dataUrlToImageData, encodeGif } from "./gif";
import { photoSlotPlan } from "./templatePhotos";
import { buildAnimatedAssets, buildRevealGif } from "./animate";

export function pickShots(s, count) { // foto per slot template
  let use = s.shots.slice(0, count), slotIdx = use.map((_, i) => i);
  if (s.idx) {
    const bySlot = {};
    for (const x of [...s.shots].sort((a, b) => a.n - b.n)) { const i = s.idx[x.n]; if (i != null && i < count) bySlot[i] = x; }
    if (Object.keys(bySlot).length === count) { slotIdx = [...Array(count).keys()]; use = slotIdx.map((i) => bySlot[i]); }
  }
  return { use, slotIdx };
}

/** -> { url, extras: { printJpeg, gif?, gifPlain?, video?, liveGif? }, liveNote, count } */
export async function renderSession({ s, t, replaceMode = false, unknownTpl = false, api }) {
  const layers = t.layers ?? [];
  const count = Math.max(1, photoSlotPlan(layers).count);
  // Posisi foto asli (retake menimpa posisi yang sama): pakai catatan sesi.json kalau ada, kalau tidak: foto pertama sesuai jumlah slot
  const { use, slotIdx } = pickShots(s, count);
  const photos = await Promise.all(use.map((x) => api.photo(x.file)));
  // Folder yang sudah punya final.png: pakai gambar ASLI itu (bukan susunan ulang) untuk print.jpg
  const url = (s.hasFinal && !replaceMode) ? await api.photo("final.png") : await composeImage({ canvasWidth: t.canvasWidth, canvasHeight: t.canvasHeight, layers, photos, backgroundColor: t.backgroundColor, scale: 1, editorState: { filter: "none", mirror: false, adjust: {}, stickers: [] } });
  // print.jpg: versi JPEG dari hasil (untuk cetak); GIF dari foto-foto sesi (bukan klip live: klip live tidak tersimpan di disk)
  const printJpeg = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => { const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight; const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0); resolve(c.toDataURL("image/jpeg", 0.95)); };
    im.onerror = () => reject(new Error("Gagal membuat print.jpg."));
    im.src = url;
  });
  const localClips = new Map(); // klip milik render ini saja (bukan clipStore global yang dipakai sesi tamu)
  let gifUrl = null, gifPlainUrl = null, videoUrl = null, liveGifUrl = null, liveNote = "";
  const toDataUrl = (blob) => new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = reject; fr.readAsDataURL(blob); });
  // Live / GIF bergerak dari klip yang tersimpan di disk (hanya sesi yang dijepret setelah fitur "Simpan klip Live" aktif, mode webcam)
  if ((s.clips || []).length > 0) {
    try {
      for (const i of slotIdx) { if ((s.clips || []).includes(i)) { const c = await api.clip(i); if (c) localClips.set(i, c); } }
      const st = await api.settings();
      const a = st.animated ?? {};
      const cfg = { fps: a.fps ?? 10, secondsBefore: a.secondsBefore ?? 3, secondsAfter: a.secondsAfter ?? 4, gifWidth: a.gifWidth ?? 480, templateMp4: a.templateMp4, loop: a.loop ?? "pingpong", rawClips: false, rawFormat: a.rawFormat };
      const out = await buildAnimatedAssets({
        session: { selectedTemplate: t, editorState: { filter: "none", mirror: false }, photosForTemplate: slotIdx.map((_, k) => k), shots: photos },
        cfg,
        getClipFn: (i) => localClips.get(i) ?? null,
      });
      if (out.mp4) videoUrl = await toDataUrl(out.mp4);
      else if (out.gif) liveGifUrl = await toDataUrl(out.gif);
      else liveNote = "Klip tersimpan tapi tidak bisa dijadikan Live.";
    } catch (e) { liveNote = "Live gagal dibuat: " + (e?.message || e); }
    finally { localClips.clear(); }
  }
  // GIF: ikut Pengaturan > GIF & Video > Hasil Akhir > "Gaya GIF" (sama dengan layar hasil): template = foto muncul satu per satu DI DALAM template
  // (session.gif), plain = hanya foto bergantian (session.gif), both = keduanya (session.gif di dalam template + gifplain.gif polos).
  // Template 1 slot: GIF polos dari semua jepretan (kalau ada >= 2 dan "GIF dari semua jepretan" tidak dimatikan).
  let R = { gif: true, gifStyle: "template", gifHoldMs: 1800, gifAllTakes: true }, G = {};
  try { const st = await api.settings(); R = { ...R, ...(st.result || {}) }; G = st.gif || {}; } catch { /* pakai bawaan */ }
  const gifW = G.width ?? 480, delay = G.frameDelayMs ?? 600;
  const fromAll = unknownTpl ? s.shots.length >= 2 : use.length < 2 && R.gifAllTakes !== false && s.shots.length >= 2;
  if (R.gif !== false && (use.length >= 2 || fromAll)) {
    try {
      const style = fromAll ? "plain" : R.gifStyle;
      const plainSrc = fromAll ? await Promise.all(s.shots.slice(0, 12).map((x) => api.photo(x.file))) : photos;
      const plain = async () => toDataUrl(await encodeGif(await Promise.all(plainSrc.map((u) => dataUrlToImageData(u, gifW))), delay));
      if (style === "plain") gifUrl = await plain();
      else {
        const main = await buildRevealGif({ template: t, chosen: photos, editorState: { filter: "none", mirror: false }, width: Math.min(gifW, 600), delayMs: delay, holdMs: R.gifHoldMs ?? 1800 });
        if (main) gifUrl = await toDataUrl(main);
        if (style === "both") gifPlainUrl = await plain();
      }
    } catch { /* GIF opsional: hasil foto tetap disimpan */ }
  }
  const extras = { printJpeg, ...(gifUrl ? { gif: gifUrl } : {}), ...(gifPlainUrl ? { gifPlain: gifPlainUrl } : {}), ...(videoUrl ? { video: videoUrl } : {}), ...(liveGifUrl ? { liveGif: liveGifUrl } : {}) };
  return { url, extras, liveNote, count, videoUrl };
}
