import { useEffect, useRef } from "react";
import { listTemplates } from "../services/templateService";
import { renderSession } from "../utils/sessionRender";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";
const base = `${API_BASE}/api/kiosk/auto-complete`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const blobToDataUrl = (blob) => new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = reject; fr.readAsDataURL(blob); });

// Penyelesaian otomatis: saat booth MENGANGGUR (layar awal, tanpa tamu, tidak terkunci) cukup lama, sesi yang hasil akhirnya belum jadi /
// GIF-nya kurang dilengkapi dari foto yang tersimpan. Berhenti sebelum sesi berikutnya begitu ada tamu. Hanya melengkapi (tidak pernah mengganti template / menimpa).
export default function useAutoComplete({ idle, settings }) {
  const enabled = settings?.general?.autoComplete === true;
  const idleMin = Math.min(60, Math.max(1, Number(settings?.general?.autoCompleteIdleMin) || 5));
  const settingsRef = useRef(settings); settingsRef.current = settings;
  const tried = useRef(new Map()); // id sesi -> jumlah percobaan (maks 2 per jalan aplikasi, supaya sesi bermasalah tidak diulang terus)

  useEffect(() => {
    if (!enabled || !idle) return undefined;
    let dead = false, timer = null;
    const photoOf = async (date, id, file) => {
      const r = await fetch(`${base}/photo?date=${encodeURIComponent(date)}&id=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}`);
      if (!r.ok) throw new Error("foto tidak terbaca");
      return blobToDataUrl(await r.blob());
    };
    const clipOf = async (date, id, n) => {
      const u = (f) => `${base}/photo?date=${encodeURIComponent(date)}&id=${encodeURIComponent(id)}&file=${encodeURIComponent(`tangkapan/klip-${n}/${f}`)}`;
      const mr = await fetch(u("meta.json")); if (!mr.ok) return null;
      const meta = await mr.json(), ts = Array.isArray(meta.ts) ? meta.ts : [], frames = [];
      for (let i = 0; i < ts.length; i++) { const r = await fetch(u(`f-${String(i + 1).padStart(4, "0")}.jpg`)); if (!r.ok) return null; frames.push({ t: ts[i], blob: await r.blob() }); }
      return frames.length >= 2 ? { frames, shutterT: meta.shutterT, fps: meta.fps } : null;
    };
    const run = async () => {
      if (dead) return;
      let next = 15 * 60000; // pindai ulang tiap 15 menit; kalau daftar gagal diambil, coba lagi 5 menit kemudian
      try {
        const lr = await fetch(`${base}/list`); if (!lr.ok) throw new Error(`HTTP ${lr.status}`);
        const list = (await lr.json()).sessions || [];
        if (list.length) {
          const tpls = await listTemplates();
          for (const s of list) {
            if (dead) return;
            const key = `${s.date}/${s.id}`;
            if ((tried.current.get(key) || 0) >= 2) continue;
            const t = tpls.find((x) => x.id === s.templateId) || (s.hasFinal ? tpls[0] : null);
            if (!t) continue;
            tried.current.set(key, (tried.current.get(key) || 0) + 1);
            try {
              const unknownTpl = !!s.hasFinal && !s.templateId;
              const { url, extras } = await renderSession({ s, t, unknownTpl, api: { photo: (f) => photoOf(s.date, s.id, f), clip: (i) => clipOf(s.date, s.id, i), settings: async () => settingsRef.current || {} } });
              await fetch(`${base}/rebuild`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date: s.date, id: s.id, templateId: t.id, image: url, ...extras }) });
            } catch (e) { console.warn("[otomatis] gagal melengkapi", key, e?.message || e); }
            await sleep(8000); // jeda antar sesi: CPU booth tidak dipakai terus-menerus
          }
        }
      } catch { next = 5 * 60000; /* backend tidak terjangkau / menolak: coba lagi nanti */ }
      if (!dead) timer = setTimeout(run, next);
    };
    timer = setTimeout(run, idleMin * 60000);
    return () => { dead = true; clearTimeout(timer); };
  }, [enabled, idle, idleMin]);
}
