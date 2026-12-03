import { useEffect } from "react";
import type { Message } from "../lib/types";

/** Translation shown huge, to turn the phone towards the other person. Tap anywhere to close. */
export function Fullscreen({ m, onClose, onPlay }: { m: Message; onClose: () => void; onPlay: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="full" onClick={onClose} role="dialog" aria-label="Translation">
      <div className={`full-tr${m.translation.length > 60 ? " long" : ""}`}>{m.translation}</div>
      {m.pinyin && <div className="full-py">{m.pinyin}</div>}
      <button
        className="full-play"
        onClick={(e) => {
          e.stopPropagation();
          onPlay();
        }}
      >
        ▶ Play
      </button>
    </div>
  );
}
