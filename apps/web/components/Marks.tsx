'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BRUSH_SIZES,
  MAX_MARKS,
  MAX_POINT_MARKS,
  MAX_POINTS_PER_STROKE,
  markShapes,
  POINT_DOT,
  strokePath,
  tidyMarks,
  type BrushSize,
  type Mark,
} from '@dream-study/contract/marks';
import { Icon, type IconName } from './Icon';

export type MarkImage = { url: string; width: number; height: number };
type Tool = Mark['tool'];

const TOOLS: Array<{ id: Tool; label: string; icon: IconName; hint: string }> = [
  { id: 'brush', label: 'Brush', icon: 'brush', hint: 'Brush over what to change' },
  { id: 'box', label: 'Box', icon: 'boxSelect', hint: 'Drag a box around the area' },
  { id: 'point', label: 'Point', icon: 'point', hint: 'Tap the thing to change, or the spot to add something' },
];

const SIZES: Array<{ id: BrushSize; label: string }> = [
  { id: 'small', label: 'Small brush' },
  { id: 'medium', label: 'Medium brush' },
  { id: 'large', label: 'Large brush' },
];

/** The marks drawn over an image, in the image's own pixels: the same shapes the server paints into the mask. */
export function MarksOverlay({ marks, width, height, className = 'marks-overlay' }: { marks: ReadonlyArray<Mark>; width: number; height: number; className?: string }) {
  const shapes = markShapes(marks, width, height, POINT_DOT);
  const short = Math.min(width, height);
  return (
    // "slice" lines the marks up with an image drawn with object-fit: cover, even in a box of another shape.
    <svg className={className} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
      {/* One translucent layer, so strokes that cross don't darken each other. */}
      <g opacity={0.55}>
        {shapes.map((s, i) =>
          s.kind === 'stroke' ? (
            <path key={i} d={strokePath(s.points)} fill="none" stroke="#8b5cf6" strokeWidth={s.width} strokeLinecap="round" strokeLinejoin="round" />
          ) : s.kind === 'rect' ? (
            <rect key={i} x={s.x} y={s.y} width={s.width} height={s.height} fill="#8b5cf6" opacity={0.6} />
          ) : null,
        )}
      </g>
      {shapes.map((s, i) =>
        s.kind === 'rect' ? (
          <rect
            key={i}
            x={s.x}
            y={s.y}
            width={s.width}
            height={s.height}
            fill="none"
            stroke="#c4b1ff"
            strokeWidth={short * 0.005}
            strokeDasharray={`${short * 0.02} ${short * 0.012}`}
          />
        ) : s.kind === 'dot' ? (
          <circle key={i} cx={s.x} cy={s.y} r={s.r} fill="#8b5cf6" stroke="#fff" strokeWidth={short * 0.006} />
        ) : null,
      )}
    </svg>
  );
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const tooSmall = (m: Mark) => m.tool === 'box' && (Math.abs(m.box[2] - m.box[0]) < 0.01 || Math.abs(m.box[3] - m.box[1]) < 0.01);

/**
 * Marks what to change on an image: brush over it, drag a box, or tap points, with undo and
 * clear. Full screen, with the tools along the bottom, so it works the same with a finger.
 */
export function MarkEditor(props: { image: MarkImage; subject: string; initial: ReadonlyArray<Mark> | null; onDone: (marks: Mark[]) => void; onCancel: () => void }) {
  const { image } = props;
  const [marks, setMarks] = useState<Mark[]>(() => (props.initial ? [...props.initial] : []));
  const [tool, setTool] = useState<Tool>('brush');
  const [size, setSize] = useState<BrushSize>('medium');
  const [note, setNote] = useState('');
  const [fit, setFit] = useState<{ w: number; h: number } | null>(null);
  const [hover, setHover] = useState<[number, number] | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  // The pointer drawing now, and which mark it draws.
  const drawing = useRef<{ pointer: number; index: number } | null>(null);

  // The image as large as the stage allows, in its own shape.
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const s = Math.min(el.clientWidth / image.width, el.clientHeight / image.height);
      setFit({ w: Math.floor(image.width * s), h: Math.floor(image.height * s) });
    };
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, [image.width, image.height]);

  const finish = useCallback(() => {
    const kept = tidyMarks(marks.filter((m) => !tooSmall(m)));
    if (kept.length > 0) props.onDone(kept);
  }, [marks, props]);

  const undo = useCallback(() => {
    setNote('');
    setMarks((list) => list.slice(0, -1));
  }, []);

  useEffect(() => {
    done.current?.focus();
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onCancel();
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      }
    };
    document.addEventListener('keydown', keys);
    // The page under the editor stays put.
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', keys);
      document.body.style.overflow = overflow;
    };
  }, [props, undo]);

  const at = (e: React.PointerEvent<SVGSVGElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
  };

  function down(e: React.PointerEvent<SVGSVGElement>) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (drawing.current) return; // a second finger does nothing
    e.preventDefault();
    if (marks.length >= MAX_MARKS) return setNote(`That is the most marks one message can carry (${MAX_MARKS}). Undo one to add another.`);
    const p = at(e);
    setNote('');
    if (tool === 'point') {
      if (marks.filter((m) => m.tool === 'point').length >= MAX_POINT_MARKS) return setNote(`Up to ${MAX_POINT_MARKS} points. Undo one, or brush instead.`);
      setMarks((list) => [...list, { tool: 'point', at: p }]);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = { pointer: e.pointerId, index: marks.length };
    setMarks((list) => [...list, tool === 'brush' ? { tool: 'brush', size: BRUSH_SIZES[size], points: [p] } : { tool: 'box', box: [p[0], p[1], p[0], p[1]] }]);
  }

  function move(e: React.PointerEvent<SVGSVGElement>) {
    const p = at(e);
    if (e.pointerType === 'mouse') setHover(p);
    const d = drawing.current;
    if (!d || d.pointer !== e.pointerId) return;
    setMarks((list) =>
      list.map((m, i) => {
        if (i !== d.index) return m;
        if (m.tool === 'box') return { ...m, box: [m.box[0], m.box[1], p[0], p[1]] };
        if (m.tool !== 'brush' || m.points.length >= MAX_POINTS_PER_STROKE) return m;
        const last = m.points[m.points.length - 1];
        // Points closer than a few pixels add nothing but size.
        return Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.004 ? m : { ...m, points: [...m.points, p] };
      }),
    );
  }

  function up(e: React.PointerEvent<SVGSVGElement>) {
    const d = drawing.current;
    if (!d || d.pointer !== e.pointerId) return;
    drawing.current = null;
    setMarks((list) => list.filter((m, i) => i !== d.index || !tooSmall(m)));
  }

  const kept = marks.filter((m) => !tooSmall(m));
  const short = Math.min(image.width, image.height);
  const hint = TOOLS.find((t) => t.id === tool)!.hint;

  return (
    <div className="mark-editor" role="dialog" aria-modal="true" aria-label={`Mark what to change on the ${props.subject}`}>
      <header className="mark-head">
        <div className="mark-title">
          <strong>Mark what to change</strong>
          <span>{note || `${hint}, then say what to do there.`}</span>
        </div>
        <button type="button" className="btn btn-sm btn-ghost mark-close" aria-label="Close without marking" onClick={props.onCancel}>
          <Icon name="x" size={16} />
        </button>
      </header>

      <div className="mark-stage" ref={stage}>
        {fit && (
          <div className="mark-canvas" style={{ width: fit.w, height: fit.h }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image.url} alt={`The ${props.subject}`} draggable={false} />
            <MarksOverlay marks={marks} width={image.width} height={image.height} />
            <svg
              className="mark-input"
              data-tool={tool}
              viewBox={`0 0 ${image.width} ${image.height}`}
              preserveAspectRatio="none"
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onPointerLeave={() => setHover(null)}
            >
              {tool === 'brush' && hover && !drawing.current && (
                <circle
                  cx={hover[0] * image.width}
                  cy={hover[1] * image.height}
                  r={(BRUSH_SIZES[size] * short) / 2}
                  fill="none"
                  stroke="#fff"
                  strokeOpacity={0.8}
                  strokeWidth={short * 0.003}
                />
              )}
            </svg>
          </div>
        )}
      </div>

      <footer className="mark-tools">
        <div className="mark-group" role="group" aria-label="Tool">
          {TOOLS.map((t) => (
            <button key={t.id} type="button" className="mark-tool" aria-pressed={tool === t.id} title={t.hint} onClick={() => setTool(t.id)}>
              <Icon name={t.icon} size={16} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        <div className="mark-group mark-sizes" role="group" aria-label="Brush size" data-hidden={tool !== 'brush' || undefined}>
          {SIZES.map((s) => (
            <button key={s.id} type="button" className="mark-size" aria-pressed={size === s.id} aria-label={s.label} title={s.label} onClick={() => setSize(s.id)}>
              <span style={{ width: 6 + BRUSH_SIZES[s.id] * 110, height: 6 + BRUSH_SIZES[s.id] * 110 }} />
            </button>
          ))}
        </div>
        <div className="mark-group mark-history">
          <button type="button" className="mark-tool" disabled={marks.length === 0} onClick={undo} title="Undo the last mark">
            <Icon name="undo" size={16} />
            <span>Undo</span>
          </button>
          <button
            type="button"
            className="mark-tool"
            disabled={marks.length === 0}
            onClick={() => {
              setNote('');
              setMarks([]);
            }}
            title="Clear every mark"
          >
            <Icon name="eraser" size={16} />
            <span>Clear</span>
          </button>
        </div>
        <div className="mark-actions">
          <button type="button" className="btn btn-sm" onClick={props.onCancel}>
            Cancel
          </button>
          <button ref={done} type="button" className="btn btn-sm btn-primary" disabled={kept.length === 0} onClick={finish}>
            Done
          </button>
        </div>
      </footer>
    </div>
  );
}
