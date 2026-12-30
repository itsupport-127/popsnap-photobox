/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        pop: {
          // Nilai asli ada di CSS variable (lihat src/index.css) supaya warna bisa diganti admin
          // dari Pengaturan > Tampilan tanpa build ulang.
          pink: "rgb(var(--pop-pink) / <alpha-value>)",     // warna utama (tombol) — default merah PopSnap
          purple: "rgb(var(--pop-purple) / <alpha-value>)", // warna sekunder (latar) — default biru PopSnap
          dark: "rgb(var(--pop-dark) / <alpha-value>)",     // warna tinta (teks gelap, modal)
          deep: "rgb(var(--pop-pink-deep) / <alpha-value>)",       // merah tua
          muted: "rgb(var(--pop-muted) / <alpha-value>)",          // abu teks pendukung
          accent: "rgb(var(--pop-accent) / <alpha-value>)",        // aksen kuning-oranye
          "accent-soft": "rgb(var(--pop-accent-soft) / <alpha-value>)",
          "accent-ink": "rgb(var(--pop-accent-ink) / <alpha-value>)",
          flash: "rgb(var(--pop-flash) / <alpha-value>)",
          "flash-ink": "rgb(var(--pop-accent-ink) / <alpha-value>)",
          paper: "#F4F7FA",
          teal: "#1FA997",
          coral: "#FF5D73",
        },
      },
      fontFamily: {
        sans: ["var(--pop-font-body)"],
        display: ["var(--pop-font-display)"],
        mono: ["var(--pop-font-mono)"],
      },
      boxShadow: {
        pop: "1px 5px 6.3px 1px rgba(0,0,0,0.27)",
      },
    },
  },
  plugins: [],
}
