// Gambar bawaan (pratinjau kecil) per slot tema, hanya untuk ditampilkan di Admin > Tema supaya jelas slot itu gambar apa.
import { THEME_SLOTS } from "./slotMeta";
import defaultLogo from "../assets/logo-popsnap.png";

const files = import.meta.glob("../assets/theme-default/*.{png,jpg}", { eager: true, query: "?url", import: "default" });
export const defaultSlotAsset = (id) => {
  if (id === "logo") return defaultLogo;
  const s = THEME_SLOTS.find((x) => x.id === id);
  return s ? (files[`../assets/theme-default/${s.file}.jpg`] || files[`../assets/theme-default/${s.file}.png`]) : undefined;
};
