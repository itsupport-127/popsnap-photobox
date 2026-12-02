import React, { useState, useEffect } from "react";
import { useBrand } from "../state/brand";

/** Logo aplikasi (bawaan POPSNAP, bisa diganti di Admin). Kalau gambar unggahan hilang / gagal dimuat, kembali ke logo bawaan. */
// Tata letak semua layar dibuat untuk logo bawaan (805 x 268 = sekitar 3:1). Logo unggahan bisa berbentuk apa saja (persegi, tinggi, lebar),
// jadi logo SELALU dimuat di dalam kotak 3:1 (object-fit: contain): posisi & ukuran kotak ikut tata letak layar, isinya diperkecil agar muat
// dan tidak pernah menabrak judul / tombol di sekitarnya. Logo bawaan persis memenuhi kotaknya (tampilan tidak berubah).
const RETRY_MS = [2000, 5000, 10000, 30000];
export const LOGO_ASPECT = "805 / 268";
export default function BrandLogo({ alt, style, ...props }) {
  const b = useBrand();
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [b.logo]);
  // Logo unggahan disajikan oleh backend. Saat aplikasi baru dibuka (mis. autostart Windows) backend bisa belum siap -> gambar gagal dimuat.
  // Tampilkan logo bawaan sementara, dan coba lagi diam-diam (2, 5, 10, lalu tiap 30 detik) sampai logo unggahan berhasil dimuat.
  useEffect(() => {
    if (!bad || !b.custom || !b.logo || b.logo.startsWith("data:")) return undefined;
    let n = 0, timer = null, dead = false;
    const probe = () => {
      const im = new Image();
      im.onload = () => { if (!dead) setBad(false); };
      im.onerror = () => { if (!dead) timer = setTimeout(probe, RETRY_MS[Math.min(n++, RETRY_MS.length - 1)]); };
      im.src = b.logo;
    };
    timer = setTimeout(probe, RETRY_MS[n++]);
    return () => { dead = true; clearTimeout(timer); };
  }, [bad, b.logo, b.custom]);
  return (
    <div {...props} style={{ ...style, height: "auto", aspectRatio: LOGO_ASPECT }}>
      <img src={bad ? b.defaultLogo : b.logo} alt={alt ?? b.name} draggable={false} onError={() => setBad(true)} style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }} />
    </div>
  );
}
