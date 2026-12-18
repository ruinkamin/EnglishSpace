"use client";

import { useEffect, useRef, useState } from "react";

/** Lesson countdown timer with start/pause/reset. Uses wall-clock time so it stays accurate across tab switches. */
export default function LessonTimer({ minutes }: { minutes: number }) {
  const total = Math.max(1, minutes) * 60;
  const [remaining, setRemaining] = useState(total);
  const [running, setRunning] = useState(false);
  const endAt = useRef<number | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!running) return;
    const tick = () => {
      if (endAt.current === null) return;
      const left = Math.max(0, Math.round((endAt.current - Date.now()) / 1000));
      setRemaining(left);
      if (left === 0) { setRunning(false); setDone(true); }
    };
    const timer = window.setInterval(tick, 1000);
    tick();
    return () => window.clearInterval(timer);
  }, [running]);

  const start = () => {
    endAt.current = Date.now() + remaining * 1000;
    setDone(false);
    setRunning(true);
  };
  const pause = () => { setRunning(false); endAt.current = null; };
  const reset = () => { setRunning(false); endAt.current = null; setRemaining(total); setDone(false); };
  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");

  return (
    <div className={done ? "lesson-timer is-done" : "lesson-timer"}>
      <strong aria-live="polite">{mm}:{ss}</strong>
      {running ? (
        <button type="button" className="whiteboard-tool" onClick={pause}>Pause</button>
      ) : (
        <button type="button" className="whiteboard-tool" onClick={start} disabled={remaining === 0}>Start</button>
      )}
      <button type="button" className="whiteboard-tool" onClick={reset}>Reset</button>
      {done ? <span className="muted">Lesson time is up</span> : null}
    </div>
  );
}
