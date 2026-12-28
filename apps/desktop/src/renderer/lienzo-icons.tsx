const paths = {
  frame: 'M7 3v18M17 3v18M3 7h18M3 17h18',
  rect: 'M3 5h18v14H3z',
  ellipse: 'M21 12a9 8 0 1 1-18 0 9 8 0 1 1 18 0',
  line: 'M4 20 20 4',
  arrow: 'M4 20 20 4m-11 0h11v11',
  text: 'M4 8V4h16v4m-8-4v16m-4 0h8',
  button: 'M11 17H5q-2 0-2-2V8q0-2 2-2h14q2 0 2 2v4M8 11h3m3 2 7 3-3 1-1 3z',
  image: 'M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M17 8a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 1 1 2.5 0',
  canvas: 'M3 3h8v8H3zM21 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M3 21l4-7 4 7zM14 14h7v7h-7z',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  video: 'M3 4h18v16H3zM10 9l5 3-5 3z',
  undo: 'M4 11h11a5 5 0 0 1 0 10h-4M9 6l-5 5 5 5',
  redo: 'M20 11H9a5 5 0 0 0 0 10h4m2-15 5 5-5 5',
  connectors: 'M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-3 3m3 5a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l3-3',
  layers: 'm2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
  fit: 'M8 3H3v5m13-5h5v5M8 21H3v-5m13 5h5v-5M7 8h10v8H7z',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  close: 'm6 6 12 12M18 6 6 18',
  next: 'm9 6 6 6-6 6',
  chevron: 'm6 9 6 6 6-6',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
};

export function LienzoIcon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg className="lienzo-icon" width={size} height={size} aria-hidden="true" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

/** Miniatura decorativa del editor. No representa un documento guardado. */
export function LienzoCover() {
  return (
    <svg className="lienzo-cover" viewBox="0 0 380 310" aria-hidden="true">
      <defs>
        <pattern id="lz-dots" width="14" height="14" patternUnits="userSpaceOnUse">
          <circle cx="7" cy="7" r="1.1" fill="currentColor" />
        </pattern>
        <linearGradient id="lz-sky" x2="0" y2="1">
          <stop stopColor="#3667d9" /><stop offset="1" stopColor="#9ad3ff" />
        </linearGradient>
      </defs>
      <rect width="380" height="310" fill="url(#lz-dots)" opacity=".4" />
      <g transform="rotate(9 194 145)">
        <rect x="89" y="48" width="220" height="162" rx="9" fill="var(--surface)" stroke="currentColor" />
        <path d="M115 62h68m-68 9h26" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
      </g>
      <g transform="rotate(-6 170 160)">
        <rect x="52" y="76" width="216" height="150" rx="6" fill="url(#lz-sky)" />
        <circle cx="201" cy="120" r="25" fill="#ffe6a5" />
        <path d="M52 166q47-48 108 0t108-8v59H52z" fill="#3567d6" />
        <path d="M52 192q44 29 108-5t108 2v37H52z" fill="#183b8c" />
        <path d="M45 69h230v164H45z" stroke="currentColor" strokeWidth="2" fill="none" />
        {[45, 275].map(x => [69, 233].map(y => <rect key={x + '-' + y} x={x-4} y={y-4} width="8" height="8" fill="var(--surface)" stroke="currentColor" strokeWidth="2" />))}
      </g>
      <path d="m237 182 49 21-21 6-8 21z" fill="#1e4bca" stroke="#fff" strokeWidth="3" strokeLinejoin="round" />
      <g transform="translate(265 224)">
        <rect width="72" height="32" rx="8" fill="var(--surface)" stroke="currentColor" />
        {['#316beb', '#96cfff', '#ffe6a5'].map((fill, i) => <circle key={fill} cx={17 + i*19} cy="16" r="7" fill={fill} />)}
      </g>
    </svg>
  );
}
