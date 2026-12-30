import { START_BUTTON_SVG } from "../assets/startButtonArt";
import { useThemeImg } from "../state/theme";
import React, { useEffect, useState } from "react";
import { useKiosk } from "../hooks/useKiosk";
import LiveView from "../components/LiveView";
import useCamera from "../hooks/useCamera";
import WelcomeDecor from "../components/WelcomeDecor";
import BrandLogo from "../components/BrandLogo";
import useShape from "../hooks/useShape";
import StartPrint from "../components/StartPrint";

const MODES = [
  { id: "photo", label: "START", path: "M3 7h4l2-3h6l2 3h4v13H3z M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" },
  { id: "gif", label: "GIF", path: "M8 4h12v12H8z M4 8v12h12" },
  { id: "boomerang", label: "BOOMERANG", path: "M4 12a8 8 0 0 1 14-5l2 2 M20 4v5h-5 M20 12a8 8 0 0 1-14 5l-2-2 M4 20v-5h5" },
  { id: "video", label: "VIDEO", path: "M3 6h12v12H3z M15 10l6-3v10l-6-3" },
];
const Icon = ({ path, size = 40 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {path.split(" M").map((d, i) => <path key={i} d={(i ? "M" : "") + d} />)}
  </svg>
);

/**
 * Tahap 1: Welcome / layar Start.
 * - Tombol mode (Foto / GIF / Boomerang / Video) sesuai yang diaktifkan di Admin > Umum > Mode Booth.
 * - Status kamera; tombol mode baru aktif kalau kamera siap.
 * - Klik Start otomatis masuk layar penuh (seperti F11). Ikon gembok -> PIN -> keluar layar penuh & buka menu admin.
 * - Tombol keyboard: Spasi / S / PageUp / PageDown / F13 = mulai (kalau diaktifkan).
 */
import useStorage from "../hooks/useStorage";
import { useTr } from "../i18n";

export default function WelcomeScreen({ dispatch, settings, camera, singleTemplate }) {
  const tr = useTr();
  const startImg = useThemeImg("startButton"); // gambar tombol Mulai dari tema (kosong = seni bawaan)
  const kiosk = useKiosk();
  const d = settings?.display;
  const ss = d?.startScreen;
  const modes = settings?.general?.modes;
  const title = settings?.event?.name || "POPSNAP";
  const subtitle = settings?.event?.subtitle ?? "";
  const storage = useStorage();
  const pr = settings?.printing;
  const showPrintBtn = !!(pr?.enabled && pr?.showButton && pr?.startButton);
  const [printOpen, setPrintOpen] = useState(false);
  const diskFull = storage.level === "critical"; // ruang disk habis: tidak menerima sesi baru
  const camReady = camera.status === "ready";
  const ready = camReady && !diskFull; // tombol mulai aktif
  const enabled = MODES.filter((m) => m.id === "photo" || modes?.[m.id]?.enabled);
  const showLabels = modes?.showLabels !== false;
  const liveBg = settings?.camera?.liveView?.displayOnStart && settings?.camera?.mode !== "dslr";

  function start(mode = "photo") {
    if (!ready) return;
    if (d?.autoFullscreen) kiosk.enterFullscreen();
    dispatch({ type: "START", payload: { mode, template: mode === "photo" ? singleTemplate ?? null : null } });
  }

  // Pemicu keyboard (pemicu mouse/sentuh = tombol). Hanya untuk mode foto/pertama agar jelas.
  useEffect(() => {
    if (!ss?.triggerKeys) return;
    const keys = ["Space", "KeyS", "PageUp", "PageDown", "F13"];
    const onKey = (e) => {
      if (!keys.includes(e.code) && !keys.includes(e.key)) return;
      e.preventDefault();
      start("photo");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ss?.triggerKeys, ready, d?.autoFullscreen, singleTemplate]);

  const bgSize = { cover: "cover", contain: "contain", fill: "100% 100%", center: "auto" }[ss?.stretch ?? "cover"];
  const customBg = ss?.image ? `url(${ss.image}) center/${bgSize} no-repeat` : null; // gambar latar unggahan admin menggantikan dekorasi bawaan

  const badge = {
    ready: { dot: "bg-emerald-400", text: tr("Kamera siap", { id: "Kamera siap", en: "Camera ready" }) },
    checking: { dot: "bg-amber-300 animate-pulse", text: tr("Mencari kamera...", { id: "Mencari kamera...", en: "Looking for camera..." }) },
    notready: { dot: "bg-red-500", text: tr("Kamera belum siap", { id: "Kamera belum siap", en: "Camera not ready" }) },
    denied: { dot: "bg-red-500", text: tr("Izin kamera ditolak", { id: "Izin kamera ditolak", en: "Camera permission denied" }) },
  }[camera.status];

  const extraModes = enabled.filter((m) => m.id !== "photo");
  const showTitle = title && title.trim().toUpperCase() !== "POPSNAP"; // logo sudah memuat nama merek

  const shape = useShape(); // portrait: kanvas 1080x1800, square: 1200x1200, landscape: 1728x1117
  const P = (l, p, q = l) => (shape === "portrait" ? p : shape === "square" ? q : l);
  const U = (n) => `calc(var(--u) * ${n})`; // 1 = 1px pada kanvas desain (landscape 1728x1117 / portrait 1080x1800)

  return (
    <div className="kiosk-screen strip-screen h-full w-full overflow-hidden" data-shape={shape} style={customBg ? { background: customBg } : undefined}>
      {!customBg && <WelcomeDecor />}
      {liveBg && <StartLiveView />}

      {/* Chip kamera + tombol layar penuh. Bergeser kalau gembok diletakkan di pojok kiri-atas. */}
      <div className={`absolute z-20 top-3 sm:top-5 flex items-center gap-2 ${d?.lock?.position === "top-left" ? "left-16 sm:left-20" : "left-3 sm:left-5"}`}>
        <div className="flex items-center gap-2 bg-black/35 backdrop-blur px-3 py-1.5 rounded-full text-xs sm:text-sm font-semibold" role="status">
          <span className={`w-2.5 h-2.5 rounded-full ${badge.dot}`} />
          {badge.text}
        </div>
        {!kiosk.fullscreen && (
          <button data-kiosk-control onClick={kiosk.enterFullscreen} aria-label="Layar penuh" title="Layar penuh (F11)" className="w-8 h-8 rounded-full bg-black/25 hover:bg-black/40 flex items-center justify-center">
            <Icon size={16} path="M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5" />
          </button>
        )}
      </div>

      {showPrintBtn && (
        <button type="button" data-kiosk-control onClick={() => setPrintOpen(true)} aria-label="Cetak foto" title="Cetak foto (pakai kode unduh)" className="absolute z-20 bottom-3 right-3 sm:bottom-5 sm:right-5 w-11 h-11 rounded-full bg-black/30 hover:bg-black/45 flex items-center justify-center text-white">
          <Icon size={22} path="M6 9V3h12v6 M6 18H4v-7h16v7h-2 M7 14h10v7H7z" />
        </button>
      )}
      {printOpen && <StartPrint onClose={() => setPrintOpen(false)} />}

      <div className="strip-stage">
        <BrandLogo alt={title} draggable={false} className="select-none" style={{ left: U(P(463, 110, 200)), top: U(P(394, 600, 330)), width: U(P(802, 860, 800)), height: "auto" }} />
        {showTitle && <p className="eyebrow !text-base text-center" style={{ left: 0, width: "100%", top: U(P(655, 900, 600)) }}>{title}</p>}
        {subtitle && <p className="text-center font-semibold italic text-white/90 drop-shadow" style={{ left: 0, width: "100%", top: U(showTitle ? P(690, 945, 640) : P(665, 920, 610)), fontSize: U(P(30, 44, 38)) }}>{subtitle}</p>}

        {/* Tombol START: seni asli dari desain (bintik, bayangan, huruf) — tombolnya tetap <button> sungguhan */}
        <button onClick={() => start("photo")} disabled={!ready} aria-label={tr("Mulai", { id: "Mulai", en: "Start" })} className="start-art disabled:opacity-50 disabled:pointer-events-none"
          style={{ left: U(P(682, 280, 340)), top: U(P(805, 1060, 730)), width: U(P(364, 520, 520)), height: U(P(97, 138, 138)) }}>
          {startImg
            ? <img src={startImg} alt="" draggable={false} style={{ position: "absolute", left: U(P(-6, -8, -8)), top: U(P(-4, -6, -6)), width: U(P(378, 540, 540)), height: U(P(111, 158, 158)), pointerEvents: "none", display: "block", objectFit: "contain" }} />
            : <span dangerouslySetInnerHTML={{ __html: START_BUTTON_SVG }} style={{ position: "absolute", left: U(P(-6, -8, -8)), top: U(P(-4, -6, -6)), width: U(P(378, 540, 540)), height: U(P(111, 158, 158)), pointerEvents: "none", display: "block", willChange: "transform" }} />}
        </button>

        {diskFull && (
          <p className="text-center font-bold italic text-white drop-shadow" style={{ left: U(60), width: U(P(1728, 1080, 1200) - 120), top: U(P(extraModes.length ? 1020 : 925, extraModes.length ? 1400 : 1320, 895)), fontSize: U(P(30, 40, 36)), margin: 0 }}>{tr("Booth sedang tidak dapat digunakan. Silakan hubungi CS.", { id: "Booth sedang tidak dapat digunakan. Silakan hubungi CS.", en: "This booth is temporarily unavailable. Please contact our staff." })}</p>
        )}

        {extraModes.length > 0 && (
          <div className="flex items-center justify-center" style={{ left: 0, width: "100%", top: U(P(930, 1260, 930)), gap: U(P(18, 24, 24)) }}>
            {extraModes.map((m) => (
              <button key={m.id} onClick={() => start(m.id)} disabled={!ready} aria-label={m.label} className="strip-btn flex items-center disabled:opacity-50 disabled:pointer-events-none" style={{ height: U(P(68, 96, 84)), padding: `0 ${U(P(30, 42, 36))}`, gap: U(10), fontSize: U(P(28, 38, 34)), background: "rgb(var(--pop-accent))", color: "rgb(var(--pop-accent-ink))" }}>
                <Icon path={m.path} size={`calc(var(--u) * 32)`} />
                {showLabels && <span>{tr(m.label, { id: { BOOMERANG: "BOOMERANG", VIDEO: "VIDEO" }[m.label] || m.label, en: m.label })}</span>}
              </button>
            ))}
          </div>
        )}

        {!camReady && camera.status !== "checking" && (
          <div className="flex flex-col items-center" style={{ left: 0, width: "100%", top: U(P(925, 1260, 930)), gap: U(P(10, 16, 14)) }}>
            <p className="bg-black/40 rounded-xl text-center" style={{ fontSize: U(P(22, 32, 28)), padding: `${U(8)} ${U(20)}`, maxWidth: U(P(700, 900, 800)) }}>{camera.detail}</p>
            <button onClick={camera.retry} className="strip-btn strip-btn--next" style={{ height: U(P(52, 76, 64)), padding: `0 ${U(P(28, 40, 34))}`, fontSize: U(P(22, 32, 28)) }}>{tr("Coba lagi", { id: "Coba lagi", en: "Try again" })}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Live view kamera sebagai latar layar Start (Admin > Kamera > "Tampilkan di layar Start"). */
function StartLiveView() {
  const camera = useCamera("landscape");
  return <div className="absolute inset-0 opacity-70"><LiveView camera={camera} fill crop /></div>;
}
