import React, { useEffect, useState } from "react";
import FilteredImg from "./FilteredImg";

// Rasio asli foto (lebar / tinggi), di-cache per alamat supaya pratinjau tidak berkedip tiap render.
const arCache = new Map();
export function useNaturalAR(url) {
  const [ar, setAr] = useState(() => arCache.get(url) ?? null);
  useEffect(() => {
    if (!url) return undefined;
    if (arCache.has(url)) { setAr(arCache.get(url)); return undefined; }
    let dead = false;
    const im = new Image();
    im.onload = () => {
      const v = im.naturalWidth / (im.naturalHeight || 1);
      if (arCache.size > 60) arCache.delete(arCache.keys().next().value);
      arCache.set(url, v);
      if (!dead) setAr(v);
    };
    im.src = url;
    return () => { dead = true; };
  }, [url]);
  return ar;
}

/**
 * Foto di dalam slot dengan Zoom & geser — SAMA dengan hasil akhir (composeImage.drawImageCover).
 * Foto digambar utuh seukuran "cover" (bisa lebih lebar / tinggi dari slot), baru digeser & diperbesar, lalu dipotong tepi slot.
 * (Dulu foto sudah dipotong seukuran slot lebih dulu, jadi digeser = muncul celah kosong di sisi lain.)
 * @param adj {z,tx,ty}  tx/ty = pecahan lebar/tinggi SLOT (lihat utils/photoAdjust.js)
 */
export default function AdjustedPhoto({ url, slotAR, adj, radius, mirror, filterId, filter }) {
  const natural = useNaturalAR(url);
  const pAR = natural || slotAR;
  const cw = pAR > slotAR ? pAR / slotAR : 1;   // lebar foto "cover" dibanding lebar slot
  const ch = pAR > slotAR ? 1 : slotAR / pAR;   // tinggi foto "cover" dibanding tinggi slot
  const z = adj?.z || 1, tx = adj?.tx || 0, ty = adj?.ty || 0;
  const img = filterId !== undefined
    ? <FilteredImg src={url} filterId={filterId} mirror={mirror} style={{ width: "100%", height: "100%", objectFit: "fill", display: "block", pointerEvents: "none" }} />
    : <img src={url} alt="" draggable={false} style={{ width: "100%", height: "100%", objectFit: "fill", display: "block", filter, transform: mirror ? "scaleX(-1)" : undefined, pointerEvents: "none" }} />;
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: radius, pointerEvents: "none" }}>
      <div style={{
        position: "absolute", width: `${cw * 100}%`, height: `${ch * 100}%`, left: `${(1 - cw) * 50}%`, top: `${(1 - ch) * 50}%`,
        transformOrigin: "center", transform: `translate(${(tx * 100) / cw}%, ${(ty * 100) / ch}%) scale(${z})`,
      }}>{img}</div>
    </div>
  );
}
