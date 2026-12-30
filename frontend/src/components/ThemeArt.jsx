import React from "react";
import { useThemeImg } from "../state/theme";

/**
 * Gambar tema pengganti dekorasi vektor bawaan sebuah layar.
 * `slot` = gambar landscape, `portSlot` = gambar tegak/persegi (kosong = pakai landscape). Dipotong "cover" mengikuti layar.
 * Mengembalikan null kalau tema tidak mengisi keduanya, supaya pemanggil memakai dekorasi bawaan: gunakan useHasThemeArt().
 */
export function useHasThemeArt(slot, portSlot) {
  const a = useThemeImg(slot), b = useThemeImg(portSlot);
  return !!(a || b);
}

export default function ThemeArt({ slot, portSlot }) {
  const land = useThemeImg(slot), port = useThemeImg(portSlot);
  if (!land && !port) return null;
  const L = land || port, P = port || land;
  return <div className="theme-art" aria-hidden="true" style={{ "--art": `url("${L}")`, "--art-p": `url("${P}")` }} />;
}
