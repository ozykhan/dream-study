'use client';

import { useState } from 'react';

/** Drag (or use the arrow keys) to wipe between the old image and the new one. */
export function BeforeAfter(props: { before: string; after: string; beforeLabel: string; afterLabel: string; ratio: string; alt: string }) {
  const [pos, setPos] = useState(50);
  return (
    <div className="ba" style={{ aspectRatio: props.ratio }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={props.before} alt={`Before: ${props.alt}`} />
      <div className="ba-after" style={{ clipPath: `inset(0 0 0 ${pos}%)` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={props.after} alt={`After: ${props.alt}`} />
      </div>
      <span className="ba-label" style={{ left: 10 }}>
        {props.beforeLabel}
      </span>
      <span className="ba-label" style={{ right: 10 }}>
        {props.afterLabel}
      </span>
      <div className="ba-line" style={{ left: `${pos}%` }} />
      <div className="ba-knob" style={{ left: `${pos}%` }} aria-hidden>
        ⟷
      </div>
      <input type="range" min={0} max={100} step={1} value={pos} aria-label="Wipe between before and after" onChange={(e) => setPos(Number(e.target.value))} />
    </div>
  );
}
