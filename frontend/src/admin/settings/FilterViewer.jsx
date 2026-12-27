import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import FilteredImg from "../../components/FilteredImg";

/**
 * Lihat penuh satu filter + pembanding Sebelum/Sesudah (garis pembagi bisa digeser kiri-kanan).
 * list = semua filter, index = filter yang dibuka, src = foto contoh.
 */
export default function FilterViewer({ list, index, src, onIndex, onClose }) {
  const f = list[index];
  const [pos, setPos] = useState(50); // % lebar yang menampilkan "Sebelum" (kiri)
  const box = useRef(null);
  const dragging = useRef(false);

  const go = useCallback((d) => onIndex((index + d + list.length) % list.length), [index, list.length, onIndex]);
  useEffect(() => {
    const k = (e) => { if (e.key === "Escape") onClose(); else if (e.key === "ArrowRight") go(1); else if (e.key === "ArrowLeft") go(-1); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [go, onClose]);

  const move = (e) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    setPos(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
  };
  if (!f) return null;

  const pill = "absolute top-3 px-3 py-1 rounded-full text-[13px] bg-black/55 text-white pointer-events-none select-none";
  const nav = "absolute top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-[#FFFFFF] text-[#E02843] border-2 border-[#E02843] flex items-center justify-center shadow";
  return (
    <div className="fixed inset-0 z-[80] flex flex-col items-center justify-center p-4" style={{ background: "rgba(10,14,22,.88)" }} onClick={onClose} role="dialog" aria-label={`Lihat filter ${f.label}`}>
      <div className="relative flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between w-full text-white">
          <span className="text-[20px]">{f.label} <span className="text-white/60 text-[14px]">{index + 1} / {list.length}</span></span>
          <button type="button" onClick={onClose} aria-label="Tutup" className="w-10 h-10 rounded-full bg-[#FFFFFF] text-[#E02843] border-2 border-[#E02843] flex items-center justify-center"><X size={20} /></button>
        </div>
        <div className="relative">
          {/* Sebelum (foto asli) menentukan ukuran kotak; Sesudah ditumpuk di atasnya dan dipotong di garis pembagi */}
          <div ref={box} className="relative select-none touch-none cursor-ew-resize rounded-lg overflow-hidden"
            onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); move(e); }}
            onPointerMove={(e) => { if (dragging.current) move(e); }}
            onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }}>
            <img src={src} alt="" draggable={false} className="block max-w-[88vw] max-h-[72vh] w-auto h-auto" />
            <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${pos}%)` }}>
              <FilteredImg key={f.id + src} src={src} filterId={f.id} lut={f.lut ?? null} params={f.p} maxSide={1400} className="w-full h-full" style={{ objectFit: "fill" }} />
            </div>
            <div className="absolute top-0 bottom-0 w-[3px] bg-white shadow-[0_0_6px_rgba(0,0,0,.6)] pointer-events-none" style={{ left: `calc(${pos}% - 1.5px)` }}>
              <div className="absolute top-1/2 -translate-y-1/2 -left-[15px] w-9 h-9 rounded-full bg-white border-2 border-[#E02843] text-[#E02843] flex items-center justify-center text-[13px] font-bold">◂▸</div>
            </div>
            <span className={`${pill} left-3`} style={{ opacity: pos > 12 ? 1 : 0 }}>Sebelum</span>
            <span className={`${pill} right-3`} style={{ opacity: pos < 88 ? 1 : 0 }}>Sesudah</span>
          </div>
          {list.length > 1 && <>
            <button type="button" className={`${nav} -left-5`} onClick={() => go(-1)} aria-label="Filter sebelumnya"><ChevronLeft size={22} /></button>
            <button type="button" className={`${nav} -right-5`} onClick={() => go(1)} aria-label="Filter berikutnya"><ChevronRight size={22} /></button>
          </>}
        </div>
        <p className="text-white/70 text-[13px]">Geser garis putih untuk membandingkan. Panah kiri/kanan = ganti filter. Esc = tutup.</p>
      </div>
    </div>
  );
}
