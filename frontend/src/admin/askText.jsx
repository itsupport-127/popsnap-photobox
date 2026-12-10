// Pengganti window.prompt(): jendela prompt() TIDAK didukung di aplikasi desktop (Electron) -> melempar error / tidak muncul.
// Pakai:  const nama = await askText({ title: "Nama template baru", value: "Contoh" });   // null kalau dibatalkan
import React, { useState, useRef, useEffect } from "react";
import { createRoot } from "react-dom/client";

function AskBox({ title, message, value, okLabel, onDone }) {
  const [v, setV] = useState(value ?? "");
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const ok = () => onDone(v);
  return (
    <div className="fixed inset-0 z-[300] bg-black/50 flex items-center justify-center p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onDone(null); }}>
      <div className="bg-[#F4F7FA] border border-[#C7D0DA] w-full max-w-md p-5 text-[#181B23] text-[14px] shadow-xl">
        <div className="font-semibold mb-1 whitespace-pre-line">{title}</div>
        {message && <div className="text-[12px] text-[#55606E] mb-2 whitespace-pre-line">{message}</div>}
        <input ref={ref} value={v} onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } else if (e.key === "Escape") { e.preventDefault(); onDone(null); } e.stopPropagation(); }}
          className="w-full border border-[#C7D0DA] bg-white px-3 py-2 mb-4 outline-none focus:border-[#E02843]" />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => onDone(null)} className="px-4 py-2 bg-[#E8EEF4] hover:bg-[#DCE5EE]">Batal</button>
          <button type="button" onClick={ok} className="px-4 py-2 bg-[#E02843] text-white hover:opacity-90">{okLabel || "OK"}</button>
        </div>
      </div>
    </div>
  );
}

export default function askText({ title = "", message = "", value = "", okLabel } = {}) {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (r) => { root.unmount(); host.remove(); resolve(r); };
    root.render(<AskBox title={title} message={message} value={value} okLabel={okLabel} onDone={done} />);
  });
}
