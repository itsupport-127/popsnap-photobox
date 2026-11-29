/** Tebak kertas / orientasi / dpi dari ukuran piksel gambar latar. Cocok kalau rasio sisi sama dengan salah satu kertas (toleransi 2%);
 *  kalau tidak ada yang cocok -> "custom" dengan ukuran piksel gambar itu sendiri. */
export function guessPaperFromImage(wpx, hpx, PAPERS, DPIS) {
  if (!(wpx > 0 && hpx > 0)) return null;
  const landscape = wpx > hpx, long = Math.max(wpx, hpx), short = Math.min(wpx, hpx), ratio = long / short;
  let best = null;
  for (const p of PAPERS) {
    if (!p.w) continue;
    const pr = p.h / p.w, diff = Math.abs(ratio - pr) / pr;
    if (diff <= 0.02 && (!best || diff < best.diff)) best = { p, diff };
  }
  if (!best) return { paperSize: "custom", orientation: landscape ? "landscape" : "portrait", customW: wpx, customH: hpx, label: `${wpx} × ${hpx} px (ukuran khusus)` };
  // dpi: yang membuat ukuran kertas paling dekat dengan piksel gambar (gambar 1796 x 1206 untuk 4x6 -> 300 dpi)
  const dpi = DPIS.reduce((a, d) => (Math.abs(best.p.h * d - long) < Math.abs(best.p.h * a - long) ? d : a), DPIS[0]);
  return { paperSize: best.p.id, orientation: landscape ? "landscape" : "portrait", dpi, label: `${best.p.label} ${landscape ? "Horizontal" : "Vertikal"}, ${dpi} dpi` };
}
