import React, { useEffect, useMemo, useRef, useState } from "react";
import useUnsavedGuard from "./useUnsavedGuard";
import { getAdminSettings, saveAdminSettings, uploadSettingsAsset, cleanupAssets, API_BASE } from "../services/settingsService";
import { defaultSlotAsset } from "../theme/defaults";
import { Btn, Card, Notice, Page, SaveBar, useSavedFlag } from "./ui";
import { toast } from "./feedback";
import { THEME_COLORS, THEME_FONTS, THEME_SLOTS } from "../theme/slotMeta";
import { previewTheme, refreshTheme } from "../state/theme";
import { readZip, makeZip } from "../theme/zip";

const EMPTY = { name: "", colors: {}, fonts: {}, images: {} };
const GROUPS = [...new Set(THEME_SLOTS.map((s) => s.group))];
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf" };
const ext = (n) => (String(n).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";
const baseName = (n) => String(n).split("/").pop().replace(/\.[^.]+$/, "").toLowerCase();
const full = (p) => (p ? `${API_BASE}${p}` : "");

function loadSize(url) {
  return new Promise((res) => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => res(null); i.src = url; });
}
/** Cek gambar terhadap slot: rasio harus sama (toleransi 3%). Ukuran lebih kecil = peringatan ketajaman. */
const RATIO_BAD = 0.1; // selisih rasio > 10% ditolak (3-10% hanya peringatan)
const ratioOff = (slot, size) => Math.abs(size.w / size.h - slot.w / slot.h) / (slot.w / slot.h);
async function bytesSize(data, x) { // ukuran piksel dari byte gambar, sebelum diunggah
  try { const bmp = await createImageBitmap(new Blob([data], { type: MIME[x] })); const r = { w: bmp.width, h: bmp.height }; bmp.close?.(); return r; } catch { return null; }
}
const MAX_IMG = 5 * 1024 * 1024; // gambar tema maks 5 MB agar kiosk cepat memuat
function check(slot, size, e) {
  if (!size) return { level: "bad", msg: "Gambar tidak bisa dibaca." };
  const r = size.w / size.h, want = slot.w / slot.h;
  if (Math.abs(r - want) / want > 0.03) return { level: "warn", msg: `Rasio ${size.w}×${size.h} tidak sama dengan acuan ${slot.w}×${slot.h}. Gambar bisa tampak melar / terpotong.` };
  if (slot.type === "png" && e && e !== "png" && e !== "webp") return { level: "warn", msg: "Slot ini butuh PNG transparan; JPG tidak punya bagian bening." };
  if (size.w < slot.w * 0.6) return { level: "warn", msg: `Ukuran ${size.w}×${size.h} lebih kecil dari acuan ${slot.w}×${slot.h}; bisa tampak buram di layar besar.` };
  return { level: "ok", msg: `${size.w}×${size.h} sesuai` };
}

