import React from "react";
import { Icon } from "./editorKit";
import { toast } from "./feedback";

export function Page({ title, subtitle, children, right }) {
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 sm:py-6">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 mb-5">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="display-h2 !text-[1.6rem] text-[#181B23]">{title}</h1>
          {subtitle && <p className="text-[13px] text-[#55606E] mt-1">{subtitle}</p>}
        </div>
        {right && <div className="shrink-0">{right}</div>}
      </div>
      <div className="flex flex-col gap-4">{children}</div>
    </div>
  );
}

export function Card({ title, hint, children, className = "" }) {
  return (
    <section data-card className={`bg-white border border-[#D5DCE4] rounded-[20px] overflow-hidden shadow-[0_2px_10px_rgba(24,27,35,0.06)] ${className}`}>
      {title && (
        <div className="px-4 py-3 border-b border-[#D5DCE4]">
          <h2 className="text-[14px] font-extrabold italic text-[#181B23] tracking-wide">{title}</h2>
          {hint && <p className="text-[12px] text-[#6B7684] mt-0.5">{hint}</p>}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Btn({ children, onClick, disabled, variant = "default", className = "", type = "button", title, ...rest }) {
  const styles = {
    default: "bg-white hover:bg-[#F4F7FA] text-[#181B23] border border-[#C7D0DA] focus-visible:ring-[#4082AE]",
    primary: "bg-[#E02843] hover:bg-[#B81E36] text-white border border-black/50 shadow-pop focus-visible:ring-[#E02843]",
    danger: "bg-[#181B23] hover:bg-[#262A38] text-white border border-black/50 focus-visible:ring-[#181B23]",
    ghost: "bg-transparent hover:bg-[#E8EEF4] text-[#305067] border border-transparent focus-visible:ring-[#4082AE]",
  }[variant] || "";
  return (
    <button type={type} onClick={onClick} disabled={disabled} title={title} {...rest}
      className={`px-4 py-2 text-[13px] font-bold italic whitespace-nowrap rounded-full transition-all duration-150 active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100 ${styles} ${className}`}>
      {children}
    </button>
  );
}

/** Bar simpan di bawah halaman admin: "Belum disimpan" + Buang / Simpan. */
export function SaveBar({ dirty, saved, busy, onDiscard, onSave }) {
  return (
    <div className="fixed bottom-0 left-0 right-0 bg-[#FFFFFF] border-t border-[#D5DCE4] px-6 py-3 flex items-center justify-end gap-3 z-20">
      {saved && !dirty && <span className="text-emerald-600 text-[13px]">Tersimpan ✓</span>}
      {dirty && !saved && <span className="text-amber-600 text-[13px]">Belum disimpan</span>}
      <Btn onClick={onDiscard} disabled={!dirty || busy}>Buang</Btn>
      <Btn variant="primary" onClick={onSave} disabled={!dirty || busy}>{busy ? "Menyimpan..." : "Simpan"}</Btn>
    </div>
  );
}

export function Notice({ tone = "info", children }) {
  const tones = {
    info: "border-[#4082AE] bg-[#E3EEF6] text-[#305067]",
    warn: "border-[#FFD23F] bg-[#FFF6D6] text-[#3A2E00]",
    ok: "border-[#1FA997] bg-[#E6F6EE] text-[#0F5C52]",
    error: "border-[#E02843] bg-[#FDE8EB] text-[#B81E36]",
  }[tone];
  return <div className={`border-l-4 rounded-r-xl px-3 py-2 text-[13px] ${tones}`}>{children}</div>;
}

/** Saklar ON/OFF (aksesibel: tetap <input type="checkbox"> di dalamnya, bisa Spasi / klik label). */
export function Switch({ checked, onChange, disabled, label, hint, className = "" }) {
  return (
    <label className={`flex items-start gap-3 ${disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer"} ${className}`}>
      <span className="relative inline-flex shrink-0 mt-0.5">
        <input type="checkbox" role="switch" className="peer sr-only" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span className="block w-10 h-6 rounded-full bg-[#C7D0DA] transition-colors duration-200 peer-checked:bg-[#1FA997] peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-[#4082AE] after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-5 after:h-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 peer-checked:after:translate-x-4" />
      </span>
      {(label || hint) && (
        <span>
          {label && <span className="text-[13px] text-[#181B23]">{label}</span>}
          {hint && <span className="block text-[12px] text-[#6B7684]">{hint}</span>}
        </span>
      )}
    </label>
  );
}

export function Toggle({ checked, onChange, label, hint }) {
  return <Switch checked={checked} onChange={onChange} label={label} hint={hint} />;
}

export function StatusDot({ on, label }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px]">
      <span className={`w-2 h-2 rounded-full ${on ? "bg-[#1FA997]" : "bg-[#E02843]"}`} />
      {label}
    </span>
  );
}

export function useSavedFlag() {
  const [saved, setSaved] = React.useState(false);
  const flash = React.useCallback(() => { setSaved(true); toast("Tersimpan"); setTimeout(() => setSaved(false), 1800); }, []);
  return [saved, flash];
}

export { Icon };
