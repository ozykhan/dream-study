// Marks a visitor draws on an image to say where a change goes: brush strokes, boxes and points.
// Coordinates run from 0 to 1 across the image's width and height, so they fit any copy of it.
// The browser draws them from markShapes and the server paints the mask the edit model gets from
// the same shapes, so what people see is what gets changed.

import { Schema } from 'effect';

/** Brush widths as a share of the image's short side. */
export const BRUSH_SIZES = { small: 0.03, medium: 0.06, large: 0.12 } as const;
export type BrushSize = keyof typeof BRUSH_SIZES;

/** How far around a point a "spot" (a place to add something) reaches, as a share of the short side. */
export const SPOT_RADIUS = 0.1;
/** The area around a point when the thing under it could not be picked out, as a share of the short side. */
export const OBJECT_RADIUS = 0.07;
/** Shown size of a point in the editor and the bubble. */
export const POINT_DOT = 0.018;

export const MAX_MARKS = 20;
export const MAX_POINTS_PER_STROKE = 400;
/** Each point can cost a call to pick out the object under it, so there are few. */
export const MAX_POINT_MARKS = 3;

const Unit = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
const At = Schema.Tuple([Unit, Unit]);

export const BrushMark = Schema.Struct({
  tool: Schema.Literal('brush'),
  /** Width as a share of the image's short side. */
  size: Schema.Number.check(Schema.isBetween({ minimum: 0.005, maximum: 0.3 })),
  points: Schema.Array(At).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_POINTS_PER_STROKE)),
});
export const BoxMark = Schema.Struct({
  tool: Schema.Literal('box'),
  /** Left, top, right, bottom. */
  box: Schema.Tuple([Unit, Unit, Unit, Unit]).check(
    Schema.makeFilter(([x0, y0, x1, y1]: readonly [number, number, number, number]) => x1 - x0 >= 0.01 && y1 - y0 >= 0.01, { message: 'A box is too small.' }),
  ),
});
export const PointMark = Schema.Struct({ tool: Schema.Literal('point'), at: At });
export type BrushMark = typeof BrushMark.Type;
export type BoxMark = typeof BoxMark.Type;
export type PointMark = typeof PointMark.Type;

export const Mark = Schema.Union([BrushMark, BoxMark, PointMark]);
export type Mark = typeof Mark.Type;

export const Marks = Schema.Array(Mark).check(
  Schema.isMinLength(1, { message: 'Mark the area first.' }),
  Schema.isMaxLength(MAX_MARKS, { message: `Use at most ${MAX_MARKS} marks.` }),
  Schema.makeFilter((ms: ReadonlyArray<Mark>) => ms.filter((m) => m.tool === 'point').length <= MAX_POINT_MARKS, {
    message: `Use at most ${MAX_POINT_MARKS} points.`,
  }),
);
export type Marks = typeof Marks.Type;

/** What the marks are for, as the agent decided: the thing at the marks, or a place to add something. */
export type MarkArea = 'object' | 'spot';

/**
 * A marked edit as stored with the creation: the marks, what they are for, and the thing a point is on.
 * `words` are the words the area itself must show, which decide the model; edits stored before
 * 2026-12-06 have none. `erase` marks an edit that only removes what is marked, with nothing new
 * in its place.
 */
export type Region = { marks: Marks; area: MarkArea; object: string | null; words?: string[]; erase?: boolean };

// ---------- shapes ----------

export type MarkShape =
  | { kind: 'stroke'; points: Array<[number, number]>; width: number }
  | { kind: 'rect'; x: number; y: number; width: number; height: number }
  | { kind: 'dot'; x: number; y: number; r: number };

/**
 * The marks in pixels on a `w` by `h` image. A point is a dot of `pointRadius` (a share of the
 * short side): small to show it, larger for the area it stands for in the mask.
 */
export function markShapes(marks: ReadonlyArray<Mark>, w: number, h: number, pointRadius = POINT_DOT): MarkShape[] {
  const short = Math.min(w, h);
  return marks.map((m): MarkShape => {
    if (m.tool === 'brush') return { kind: 'stroke', points: m.points.map(([x, y]) => [x * w, y * h]), width: m.size * short };
    if (m.tool === 'box') {
      const [x0, y0, x1, y1] = m.box;
      return { kind: 'rect', x: x0 * w, y: y0 * h, width: (x1 - x0) * w, height: (y1 - y0) * h };
    }
    return { kind: 'dot', x: m.at[0] * w, y: m.at[1] * h, r: pointRadius * short };
  });
}

const n = (v: number) => Math.round(v * 10) / 10;

