import { useRef, useState } from "react";

/** A press shorter than this is a tap (latches on); longer is hold-to-talk. */
const TAP_MS = 300;

/**
 * One talk-button behaviour for the whole app:
 * - hold: records while pressed, sends on release;
 * - quick tap: stays on, tap again to send.
 *
 * `active` is whether recording is on. `onGestureEnd` runs on every pointer-up, a reliable
 * user gesture on iOS for resuming audio.
 */
export function usePushToTalk(opts: { active: boolean; start: () => void; stop: () => void; onGestureEnd?: () => void }) {
  const downAt = useRef(0);
  const startedHere = useRef(false);
  const [pressing, setPressing] = useState(false);

  const end = (cancelled: boolean) => {
    setPressing(false);
    opts.onGestureEnd?.();
    if (!startedHere.current) return;
    startedHere.current = false;
    if (cancelled || performance.now() - downAt.current >= TAP_MS) opts.stop();
  };

  return {
    /** True while the button is held down (vs latched on by a tap). */
    pressing,
    handlers: {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setPressing(true);
        if (opts.active) {
          // Latched on by an earlier tap: this press sends.
          startedHere.current = false;
          opts.stop();
          return;
        }
        downAt.current = performance.now();
        startedHere.current = true;
        opts.start();
      },
      onPointerUp: () => end(false),
      onPointerCancel: () => end(true),
      onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    },
  };
}
