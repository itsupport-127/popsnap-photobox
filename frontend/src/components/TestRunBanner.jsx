import React from "react";

const ICON = { ok: "✅", fail: "❌", skip: "⏭️", info: "ℹ️" };
const secs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} dtk` : `${ms} ms`);

/** Pita "MODE UJI COBA" di atas semua layar kiosk + pilihan sesi foto + ringkasan hasil. Tidak muncul kalau tidak ada uji. */
export default function TestRunBanner({ tr }) {
  const { run, steps, label, askPhoto, choosePhoto, stop, final, closeFinal } = tr;
  if (!run && !final) return null;
  return (
    <>
      {run && (
        <div style={{ position: "fixed", top: 0, left: 0, right: 0, zIndex: 9999, background: "#B45309", color: "#fff", display: "flex", alignItems: "center", gap: 12, padding: "6px 12px", fontSize: 15, fontWeight: 700 }}>
          <span>🧪 MODE UJI COBA</span>
          <span style={{ fontWeight: 500, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label} · {steps.filter((x) => x.status === "ok").length} langkah lulus{steps.some((x) => x.status === "fail") ? `, ${steps.filter((x) => x.status === "fail").length} gagal` : ""}</span>
          <button type="button" onClick={stop} style={{ background: "#fff", color: "#B45309", border: 0, borderRadius: 8, padding: "6px 14px", fontWeight: 800 }}>Hentikan uji</button>
        </div>
      )}
      {run && askPhoto && (
        <div style={{ position: "fixed", inset: 0, zIndex: 9998, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#fff", color: "#181B23", borderRadius: 16, padding: 24, maxWidth: 460, width: "100%", textAlign: "center" }}>
            <div style={{ fontSize: 22, fontWeight: 800, marginBottom: 6 }}>Sesi foto</div>
            <p style={{ fontSize: 15, margin: "0 0 16px", color: "#55606E" }}>Kamera asli dipakai. Mau uji coba memotret sendiri, atau biar otomatis?</p>
            <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
              <button type="button" onClick={() => choosePhoto("auto")} style={{ background: "#B45309", color: "#fff", border: 0, borderRadius: 10, padding: "12px 20px", fontSize: 16, fontWeight: 800 }}>Lanjut otomatis</button>
              <button type="button" onClick={() => choosePhoto("manual")} style={{ background: "#fff", color: "#B45309", border: "2px solid #B45309", borderRadius: 10, padding: "12px 20px", fontSize: 16, fontWeight: 800 }}>Saya foto sendiri</button>
            </div>
            <p style={{ fontSize: 12, color: "#55606E", margin: "12px 0 0" }}>Manual: ambil semua foto lalu tekan lanjut seperti biasa; uji otomatis lagi sesudahnya.</p>
          </div>
        </div>
      )}
      {final && (
        <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(0,0,0,.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#fff", color: "#181B23", borderRadius: 16, padding: 22, maxWidth: 560, width: "100%", maxHeight: "88vh", overflow: "auto" }}>
            <div style={{ fontSize: 22, fontWeight: 800 }}>{final.status === "passed" ? "✅ Uji coba lulus" : final.status === "stopped" ? "⏹️ Uji dihentikan" : "❌ Ada langkah yang gagal"}</div>
            <div style={{ margin: "10px 0" }}>
              {final.steps.map((x) => (
                <div key={x.key} style={{ display: "flex", gap: 8, padding: "6px 0", borderTop: "1px solid #E3E8EE", fontSize: 14 }}>
                  <span>{ICON[x.status] || "•"}</span>
                  <div style={{ flex: 1 }}><b>{x.label}</b>{x.detail ? <div style={{ color: x.status === "fail" ? "#B42318" : "#55606E" }}>{x.detail}</div> : null}</div>
                  <span style={{ color: "#55606E", whiteSpace: "nowrap" }}>{secs(x.ms)}</span>
                </div>
              ))}
            </div>
            <p style={{ fontSize: 12, color: "#55606E" }}>Laporan lengkap ada di Admin &gt; Cek Siap Buka. Data uji tidak masuk kasir / laporan.</p>
            <button type="button" onClick={closeFinal} style={{ background: "#181B23", color: "#fff", border: 0, borderRadius: 10, padding: "10px 20px", fontWeight: 800 }}>Tutup</button>
          </div>
        </div>
      )}
    </>
  );
}