/** An SVG path for a stroke. One point is a zero-length line, which round caps draw as a dot. */
export function strokePath(points: ReadonlyArray<readonly [number, number]>): string {
  if (points.length === 0) return '';
  const [first, ...rest] = points;
  const head = `M${n(first[0])} ${n(first[1])}`;
  return rest.length === 0 ? `${head}l0.01 0` : `${head}${rest.map(([x, y]) => `L${n(x)} ${n(y)}`).join('')}`;
}

/** The marks as SVG elements of one colour, for the server's mask (white on black). */
export function shapesSvg(shapes: ReadonlyArray<MarkShape>, colour: string): string {
  return shapes
    .map((s) => {
      if (s.kind === 'stroke')
        return `<path d="${strokePath(s.points)}" fill="none" stroke="${colour}" stroke-width="${n(s.width)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      if (s.kind === 'rect') return `<rect x="${n(s.x)}" y="${n(s.y)}" width="${n(s.width)}" height="${n(s.height)}" fill="${colour}"/>`;
      return `<circle cx="${n(s.x)}" cy="${n(s.y)}" r="${n(s.r)}" fill="${colour}"/>`;
    })
    .join('');
}

/** Rounds coordinates to 4 places, so a message stays small. */
export function tidyMarks(marks: ReadonlyArray<Mark>): Mark[] {
  const r = (v: number) => Math.min(1, Math.max(0, Math.round(v * 10_000) / 10_000));
  return marks.map((m): Mark => {
    if (m.tool === 'brush') return { tool: 'brush', size: Math.round(m.size * 1000) / 1000, points: m.points.map(([x, y]) => [r(x), r(y)] as const) };
    if (m.tool === 'box') {
      const [a, b, c, d] = m.box;
      return { tool: 'box', box: [r(Math.min(a, c)), r(Math.min(b, d)), r(Math.max(a, c)), r(Math.max(b, d))] };
    }
    return { tool: 'point', at: [r(m.at[0]), r(m.at[1])] };
  });
}

// ---------- in words ----------

/** The box around the marks, in 0-1 coordinates, with points counted at `pointRadius`. */
export function marksBounds(marks: ReadonlyArray<Mark>, aspect = 1, pointRadius = POINT_DOT): { x0: number; y0: number; x1: number; y1: number } {
  // Shares of the short side become shares of each axis.
  const rx = (v: number) => (aspect >= 1 ? v / aspect : v);
  const ry = (v: number) => (aspect >= 1 ? v : v * aspect);
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  const add = (x: number, y: number, padX: number, padY: number) => {
    x0 = Math.min(x0, x - padX);
    y0 = Math.min(y0, y - padY);
    x1 = Math.max(x1, x + padX);
    y1 = Math.max(y1, y + padY);
  };
  for (const m of marks) {
    if (m.tool === 'brush') for (const [x, y] of m.points) add(x, y, rx(m.size / 2), ry(m.size / 2));
    else if (m.tool === 'box') {
      add(m.box[0], m.box[1], 0, 0);
      add(m.box[2], m.box[3], 0, 0);
    } else add(m.at[0], m.at[1], rx(pointRadius), ry(pointRadius));
  }
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return { x0: c(x0), y0: c(y0), x1: c(x1), y1: c(y1) };
}

/** "the upper left", "the centre", "the bottom right" for a point in 0-1 coordinates. */
export function placeWords(x: number, y: number): string {
  const col = x < 1 / 3 ? 'left' : x > 2 / 3 ? 'right' : '';
  const row = y < 1 / 3 ? 'top' : y > 2 / 3 ? 'bottom' : '';
  if (!col && !row) return 'the centre';
  if (!row) return `the middle ${col}`;
  if (!col) return `the ${row} centre`;
  return `the ${row} ${col}`;
}

/** The marks in a line for the agent: what was drawn, where, and about how big. */
export function describeMarks(marks: ReadonlyArray<Mark>, aspect = 1): string {
  const parts = marks.map((m) => {
    if (m.tool === 'point') return `a point in ${placeWords(m.at[0], m.at[1])}`;
    const b = marksBounds([m], aspect);
    const share = Math.max(1, Math.round((b.x1 - b.x0) * (b.y1 - b.y0) * 100));
    const where = placeWords((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    return `${m.tool === 'box' ? 'a box' : 'a brushed area'} in ${where}, about ${share}% of the image`;
  });
  // Brush strokes next to each other are one area to the visitor; say so once.
  const unique = [...new Set(parts)];
  return unique.length === 1 ? unique[0] : `${unique.length} marks: ${unique.join('; ')}`;
}

/** How many points the marks have: the server may pick out what is under each one. */
export const pointCount = (marks: ReadonlyArray<Mark>) => marks.filter((m) => m.tool === 'point').length;

/** SAM 3 runs for each point of a region that is about the thing under it, when the agent named that thing. */
export function segmentCalls(region: Region): number {
  return region.area === 'object' && region.object ? pointCount(region.marks) : 0;
}