export default function ThemePage() {
  const [s, setS] = useState(null);
  const original = useRef(null);
  const [saved, flash] = useSavedFlag();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState({});      // slotId -> hasil cek
  const [report, setReport] = useState(null); // ringkasan impor
  const zipIn = useRef(null);

  const LEG = THEME_COLORS.filter((c) => c.legacy);
  const pick = (d) => JSON.stringify({ theme: d?.display?.theme ?? EMPTY, logo: d?.display?.brand?.logo ?? "", leg: LEG.map((c) => d?.display?.colors?.[c.legacy] || "") });
  useEffect(() => {
    getAdminSettings().then((d) => { if (d) { setS(d); original.current = pick(d); } }).catch((e) => setError(e.message));
    return () => { refreshTheme(); }; // keluar halaman: kembali ke tema yang tersimpan
  }, []);
  const theme = s?.display?.theme ?? EMPTY;
  const logo = s?.display?.brand?.logo ?? "";
  const dirty = !!s && pick(s) !== original.current;
  useUnsavedGuard(dirty && !saved);
  useEffect(() => { cleanupAssets(); }, []); // bersihkan sisa impor yang dulu dibuang
  useEffect(() => { if (s) previewTheme(theme, s.display?.colors); }, [s]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (fn) => setS((p) => { const n = JSON.parse(JSON.stringify(p)); n.display = n.display || {}; n.display.theme = n.display.theme || JSON.parse(JSON.stringify(EMPTY)); fn(n.display); return n; });
  const getColor = (c) => (c.legacy ? s?.display?.colors?.[c.legacy] : theme.colors[c.id]) || "";
  const lum = (h) => { const n = parseInt((h || "#000000").slice(1), 16); const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255); };
  const lightBg = lum(s?.display?.colors?.secondary) > 0.45 || lum(s?.display?.colors?.background) > 0.45;
  const setColor = (id, v) => patch((d) => {
    const c = THEME_COLORS.find((z) => z.id === id);
    if (c.legacy) { d.colors = d.colors || {}; d.colors[c.legacy] = v || c.def; return; }
    if (v) d.theme.colors[id] = v; else delete d.theme.colors[id];
  });
  const setFontPath = (id, v) => patch((d) => { if (v) d.theme.fonts[id] = v; else delete d.theme.fonts[id]; });
  const setImg = (id, v) => patch((d) => {
    if (id === "logo") { d.brand = d.brand || {}; d.brand.logo = v || ""; return; }
    if (v) d.theme.images[id] = v; else delete d.theme.images[id];
  });

  if (!s) return <Page title="Tema">{error ? <Notice tone="error">{error}</Notice> : <p className="text-[#6B7684] text-[13px]">Memuat...</p>}</Page>;

  async function upImage(slot, file) {
    setError(null);
    try {
      const e = ext(file.name);
      if (!["png", "jpg", "jpeg", "webp"].includes(e)) throw new Error("Gambar harus PNG / JPG / WEBP.");
      if (file.size > MAX_IMG) throw new Error(`Gambar ${(file.size / 1048576).toFixed(1)} MB terlalu besar (maks 5 MB). Kecilkan / kompres dulu.`);
      { const sz = await bytesSize(file, e === "jpg" ? "jpeg" : e); if (sz && ratioOff(slot, sz) > RATIO_BAD) throw new Error(`Rasio ${sz.w}×${sz.h} jauh berbeda dari acuan ${slot.w}×${slot.h}; gambar ditolak supaya tidak melar/terpotong. Sesuaikan rasionya.`); }
      const up = await uploadSettingsAsset(file); if (!up) return;
      setImg(slot.id, up.url);
      const size = await loadSize(up.fullUrl || full(up.url));
      setInfo((p) => ({ ...p, [slot.id]: check(slot, size, e) }));
    } catch (err) { setError(err.message); }
  }
  async function upFont(id, file) {
    setError(null);
    try {
      if (!["woff2", "woff", "ttf", "otf"].includes(ext(file.name))) throw new Error("Font harus .woff2 / .woff / .ttf / .otf.");
      const up = await uploadSettingsAsset(file); if (!up) return;
      setFontPath(id, up.url);
    } catch (err) { setError(err.message); }
  }

  async function save() {
    setError(null); setBusy(true);
    try {
      // Kirim SEMUA id (kosong = hapus) supaya yang direset benar-benar terhapus.
      const t = { name: theme.name || "", colors: {}, fonts: {}, images: {} };
      THEME_COLORS.filter((c) => !c.legacy).forEach((c) => { t.colors[c.id] = theme.colors[c.id] || ""; });
      const colors = {}; LEG.forEach((c) => { colors[c.legacy] = getColor(c) || c.def; });
      THEME_FONTS.forEach((f) => { t.fonts[f.id] = theme.fonts[f.id] || ""; });
      THEME_SLOTS.filter((x) => !x.brand).forEach((x) => { t.images[x.id] = theme.images[x.id] || ""; });
      const res = await saveAdminSettings({ display: { theme: t, colors, brand: { logo } } });
      if (res) { setS(res); original.current = pick(res); }
      flash();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const discard = () => { cleanupAssets(); const o = JSON.parse(original.current); patch((d) => { d.theme = o.theme; d.brand = d.brand || {}; d.brand.logo = o.logo; d.colors = d.colors || {}; LEG.forEach((c, i) => { if (o.leg[i]) d.colors[c.legacy] = o.leg[i]; }); }); setInfo({}); setReport(null); setError(null); };
  const resetAll = () => { if (!window.confirm("Kembalikan SEMUA ke tema Popsnap bawaan? (Belum tersimpan sampai Anda menekan Simpan.)")) return; patch((d) => { d.theme = JSON.parse(JSON.stringify(EMPTY)); d.brand = d.brand || {}; d.brand.logo = ""; d.colors = d.colors || {}; LEG.forEach((c) => { d.colors[c.legacy] = c.def; }); }); setInfo({}); };

  // ---- Ekspor / impor paket ----
  async function fetchBytes(url) { const r = await fetch(url); if (!r.ok) throw new Error("gagal mengambil " + url); return new Uint8Array(await r.arrayBuffer()); }
  async function exportZip(withDefaults) {
    try {
      if (withDefaults) {
        const a = document.createElement("a"); a.href = `${import.meta.env.BASE_URL}popsnap-paket-tema-contoh.zip`; a.download = "popsnap-paket-tema-contoh.zip"; a.click(); return;
      }
      const files = [];
      const meta = { format: 1, name: theme.name || (withDefaults ? "Popsnap bawaan" : "Tema"), colors: {}, notes: "Gambar: folder images/ (nama berkas = nama slot). Font: folder fonts/ (display/body/mono). Lihat README.txt." };
      THEME_COLORS.forEach((c) => { meta.colors[c.id] = getColor(c) || c.def; });
      for (const sl of THEME_SLOTS) {
        const cur = sl.id === "logo" ? logo : theme.images[sl.id];
        const src = cur ? full(cur) : null;
        if (!src) continue;
        files.push({ name: `images/${sl.file}.${cur ? ext(cur) : ext(src.split("?")[0])}`, data: await fetchBytes(src) });
      }
      for (const f of THEME_FONTS) if (theme.fonts[f.id]) files.push({ name: `fonts/${f.id}.${ext(theme.fonts[f.id])}`, data: await fetchBytes(full(theme.fonts[f.id])) });
      files.unshift({ name: "theme.json", data: JSON.stringify(meta, null, 2) });
      files.push({ name: "README.txt", data: readme() });
      const blob = makeZip(files); const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = withDefaults ? "popsnap-paket-tema-contoh.zip" : `tema-${(theme.name || "event").replace(/[^\w-]+/g, "-").toLowerCase()}.zip`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { setError("Gagal membuat zip: " + e.message); }
  }
  async function importZip(file) {
    setError(null); setReport(null); setBusy(true);
    try {
      const entries = await readZip(await file.arrayBuffer());
      const rep = { colors: 0, images: [], fonts: [], skipped: [], warn: [] };
      let meta = null;
      const tj = entries.find((e) => baseName(e.name) === "theme" && ext(e.name) === "json");
      if (tj) { try { meta = JSON.parse(new TextDecoder().decode(tj.data)); } catch { throw new Error("theme.json tidak bisa dibaca (format JSON salah)."); } }
      const next = JSON.parse(JSON.stringify(theme)); let nextLogo = logo; const legIn = {};
      if (meta) {
        if (typeof meta.name === "string") next.name = meta.name.slice(0, 40);
        for (const c of THEME_COLORS) { const v = meta.colors?.[c.id]; if (/^#[0-9a-fA-F]{6}$/.test(v || "")) { if (c.legacy) legIn[c.legacy] = v.toUpperCase(); else next.colors[c.id] = v.toUpperCase(); rep.colors++; } else if (v) rep.warn.push(`Warna ${c.id}: "${v}" bukan format #RRGGBB, dilewati.`); }
      }
      const slotByFile = Object.fromEntries(THEME_SLOTS.map((x) => [x.file, x]));
      const newInfo = {};
      // Periksa dulu semua berkas SEBELUM mengunggah: yang terlalu besar / ganda dilewati dengan peringatan (tidak membatalkan seluruh impor).
      const seen = new Set(), ok = [];
      for (const e of entries) {
        if (e === tj || /readme/i.test(e.name) || ["md", "txt"].includes(ext(e.name))) continue;
        const x = ext(e.name), b = baseName(e.name), isFont = /(^|\/)fonts\//i.test(e.name) || ["woff2", "woff", "ttf", "otf"].includes(x);
        const known = isFont ? THEME_FONTS.some((z) => z.id === b) : (slotByFile[b] && ["png", "jpg", "jpeg", "webp"].includes(x));
        if (!known) { rep.skipped.push(e.name); continue; }
        const key = (isFont ? "f:" : "i:") + b;
        if (seen.has(key)) { rep.warn.push(`${e.name}: nama ganda dalam zip, dilewati (yang pertama dipakai).`); continue; }
        const lim = isFont ? 4 * 1024 * 1024 : MAX_IMG;
        if (e.data.length > lim) { rep.warn.push(`${e.name}: ${(e.data.length / 1048576).toFixed(1)} MB melebihi batas ${isFont ? 4 : 5} MB, dilewati.`); continue; }
        if (!isFont) { const sz = await bytesSize(e.data, x); if (sz && ratioOff(slotByFile[b], sz) > RATIO_BAD) { rep.warn.push(`${e.name}: rasio ${sz.w}×${sz.h} jauh berbeda dari acuan ${slotByFile[b].w}×${slotByFile[b].h}, dilewati.`); continue; } }
        seen.add(key); ok.push(e);
      }
      for (const e of ok) {
        if (e === tj || /readme/i.test(e.name) || ["md", "txt"].includes(ext(e.name))) continue;
        const x = ext(e.name), b = baseName(e.name), inFonts = /(^|\/)fonts\//i.test(e.name);
        if (inFonts || ["woff2", "woff", "ttf", "otf"].includes(x)) {
          const f = THEME_FONTS.find((z) => z.id === b);
          if (!f) { rep.skipped.push(e.name); continue; }
          const up = await uploadSettingsAsset(new File([e.data], `${b}.${x}`, { type: MIME[x] || "application/octet-stream" })); if (!up) throw new Error("Sesi habis.");
          next.fonts[f.id] = up.url; rep.fonts.push(f.id); continue;
        }
        const sl = slotByFile[b];
        if (!sl || !["png", "jpg", "jpeg", "webp"].includes(x)) { rep.skipped.push(e.name); continue; }
        const up = await uploadSettingsAsset(new File([e.data], `${b}.${x}`, { type: MIME[x] })); if (!up) throw new Error("Sesi habis.");
        if (sl.id === "logo") nextLogo = up.url; else next.images[sl.id] = up.url;
        rep.images.push(sl.id);
        newInfo[sl.id] = check(sl, await loadSize(up.fullUrl || full(up.url)), x);
      }
      patch((d) => { d.theme = next; d.brand = d.brand || {}; d.brand.logo = nextLogo; d.colors = { ...(d.colors || {}), ...legIn }; });
      setInfo((p) => ({ ...p, ...newInfo })); setReport(rep);
      toast?.("Paket dibaca. Periksa lalu tekan Simpan.");
    } catch (e) { setError("Gagal impor: " + e.message); }
    finally { setBusy(false); if (zipIn.current) zipIn.current.value = ""; }
  }

  return (
    <div className="pb-24">
      <Page title="Tema" subtitle="Ganti tampilan kiosk per event: warna, font, dan gambar. Posisi & ukuran elemen tidak berubah, hanya kulitnya. Yang tidak diisi memakai tampilan Popsnap bawaan.">
        {error && <Notice tone="error">{error}</Notice>}

        <Card title="Paket tema" hint="Desainer cukup mengikuti format paket. Unduh paket contoh, ganti isinya (nama berkas jangan diubah), zip ulang, lalu impor di sini.">
          <div className="flex flex-col gap-3">
            <label className="flex flex-wrap items-center gap-3 text-[13px] text-[#55606E]">
              <span className="w-32">Nama tema</span>
              <input value={theme.name || ""} maxLength={40} onChange={(e) => patch((d) => { d.theme.name = e.target.value; })} placeholder="mis. Wedding Dina & Raka" className="flex-1 min-w-[200px] border border-[#C7D0DA] rounded px-3 py-2 bg-white text-[#181B23]" />
            </label>
            <div className="flex flex-wrap gap-2">
              <input ref={zipIn} type="file" accept=".zip,application/zip" hidden onChange={(e) => e.target.files[0] && importZip(e.target.files[0])} />
              <Btn variant="primary" onClick={() => zipIn.current?.click()} disabled={busy}>Impor paket (.zip)</Btn>
              <Btn onClick={() => exportZip(false)}>Ekspor tema ini</Btn>
              <Btn onClick={() => exportZip(true)}>Unduh paket contoh (Popsnap bawaan)</Btn>
              <Btn onClick={resetAll}>Kembalikan semua ke bawaan</Btn>
            </div>
            {report && (
              <Notice tone="info">
                Diimpor: {report.colors} warna, {report.images.length} gambar, {report.fonts.length} font.
                {report.skipped.length > 0 && <> Dilewati (nama tidak dikenal): {report.skipped.join(", ")}.</>}
                {report.warn.map((w, i) => <span key={i} className="block">{w}</span>)}
                <span className="block">Belum tersimpan sampai Anda menekan Simpan.</span>
              </Notice>
            )}
          </div>
        </Card>

        {lightBg && <Notice tone="warn">Warna latar terlalu terang. Tulisan di kiosk berwarna putih sehingga bisa sulit dibaca. Pakai warna latar yang lebih gelap.</Notice>}
        <Card title="Warna" hint="Warna ini sama dengan Pengaturan > Tampilan (4 warna pertama). Perubahan langsung terlihat di halaman ini; tamu baru melihatnya setelah Simpan.">
          <div className="grid gap-3 sm:grid-cols-2">
            {THEME_COLORS.map((c) => {
              const v = getColor(c);
              return (
                <div key={c.id} className="flex items-center gap-3 border border-[#D5DCE4] rounded-[14px] p-2.5">
                  <input type="color" aria-label={c.label} value={v || c.def} onChange={(e) => setColor(c.id, e.target.value.toUpperCase())} className="w-11 h-11 p-0 border border-[#C7D0DA] rounded cursor-pointer bg-transparent" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-bold text-[#181B23]">{c.label} <span className="font-mono font-normal text-[#6B7684]">{(v || c.def).toUpperCase()}</span></div>
                    <div className="text-[11.5px] text-[#6B7684]">{c.hint}</div>
                  </div>
                  <Btn onClick={() => setColor(c.id, "")} disabled={!v || v.toUpperCase() === c.def}>Bawaan</Btn>
                </div>
              );
            })}
          </div>
        </Card>

        <Card title="Font" hint="Unggah berkas font (.woff2 paling ringan; .woff / .ttf / .otf juga bisa, maks 4 MB). Pastikan lisensi font mengizinkan dipakai di aplikasi.">
          <div className="flex flex-col gap-3">
            {THEME_FONTS.map((f) => {
              const p = theme.fonts[f.id];
              return (
                <div key={f.id} className="flex flex-wrap items-center gap-3 border border-[#D5DCE4] rounded-[14px] p-2.5">
                  <div className="min-w-0 flex-1 basis-56">
                    <div className="text-[13px] font-bold text-[#181B23]">{f.label}</div>
                    <div className="text-[11.5px] text-[#6B7684]">{f.hint}</div>
                    <div className="text-[12px] text-[#55606E] mt-0.5">{p ? `Font tema: ${p.split("/").pop()}` : "Font bawaan"}</div>
                  </div>
                  <FontPreview id={f.id} url={p} stack={f.stack} />
                  <label className="inline-flex"><input type="file" hidden accept=".woff2,.woff,.ttf,.otf" onChange={(e) => { e.target.files[0] && upFont(f.id, e.target.files[0]); e.target.value = ""; }} /><span className="cursor-pointer rounded-full border border-[#E02843] text-[#E02843] px-4 py-1.5 text-[13px] font-bold hover:bg-[#F4F7FA]">Unggah</span></label>
                  <Btn onClick={() => setFontPath(f.id, "")} disabled={!p}>Bawaan</Btn>
                </div>
              );
            })}
          </div>
        </Card>

        {GROUPS.map((g) => (
          <Card key={g} title={`Gambar · ${g}`} hint={g === "Merek" ? "Logo juga bisa diatur dari Pengaturan > Tampilan." : "Tiap slot punya ukuran acuan. Pakai rasio yang sama (ukuran lebih besar boleh). PNG transparan untuk bingkai & pita."}>
            <div className="grid gap-3 sm:grid-cols-2">
              {THEME_SLOTS.filter((x) => x.group === g).map((sl) => {
                const cur = sl.id === "logo" ? logo : theme.images[sl.id];
                const shown = cur ? full(cur) : defaultSlotAsset(sl.id);
                const inf = info[sl.id];
                return (
                  <div key={sl.id} className="border border-[#D5DCE4] rounded-[14px] p-2.5 flex gap-3">
                    <div className="w-28 h-24 shrink-0 relative rounded-lg border border-[#D5DCE4] flex items-center justify-center overflow-hidden" style={{ background: "repeating-conic-gradient(#E8EEF4 0% 25%, #fff 0% 50%) 0 0 / 14px 14px" }}>
                      {shown ? <img src={shown} alt={sl.label} className="max-w-full max-h-full object-contain" /> : <span className="text-[11px] text-[#8A94A1] text-center px-1">kosong</span>}
                      {shown && !cur && <span className="absolute bottom-0.5 left-0.5 text-[9px] font-bold bg-black/60 text-white rounded px-1">bawaan</span>}
                    </div>
                    <div className="min-w-0 flex-1 flex flex-col gap-1">
                      <div className="text-[13px] font-bold text-[#181B23] leading-tight">{sl.label}</div>
                      <div className="text-[11.5px] text-[#6B7684] leading-snug">{sl.where}</div>
                      <div className="text-[11.5px] font-mono text-[#55606E]">Acuan {sl.w}×{sl.h}px · {sl.type === "png" ? "PNG transparan" : "JPG/PNG"} · nama berkas <b>{sl.file}</b></div>
                      {inf && <div className={`text-[11.5px] ${inf.level === "ok" ? "text-[#2F6B3A]" : "text-[#B45309]"}`}>{inf.level === "ok" ? "✓ " : "⚠ "}{inf.msg}</div>}
                      <div className="flex gap-2 mt-0.5">
                        <label className="inline-flex"><input type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => { e.target.files[0] && upImage(sl, e.target.files[0]); e.target.value = ""; }} /><span className="cursor-pointer rounded-full border border-[#E02843] text-[#E02843] px-3.5 py-1 text-[12.5px] font-bold hover:bg-[#F4F7FA]">{cur ? "Ganti" : "Unggah"}</span></label>
                        <Btn onClick={() => { setImg(sl.id, ""); setInfo((p) => { const n = { ...p }; delete n[sl.id]; return n; }); }} disabled={!cur}>Bawaan</Btn>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        ))}
      </Page>
      <SaveBar dirty={dirty} saved={saved} busy={busy} onDiscard={discard} onSave={save} />
    </div>
  );
}

/** Contoh teks dengan font yang dipilih (font tema dimuat sementara hanya untuk pratinjau ini). */
function FontPreview({ id, url, stack }) {
  const fam = `PopPrev-${id}`;
  useEffect(() => {
    if (!url) return;
    const st = document.createElement("style");
    st.textContent = `@font-face{font-family:"${fam}";src:url("${full(url)}");font-display:swap;}`;
    document.head.appendChild(st); return () => st.remove();
  }, [url, fam]);
  return <div className="text-[26px] leading-none text-[#E02843] w-44 truncate" style={{ fontFamily: url ? `"${fam}", ${stack}` : stack }}>Aa Photo 123</div>;
}

function readme() {
  return `PAKET TEMA POPSNAP
==================
Isi paket:
  theme.json           nama tema + 10 warna (#RRGGBB). Warna yang dihapus dari berkas = tidak diubah.
  images/<nama>.png    gambar per slot. NAMA BERKAS TIDAK BOLEH DIUBAH. Ukuran acuan ada di Admin > Tema
                       (rasio harus sama; ukuran lebih besar boleh). Yang tidak ada = pakai gambar bawaan.
  fonts/<peran>.woff2  display / body / mono (.woff2, .woff, .ttf, .otf). Yang tidak ada = font bawaan.

Cara pakai: Admin > Tema > Impor paket (.zip) > periksa peringatan > Simpan.
Prinsip: tema hanya mengganti KULIT. Posisi, ukuran, dan urutan elemen tidak berubah.
Catatan: tulisan di kiosk berwarna putih, jadi latar harus cukup gelap.
`;
}
