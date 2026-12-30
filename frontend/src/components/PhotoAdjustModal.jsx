import React, { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { useTr } from "../i18n";
import FilteredImg from "./FilteredImg";
import AdjustedPhoto from "./AdjustedPhoto";
import { ADJ_MAX, clampAdjust, isNeutral, overflowFrac } from "../utils/photoAdjust";

/**
 * Jendela "Zoom / Geser": tamu memperbesar dan menggeser foto di dalam slot template.
 *  - geser foto dengan jari / mouse, cubit dua jari atau roda mouse untuk zoom, atau tombol − / + dan penggeser
 *  - bisa pindah antar slot lewat nomor di atas; hasilnya tersimpan per slot (editorState.adjust)
 * @param slots   [{ n, aspect, url, radius }]  slot yang punya foto (n = nomor slot)
 */
export default function PhotoAdjustModal({ slots, startSlot, adjust, filterId, mirror, onChange, onClose }) {
  const tr = useTr();
  const [cur, setCur] = useState(() => (slots.some((s) => s.n === startSlot) ? startSlot : slots[0]?.n));
  const slot = slots.find((s) => s.n === cur) ?? slots[0];
  const [photoAR, setPhotoAR] = useState(null);
  const [a, setA] = useState({ z: 1, tx: 0, ty: 0 });
  const [full, setFull] = useState(true); // bawaan: foto utuh + bingkai slot (area gelap di luar bingkai = terpotong); tombol untuk melihat hasil di slot
  const boxRef = useRef(null);
  const pts = useRef(new Map());
  const gest = useRef(null);
  const live = useRef(a); live.current = a;

  // Muat foto untuk tahu rasio aslinya (batas geser bergantung padanya)
  useEffect(() => {
    if (!slot) return undefined;
    let dead = false;
    setPhotoAR(null);
    const im = new Image();
    im.onload = () => { if (!dead) setPhotoAR(im.naturalWidth / (im.naturalHeight || 1)); };
    im.src = slot.url;
    return () => { dead = true; };
  }, [slot?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ganti slot -> muat pengaturan tersimpan slot itu
  useEffect(() => { setA(adjust?.[cur] ? { z: adjust[cur].z || 1, tx: adjust[cur].tx || 0, ty: adjust[cur].ty || 0 } : { z: 1, tx: 0, ty: 0 }); }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!slot) return null;
  const AR = slot.aspect || 1;
  const pAR = photoAR || AR;
  const cwF = pAR > AR ? pAR / AR : 1, chF = pAR > AR ? 1 : AR / pAR;
  const clamp = (v) => clampAdjust(v, AR, pAR);
  const commit = (v) => onChange(cur, isNeutral(v) ? null : v);
  const apply = (v, save = false) => { const c = clamp(v); setA(c); if (save) commit(c); return c; };
  const setZoom = (z, save) => apply({ ...live.current, z }, save);

  const down = (e) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const r = boxRef.current.getBoundingClientRect();
    if (pts.current.size === 2) {
      const [p, q] = [...pts.current.values()];
      gest.current = { mode: "pinch", d0: Math.hypot(p.x - q.x, p.y - q.y) || 1, z0: live.current.z };
    } else gest.current = { mode: "pan", x0: e.clientX, y0: e.clientY, tx0: live.current.tx, ty0: live.current.ty, w: r.width, h: r.height };
  };
  const move = (e) => {
    if (!pts.current.has(e.pointerId) || !gest.current) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gest.current;
    if (g.mode === "pinch" && pts.current.size >= 2) {
      const [p, q] = [...pts.current.values()];
      apply({ ...live.current, z: g.z0 * (Math.hypot(p.x - q.x, p.y - q.y) / g.d0) });
    } else if (g.mode === "pan") {
      const dx = (e.clientX - g.x0) / g.w, dy = (e.clientY - g.y0) / g.h;
      if (full) apply({ ...live.current, tx: g.tx0 - dx * live.current.z * cwF, ty: g.ty0 - dy * live.current.z * chF });
      else apply({ ...live.current, tx: g.tx0 + dx, ty: g.ty0 + dy });
    }
  };
  const up = (e) => {
    pts.current.delete(e.pointerId);
    if (pts.current.size === 0) { gest.current = null; commit(live.current); }
    else if (pts.current.size === 1) { // dari cubit kembali ke geser satu jari
      const [p] = [...pts.current.values()], r = boxRef.current.getBoundingClientRect();
      gest.current = { mode: "pan", x0: p.x, y0: p.y, tx0: live.current.tx, ty0: live.current.ty, w: r.width, h: r.height };
    }
  };
  const wheel = (e) => setZoom(live.current.z * Math.exp(-e.deltaY * 0.0015), true);

  const { fx, fy } = overflowFrac(a.z, AR, pAR);
  // Bingkai slot di atas foto utuh (pecahan lebar/tinggi foto)
  const wF = 1 / (a.z * cwF), hF = 1 / (a.z * chF);
  const winL = 0.5 - a.tx / (a.z * cwF) - wF / 2, winT = 0.5 - a.ty / (a.z * chF) - hF / 2;
  const canPan = fx > 0.001 || fy > 0.001;
  const btn = "px-5 py-3 rounded-full font-bold text-[18px] border-2 border-black/80";
  const round = { width: 56, height: 56, borderRadius: "50%", border: "2px solid #000", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center" };

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center p-3" style={{ background: "rgba(0,0,0,.78)" }} role="dialog" aria-label={tr("Zoom dan geser foto", { id: "Zoom dan geser foto", en: "Zoom and pan photo" })}>
      <div className="modal-card flex flex-col items-center gap-3 p-4" style={{ maxWidth: "94vw", maxHeight: "96vh", overflowY: "auto" }}>
        <p className="display-h3" style={{ margin: 0 }}>{tr("Zoom & geser foto", { id: "Zoom & geser foto", en: "Zoom & pan photo" })}</p>
        {slots.length > 1 && (
          <div className="flex gap-2 flex-wrap justify-center">
            {slots.map((s) => (
              <button key={s.n} type="button" onClick={() => setCur(s.n)} aria-pressed={s.n === cur}
                style={{ width: 52, height: 52, borderRadius: "50%", border: "2px solid #000", fontWeight: 800, fontSize: 22, background: s.n === cur ? "rgb(var(--pop-pink))" : "#fff", color: s.n === cur ? "#fff" : "#222" }}>{s.n + 1}</button>
            ))}
          </div>
        )}
        {/* Jendela slot: persis bentuk slot di template — atau, kalau "Lihat seluruh foto" aktif, foto utuh dengan bingkai slot */}
        {full ? (
          <div ref={boxRef} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel}
            style={{ position: "relative", overflow: "hidden", aspectRatio: String(pAR), width: `min(86vw, calc(44vh * ${pAR}))`, maxWidth: "100%", background: "#222", touchAction: "none", cursor: "grab", userSelect: "none" }}>
            <FilteredImg src={slot.url} filterId={filterId} mirror={mirror} style={{ width: "100%", height: "100%", objectFit: "fill", display: "block", pointerEvents: "none" }} />
            <div style={{ position: "absolute", left: `${winL * 100}%`, top: `${winT * 100}%`, width: `${wF * 100}%`, height: `${hF * 100}%`, boxSizing: "border-box", border: "2px solid rgba(255,255,255,.9)", boxShadow: "0 0 0 9999px rgba(0,0,0,.5)", pointerEvents: "none", borderRadius: 6 }} />
          </div>
        ) : (
        <div ref={boxRef} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel}
          style={{ position: "relative", overflow: "hidden", aspectRatio: String(AR), width: `min(86vw, calc(44vh * ${AR}))`, maxWidth: "100%", background: "#222", borderRadius: slot.radius || 0, border: "3px solid rgb(var(--pop-pink))", touchAction: "none", cursor: canPan ? "grab" : "default", userSelect: "none" }}>
          <AdjustedPhoto url={slot.url} slotAR={AR} adj={a} radius={0} mirror={mirror} filterId={filterId} />
        </div>
        )}
        <button type="button" className={btn} style={{ background: full ? "#111" : "#fff", color: full ? "#fff" : "#000", padding: "8px 18px", fontSize: 16 }} onClick={() => setFull((v) => !v)}>
          {full ? tr("Lihat hasil di slot", { id: "Lihat hasil di slot", en: "See result in slot" }) : tr("Lihat seluruh foto", { id: "Lihat seluruh foto", en: "See whole photo" })}
        </button>
        <p style={{ margin: 0, fontSize: 15, color: "rgb(var(--pop-muted))", textAlign: "center" }}>
          {full ? tr("Bagian terang (bingkai putih) masuk slot · bagian gelap terpotong · geser bingkai dengan jari, zoom dengan tombol +/− atau cubit", { id: "Bagian terang (bingkai putih) masuk slot · bagian gelap terpotong · geser bingkai dengan jari, zoom dengan tombol +/− atau cubit", en: "The bright part (white frame) goes in the slot · the dark part is cropped · drag the frame with your finger, zoom with the +/− buttons or pinch" }) : a.z <= 1.005 && !canPan ? tr("Perbesar dulu untuk menggeser foto", { id: "Perbesar dulu untuk menggeser foto", en: "Zoom in first to move the photo" }) : canPan ? tr("Geser foto dengan jari · cubit atau tombol +/− untuk zoom", { id: "Geser foto dengan jari · cubit atau tombol +/− untuk zoom", en: "Drag the photo with your finger · pinch or use +/− to zoom" }) : tr("Geser tidak diperlukan", { id: "Geser tidak diperlukan", en: "No panning needed" })}
        </p>
        <div className="flex items-center gap-3 w-full" style={{ maxWidth: 420 }}>
          <button type="button" aria-label={tr("Perkecil", { id: "Perkecil", en: "Zoom out" })} onClick={() => setZoom(live.current.z - 0.25, true)} style={round}><Minus size={26} /></button>
          <input type="range" min={1} max={ADJ_MAX} step={0.01} value={a.z} aria-label={tr("Zoom", { id: "Zoom", en: "Zoom" })} onChange={(e) => setZoom(Number(e.target.value))} onPointerUp={() => commit(live.current)} onKeyUp={() => commit(live.current)} style={{ flex: 1, accentColor: "rgb(var(--pop-pink))", height: 36 }} />
          <button type="button" aria-label={tr("Perbesar", { id: "Perbesar", en: "Zoom in" })} onClick={() => setZoom(live.current.z + 0.25, true)} style={round}><Plus size={26} /></button>
          <span style={{ width: 52, textAlign: "right", fontWeight: 700 }}>{Math.round(a.z * 100)}%</span>
        </div>
        <div className="flex gap-3">
          <button type="button" className={btn} style={{ background: "#fff" }} disabled={isNeutral(a)} onClick={() => { setA({ z: 1, tx: 0, ty: 0 }); onChange(cur, null); }}>{tr("Reset", { id: "Reset", en: "Reset" })}</button>
          <button type="button" className={btn} style={{ background: "rgb(var(--pop-pink))", color: "#fff" }} onClick={() => { commit(live.current); onClose(); }}>{tr("Selesai", { id: "Selesai", en: "Done" })}</button>
        </div>
      </div>
    </div>
  );
}
