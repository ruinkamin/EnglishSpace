"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { saveWhiteboardAction } from "@/app/actions/classroom";

const W = 1600;
const H = 1000;
type Pt = [number, number];
export type BoardElement = {
  id: string;
  type: "path" | "text" | "rect" | "ellipse" | "arrow" | "image" | "material";
  x: number; y: number; w: number; h: number;
  color?: string;
  text?: string;
  href?: string;
  url?: string;
  points?: Pt[];
};
type Tool = "select" | "pen" | "text" | "eraser" | "rect" | "ellipse" | "arrow";
type Drag = { mode: "draw" | "move" | "resize"; id: string; start: Pt; orig: BoardElement; before: BoardElement[] };

const COLORS = ["#4f46e5", "#0f172a", "#dc2626", "#059669", "#7c3aed"];
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function bboxOf(el: BoardElement) {
  if (el.type === "text") return { x: el.x, y: el.y, w: Math.max(el.w, 40), h: Math.max(el.h, 28) };
  return { x: el.x, y: el.y, w: Math.max(el.w, 4), h: Math.max(el.h, 4) };
}

export default function Whiteboard({
  lessonId,
  initialElements,
  materials,
  isTutor,
}: {
  lessonId: string;
  initialElements: BoardElement[];
  materials: { id: string; title: string; url?: string }[];
  isTutor: boolean;
}) {
  const [elements, setElements] = useState<BoardElement[]>(initialElements);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [textInput, setTextInput] = useState("");
  const [materialId, setMaterialId] = useState(materials[0]?.id ?? "");
  const [selected, setSelected] = useState<string | null>(null);
  const [past, setPast] = useState<BoardElement[][]>([]);
  const [future, setFuture] = useState<BoardElement[][]>([]);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const myId = useRef(newId());
  const drag = useRef<Drag | null>(null);
  const elementsRef = useRef(elements);
  const lastBroadcast = useRef(0);
  useEffect(() => {
    elementsRef.current = elements;
  }, [elements]);

  const broadcast = useCallback((next: BoardElement[]) => {
    const channel = channelRef.current;
    if (!channel) return;
    void channel.send({ type: "broadcast", event: "state", payload: { elements: next, from: myId.current } });
  }, []);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    if (!supabase) return;
    const channel = supabase.channel(`whiteboard:${lessonId}`, { config: { broadcast: { self: false } } });
    channel.on("broadcast", { event: "state" }, (message) => {
      const payload = message.payload as { elements?: BoardElement[]; from?: string } | undefined;
      if (!payload || payload.from === myId.current || !Array.isArray(payload.elements)) return;
      setElements(payload.elements);
      setDirty(true);
    });
    channel.subscribe();
    channelRef.current = channel;
    return () => {
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [lessonId]);

  const commit = useCallback((next: BoardElement[]) => {
    setPast((p) => [...p.slice(-49), elementsRef.current]);
    setFuture([]);
    setElements(next);
    setDirty(true);
    broadcast(next);
  }, [broadcast]);

  const point = (event: React.PointerEvent): Pt => {
    const rect = svgRef.current!.getBoundingClientRect();
    return [(event.clientX - rect.left) * (W / rect.width), (event.clientY - rect.top) * (H / rect.height)];
  };

  const hit = (p: Pt): BoardElement | undefined => {
    for (let i = elementsRef.current.length - 1; i >= 0; i -= 1) {
      const el = elementsRef.current[i];
      const b = bboxOf(el);
      if (p[0] >= b.x - 8 && p[0] <= b.x + b.w + 8 && p[1] >= b.y - 8 && p[1] <= b.y + b.h + 8) return el;
    }
    return undefined;
  };

  function onPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    const p = point(event);
    if (tool === "select") {
      const target = hit(p);
      if (!target) { setSelected(null); return; }
      setSelected(target.id);
      const b = bboxOf(target);
      const resize = Math.abs(p[0] - (b.x + b.w)) < 22 && Math.abs(p[1] - (b.y + b.h)) < 22
        && target.type !== "path" && target.type !== "text";
      drag.current = { mode: resize ? "resize" : "move", id: target.id, start: p, orig: { ...target }, before: elementsRef.current };
      return;
    }
    if (tool === "eraser") {
      const target = hit(p);
      if (target) commit(elementsRef.current.filter((el) => el.id !== target.id));
      return;
    }
    if (tool === "pen") {
      const el: BoardElement = { id: newId(), type: "path", x: p[0], y: p[1], w: 1, h: 1, color, points: [p] };
      drag.current = { mode: "draw", id: el.id, start: p, orig: el, before: elementsRef.current };
      setElements([...elementsRef.current, el]);
      return;
    }
    if (tool === "rect" || tool === "ellipse" || tool === "arrow") {
      const el: BoardElement = { id: newId(), type: tool, x: p[0], y: p[1], w: 1, h: 1, color };
      drag.current = { mode: "draw", id: el.id, start: p, orig: el, before: elementsRef.current };
      setElements([...elementsRef.current, el]);
      return;
    }
    if (tool === "text") {
      const value = (textInput.trim() || "Text").slice(0, 200);
      const fontSize = 40;
      const lines = Math.max(1, Math.ceil(value.length / 26));
      const el: BoardElement = { id: newId(), type: "text", x: p[0], y: p[1], w: Math.min(1200, value.length * fontSize * 0.56), h: lines * fontSize * 1.2, color, text: value };
      commit([...elementsRef.current, el]);
      setSelected(el.id);
      return;
    }
  }

  function onPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d) return;
    const p = point(event);
    const next = elementsRef.current.map((el) => {
      if (el.id !== d.id) return el;
      if (d.mode === "draw") {
        if (el.type === "path") {
          const points = [...(el.points ?? []), p] as Pt[];
          const xs = points.map((q) => q[0]); const ys = points.map((q) => q[1]);
          const x = Math.min(...xs); const y = Math.min(...ys);
          return { ...el, points, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
        }
        const x = Math.min(d.start[0], p[0]); const y = Math.min(d.start[1], p[1]);
        return { ...el, x, y, w: Math.max(4, Math.abs(p[0] - d.start[0])), h: Math.max(4, Math.abs(p[1] - d.start[1])) };
      }
      if (d.mode === "move") {
        const dx = p[0] - d.start[0]; const dy = p[1] - d.start[1];
        const moved: BoardElement = { ...d.orig, x: d.orig.x + dx, y: d.orig.y + dy };
        if (d.orig.points) moved.points = d.orig.points.map((q) => [q[0] + dx, q[1] + dy] as Pt);
        return moved;
      }
      const b = bboxOf(d.orig);
      const sx = Math.max(0.15, (p[0] - d.orig.x) / Math.max(1, b.w));
      const sy = Math.max(0.15, (p[1] - d.orig.y) / Math.max(1, b.h));
      const scaled: BoardElement = { ...d.orig, w: Math.max(4, b.w * sx), h: Math.max(4, b.h * sy) };
      if (d.orig.points) {
        scaled.points = d.orig.points.map((q) => [d.orig.x + (q[0] - d.orig.x) * sx, d.orig.y + (q[1] - d.orig.y) * sy] as Pt);
      }
      return scaled;
    });
    setElements(next);
    if (Date.now() - lastBroadcast.current > 110) {
      lastBroadcast.current = Date.now();
      broadcast(next);
    }
  }

  function onPointerUp() {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setPast((p) => [...p.slice(-49), d.before]);
    setFuture([]);
    setDirty(true);
    broadcast(elementsRef.current);
  }

  function undo() {
    if (!past.length) return;
    const previous = past[past.length - 1];
    setFuture((f) => [elementsRef.current, ...f].slice(0, 50));
    setPast(past.slice(0, -1));
    setElements(previous);
    setDirty(true);
    broadcast(previous);
  }
  function redo() {
    if (!future.length) return;
    const next = future[0];
    setPast((p) => [...p, elementsRef.current].slice(-50));
    setFuture(future.slice(1));
    setElements(next);
    setDirty(true);
    broadcast(next);
  }
  function clearBoard() {
    if (!elementsRef.current.length) return;
    commit([]);
    setSelected(null);
  }
  function discardChanges() {
    setElements(initialElements);
    setPast([]); setFuture([]); setSelected(null); setDirty(false);
    broadcast(initialElements);
    setStatus("Restored the last saved version.");
  }
  async function save() {
    setSaving(true);
    setStatus("");
    const result = await saveWhiteboardAction(lessonId, { elements: elementsRef.current });
    setSaving(false);
    setStatus(result.ok === true ? "Saved" : `Save failed: ${result.error}`);
    if (result.ok === true) setDirty(false);
  }
  function addImage(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { setStatus("Only image files can be added to the board."); return; }
    if (file.size > 1_200_000) { setStatus("Image is too large (max 1.2 MB)."); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const href = typeof reader.result === "string" ? reader.result : "";
      if (!href) return;
      const el: BoardElement = { id: newId(), type: "image", x: W / 2 - 240, y: H / 2 - 160, w: 480, h: 320, href };
      commit([...elementsRef.current, el]);
      setSelected(el.id);
    };
    reader.readAsDataURL(file);
  }
  function addMaterial() {
    const material = materials.find((m) => m.id === materialId);
    if (!material) return;
    const el: BoardElement = { id: newId(), type: "material", x: 160, y: 120, w: 520, h: 84, text: material.title.slice(0, 70), url: material.url ?? "" };
    commit([...elementsRef.current, el]);
  }

  const selectedElement = useMemo(() => elements.find((el) => el.id === selected), [elements, selected]);

  const tools: { key: Tool; label: string }[] = [
    { key: "select", label: "Select" }, { key: "pen", label: "Pen" }, { key: "text", label: "Text" },
    { key: "eraser", label: "Eraser" }, { key: "rect", label: "Rectangle" }, { key: "ellipse", label: "Ellipse" },
    { key: "arrow", label: "Arrow" },
  ];

  return (
    <div className="whiteboard">
      <div className="whiteboard-toolbar">
        {tools.map((t) => (
          <button key={t.key} type="button" className={tool === t.key ? "whiteboard-tool is-active" : "whiteboard-tool"} onClick={() => setTool(t.key)}>{t.label}</button>
        ))}
        {COLORS.map((c) => (
          <button key={c} type="button" aria-label={`Colour ${c}`} className={color === c ? "whiteboard-swatch is-active" : "whiteboard-swatch"} style={{ background: c }} onClick={() => setColor(c)} />
        ))}
        <input className="whiteboard-text" value={textInput} onChange={(e) => setTextInput(e.target.value)} placeholder="Text for the board" maxLength={200} />
        {materials.length > 0 && (
          <>
            <select className="whiteboard-text" value={materialId} onChange={(e) => setMaterialId(e.target.value)}>
              {materials.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
            </select>
            <button type="button" className="whiteboard-tool" onClick={addMaterial}>Add material</button>
          </>
        )}
        <label className="whiteboard-tool whiteboard-file">
          Image
          <input type="file" accept="image/*" onChange={addImage} />
        </label>
        <button type="button" className="whiteboard-tool" onClick={undo} disabled={!past.length}>Undo</button>
        <button type="button" className="whiteboard-tool" onClick={redo} disabled={!future.length}>Redo</button>
        <button type="button" className="whiteboard-tool" onClick={clearBoard}>Clear</button>
        <button type="button" className="whiteboard-tool" onClick={discardChanges} title="Restore the last saved version">Restore saved</button>
        <button type="button" className="primary-button compact-button" onClick={save} disabled={saving}>{saving ? "Saving…" : dirty ? "Save changes" : "Saved"}</button>
      </div>
      {status ? <p className="muted whiteboard-status">{status}</p> : null}
      <div className="whiteboard-canvas">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <rect x={0} y={0} width={W} height={H} fill="#ffffff" />
          {elements.map((el) => (
            <g key={el.id} style={{ cursor: tool === "select" ? "move" : "crosshair" }}>
              {el.type === "path" && (
                <polyline points={(el.points ?? []).map((q) => `${q[0]},${q[1]}`).join(" ")} fill="none" stroke={el.color ?? "#4f46e5"} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" />
              )}
              {el.type === "rect" && (
                <rect x={el.x} y={el.y} width={el.w} height={el.h} rx={10} fill="rgba(79,70,229,0.05)" stroke={el.color ?? "#4f46e5"} strokeWidth={4} />
              )}
              {el.type === "ellipse" && (
                <ellipse cx={el.x + el.w / 2} cy={el.y + el.h / 2} rx={el.w / 2} ry={el.h / 2} fill="rgba(79,70,229,0.05)" stroke={el.color ?? "#4f46e5"} strokeWidth={4} />
              )}
              {el.type === "arrow" && (
                <>
                  <line x1={el.x} y1={el.y} x2={el.x + el.w} y2={el.y + el.h} stroke={el.color ?? "#4f46e5"} strokeWidth={4} strokeLinecap="round" />
                  <circle cx={el.x + el.w} cy={el.y + el.h} r={9} fill={el.color ?? "#4f46e5"} />
                </>
              )}
              {el.type === "text" && (
                <text x={el.x} y={el.y + 36} fill={el.color ?? "#0f172a"} fontSize={40} fontFamily="Inter, system-ui, sans-serif">{el.text}</text>
              )}
              {el.type === "image" && (
                <image href={el.href} x={el.x} y={el.y} width={el.w} height={el.h} preserveAspectRatio="xMidYMid meet" />
              )}
              {el.type === "material" && (
                <a href={el.url || undefined} target="_blank" rel="noreferrer">
                  <rect x={el.x} y={el.y} width={el.w} height={el.h} rx={14} fill="#eef2ff" stroke="#6366f1" strokeWidth={2} strokeDasharray="8 6" />
                  <text x={el.x + 20} y={el.y + 52} fill="#312e81" fontSize={28} fontFamily="Inter, system-ui, sans-serif">{el.text}</text>
                </a>
              )}
              {selected === el.id && (() => {
                const b = bboxOf(el);
                return (
                  <>
                    <rect x={b.x - 6} y={b.y - 6} width={b.w + 12} height={b.h + 12} fill="none" stroke="#6366f1" strokeWidth={2} strokeDasharray="6 5" />
                    {el.type !== "path" && el.type !== "text" && (
                      <rect x={b.x + b.w - 4} y={b.y + b.h - 4} width={18} height={18} fill="#6366f1" stroke="#fff" strokeWidth={2} />
                    )}
                  </>
                );
              })()}
            </g>
          ))}
        </svg>
      </div>
      <p className="muted whiteboard-hint">
        {isTutor
          ? "Select an object to move it; drag the square handle to resize. Changes appear for the student in real time."
          : "You can draw, type and move objects. Round frames are hidden from students."}
        {selectedElement && tool === "select" ? " Object selected." : ""}
      </p>
    </div>
  );
}
