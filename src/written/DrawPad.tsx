import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText } from "../lib/api";

type Point = [number, number];

interface Props {
  /** Insert a character. `replaceLast` swaps the previously recognised one (candidate correction). */
  onChar: (ch: string, replaceLast: boolean) => void;
  onBackspace: () => void;
  onClose: () => void;
  /** Text written so far; helps the recogniser pick between look-alike characters. */
  context: string;
}

const RECOGNISE_AFTER_MS = 400;

export function DrawPad({ onChar, onBackspace, onClose, context }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Point[][]>([]);
  const drawing = useRef(false);
  const timer = useRef<number | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const contextRef = useRef(context);
  contextRef.current = context;

  const [candidates, setCandidates] = useState<string[]>([]);
  const [chosen, setChosen] = useState(0);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Size the canvas to its box at device resolution.
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const fit = () => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      const ctx = c.getContext("2d")!;
      ctx.scale(dpr, dpr);
      redraw();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  function ink(ctx: CanvasRenderingContext2D) {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--ink").trim() || "#111";
    ctx.lineWidth = 7;
  }

  function redraw() {
    const c = canvas.current;
    if (!c) return;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    ink(ctx);
    for (const s of strokes.current) {
      ctx.beginPath();
      s.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (s.length === 1) ctx.lineTo(s[0][0] + 0.1, s[0][1]);
      ctx.stroke();
    }
  }

  /** Render the strokes tightly cropped onto a small white square for the recogniser. */
  function snapshot(lines: Point[][]): string {
    const pts = lines.flat();
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const size = 192, pad = 24;
    const scale = Math.min((size - pad * 2) / Math.max(maxX - minX, 1), (size - pad * 2) / Math.max(maxY - minY, 1), 3);
    const offX = (size - (maxX - minX) * scale) / 2;
    const offY = (size - (maxY - minY) * scale) / 2;
    const off = document.createElement("canvas");
    off.width = off.height = size;
    const ctx = off.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 7;
    ctx.lineCap = ctx.lineJoin = "round";
    for (const s of lines) {
      ctx.beginPath();
      s.forEach(([x, y], i) => {
        const px = (x - minX) * scale + offX, py = (y - minY) * scale + offY;
        if (i) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
      });
      if (s.length === 1) ctx.lineTo((s[0][0] - minX) * scale + offX + 0.1, (s[0][1] - minY) * scale + offY);
      ctx.stroke();
    }
    return off.toDataURL("image/png");
  }

  const recognise = useCallback(() => {
    timer.current = null;
    const lines = strokes.current;
    if (!lines.length) return;
    const image = snapshot(lines);
    // Clear right away so the next character can be drawn while this one is recognised.
    strokes.current = [];
    redraw();
    setBusy((b) => b + 1);
    // Recognitions are chained so characters land in the order they were drawn.
    queue.current = queue.current.then(async () => {
      try {
        const { candidates: found } = await api.handwriting(image, contextRef.current);
        if (found.length) {
          onChar(found[0], false);
          setCandidates(found);
          setChosen(0);
          setError(null);
        } else setError("Couldn't read that. Try again.");
      } catch (e) {
        setError(errorText(e));
      } finally {
        setBusy((b) => b - 1);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onChar]);

  const pos = (e: React.PointerEvent): Point => {
    const r = canvas.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    canvas.current?.setPointerCapture(e.pointerId);
    if (timer.current) clearTimeout(timer.current);
    drawing.current = true;
    strokes.current.push([pos(e)]);
    redraw();
  };

  const move = (e: React.PointerEvent) => {
    if (!drawing.current) return;
    const s = strokes.current[strokes.current.length - 1];
    const events = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [e.nativeEvent];
    const r = canvas.current!.getBoundingClientRect();
    for (const ev of events) s.push([ev.clientX - r.left, ev.clientY - r.top]);
    redraw();
  };

  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    timer.current = window.setTimeout(recognise, RECOGNISE_AFTER_MS);
  };

  const pick = (i: number) => {
    if (i === chosen) return;
    onChar(candidates[i], true);
    setChosen(i);
  };

  const clearPad = () => {
    if (timer.current) clearTimeout(timer.current);
    strokes.current = [];
    redraw();
  };

  return (
    <div className="padwrap">
      <div className="cands">
        <button className="cand key" onClick={onClose} aria-label="Keyboard">
          <KeyboardIcon />
        </button>
        {candidates.length ? (
          candidates.map((c, i) => (
            <button key={`${c}${i}`} className={`cand${i === chosen ? " on" : ""}`} onClick={() => pick(i)}>
              {c}
            </button>
          ))
        ) : (
          <span className="cand-hint">{busy ? "Reading…" : "Draw one character"}</span>
        )}
        <button
          className="cand key"
          onClick={() => {
            if (strokes.current.length) clearPad();
            else {
              onBackspace();
              setCandidates([]);
            }
          }}
          aria-label="Delete"
        >
          ⌫
        </button>
      </div>
      <div className="pad">
        <canvas
          ref={canvas}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        />
        <div className="pad-guide" aria-hidden />
        {busy > 0 && <div className="pad-busy" aria-hidden />}
        {error && <div className="pad-error">{error}</div>}
      </div>
    </div>
  );
}

function KeyboardIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M7.5 14h9" />
    </svg>
  );
}
