import React, { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import TemplatePreview from "./TemplatePreview";
import appConfig from "../config/appConfig";
import { useTr } from "../i18n";

/**
 * Galeri "Lihat semua template": semua template tampil utuh (tidak terpotong) dalam grid yang digulir ke bawah.
 * groups = [{ id, label, templates: [...] }]. Kalau lebih dari satu kelompok, ada tab penyaring ("Semua" + tiap kelompok), seperti pemilih stiker.
 * onPick(template, groupId) dipanggil saat tamu mengetuk template; onClose menutup galeri.
 */
// Animasi hanya opacity/transform (murah untuk PC lemah); tanpa blur latar.
const CSS = `@keyframes tgFade{from{opacity:0}to{opacity:1}}@keyframes tgPop{from{opacity:0;transform:translateY(14px) scale(.985)}to{opacity:1;transform:none}}
.tg-fade{animation:tgFade .16s ease-out}.tg-pop{animation:tgPop .2s cubic-bezier(.2,.8,.2,1)}
.tg-card{transition:transform .14s ease,box-shadow .14s ease}.tg-card:active{transform:scale(.97)}
@media (prefers-reduced-motion:reduce){.tg-fade,.tg-pop{animation:none}}`;
export default function TemplateGallery({ groups, selectedId, onPick, onClose, title }) {
  const tr = useTr();
  title = title || tr("Semua Template", { id: "Semua Template", en: "All Templates" });
  const [tab, setTab] = useState("all");
  const multi = groups.length > 1;
  const shown = useMemo(() => {
    const g = tab === "all" ? groups : groups.filter((x) => x.id === tab);
    return g.flatMap((x) => x.templates.map((t) => ({ t, gid: x.id })));
  }, [groups, tab]);
  const free = !!appConfig.settings?.payment?.free;
  const pill = (active) => ({
    background: active ? "rgb(var(--pop-accent))" : "rgb(var(--pop-accent-soft))", color: "rgb(var(--pop-dark))", border: "1px solid #000", borderRadius: 9999,
    fontWeight: 800, padding: "0.5em 1.1em", fontSize: "clamp(13px, 2.2vh, 24px)", whiteSpace: "nowrap", cursor: "pointer",
  });
  // Portal ke body: di layar "dalam kategori" galeri berada di dalam panggung (transform) sehingga fixed/inset-0 hanya selebar panggung -> bayangan & latar terpotong
  return createPortal(
    <>
    <style>{CSS}</style>
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-[2.5vmin] bg-black/[.18] tg-fade" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} role="dialog" aria-modal="true">
      <div className="tg-pop flex flex-col w-full h-full max-w-[1800px] bg-white rounded-[3vmin] overflow-hidden" style={{ boxShadow: "0 0 0 1px rgba(16,24,40,.08), 0 0 22px rgba(16,24,40,.20), 0 14px 36px -4px rgba(16,24,40,.32), 0 0 0 1px rgba(16,24,40,.06)" }}>
        <div className="flex items-center gap-[1.5vmin] px-[3vmin] py-[2vmin] bg-pop-accent border-b border-black">
          <h2 className="font-extrabold text-pop-dark shrink-0" style={{ fontSize: "clamp(16px, 3vh, 34px)" }}>{title}</h2>
          {multi && (
            <div className="flex gap-[1vmin] overflow-x-auto min-w-0 flex-1" style={{ scrollbarWidth: "none" }}>
              <button type="button" onClick={() => setTab("all")} style={pill(tab === "all")}>{tr("Semua", { id: "Semua", en: "All" })}</button>
              {groups.map((g) => <button key={g.id} type="button" onClick={() => setTab(g.id)} style={pill(tab === g.id)}>{g.label}</button>)}
            </div>
          )}
          {!multi && <div className="flex-1" />}
          <button type="button" onClick={onClose} aria-label={tr("Tutup", { id: "Tutup", en: "Close" })} className="shrink-0 rounded-full border border-black text-white font-extrabold" style={{ background: "var(--red)", color: "rgb(var(--pop-on-pink))", width: "clamp(36px, 6vh, 64px)", height: "clamp(36px, 6vh, 64px)", fontSize: "clamp(18px, 3.4vh, 38px)", lineHeight: 1 }}>×</button>
        </div>
        <div className="flex-1 overflow-y-auto p-[3vmin]" style={{ touchAction: "pan-y", scrollbarWidth: "thin" }}>
          {shown.length === 0 ? (
            <p className="text-center text-[#556070] py-10">{tr("Belum ada template.", { id: "Belum ada template.", en: "No templates yet." })}</p>
          ) : (
            <div className="grid gap-[3vmin]" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(44vw, 32vh), 1fr))" }}>
              {shown.map(({ t, gid }) => {
                const ratio = (t.canvasWidth || 1200) / (t.canvasHeight || 1800);
                const picked = selectedId === t.id;
                return (
                  <div key={t.id + ":" + gid} className="flex flex-col items-center self-start">
                    <button type="button" onClick={() => onPick(t, gid)} className="tg-card relative p-0 border-0 bg-transparent overflow-hidden"
                      style={{ boxShadow: "0 2px 6px rgba(16,24,40,.14), 0 8px 18px -8px rgba(16,24,40,.28)", aspectRatio: String(ratio), width: ratio >= 1 ? "100%" : `min(100%, calc(36vh * ${ratio}))`, // portrait dibatasi tinggi 36vh; landscape selebar kolom
                        outline: picked ? "0.6vmin solid var(--red)" : "none", outlineOffset: "0.6vmin", borderRadius: 10 }}>
                      <TemplatePreview template={t} className="w-full h-full" style={{ width: "100%" }} />
                    </button>
                    {t.price > 0 && !free && <span className="mt-[1.4vmin] text-pop-dark" style={{ fontFamily: "var(--pop-font-mono)", fontWeight: 700, fontSize: "clamp(12px, 2vh, 22px)" }}>Rp {t.price.toLocaleString("id-ID")}</span>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex justify-center py-[2.6vmin] border-t border-[#D5DCE4] bg-[#F4F7FA]">
          <button type="button" onClick={onClose} className="rounded-full border border-black font-extrabold italic" style={{ background: "var(--red)", color: "rgb(var(--pop-on-pink))", padding: "0.6em 2.4em", fontSize: "clamp(14px, 2.6vh, 30px)" }}>{tr("TUTUP", { id: "TUTUP", en: "CLOSE" })}</button>
        </div>
      </div>
    </div>
  </>,
    document.body
  );
}
