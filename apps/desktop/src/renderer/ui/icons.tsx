// Approved v8 actions and brand vector marks; source geometry in design/escritorio.html & design/forja*.svg.
const glyphs = {
  'home': <g><path d="M3 10 12 3l9 7v10h-6v-7H9v7H3z"/></g>,
  'panel': <g><rect x="3" y="4" width="18" height="16" rx="1"/><path d="M15 4v16M17 8h2M17 11h2"/></g>,
  'list': <g><path d="m3 6 1.5 1.5L7 4m3 2h11M3 12l1.5 1.5L7 10m3 2h11M3 18l1.5 1.5L7 16m3 2h11"/></g>,
  'send': <g><path d="M12 20V4m-7 7 7-7 7 7"/></g>,
  'chat': <g><path d="M20 4H4v13h5l3 4 3-4h5z"/><path d="M8 9h8M8 13h5"/></g>,
  'check': <g><path d="m4 12 5 5L20 6"/></g>,
  'close': <g><path d="m6 6 12 12M6 18 18 6"/></g>,
  'copy': <g><rect x="8" y="8" width="12" height="12" rx="1"/><path d="M15 4H7a2 2 0 0 0-2 2v9"/></g>,
  'download': <g><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></g>,
  'filter': <g><path d="M4 5h16l-6 7v7l-4 2v-9z"/></g>,
  'folder': <g><path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3z"/></g>,
  'history': <g><path d="M4 8a8 8 0 1 1 0 8M4 3v5h5m3-2v6l4 2"/></g>,
  'info': <g><circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7" r=".6"/></g>,
  'link': <g><path d="m9 15 6-6m-7 4-2 2a3.5 3.5 0 0 0 5 5l3-3m-4-10 3-3a3.5 3.5 0 0 1 5 5l-2 2"/></g>,
  'more': <g><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></g>,
  'open': <g><path d="M14 4h6v6m0-6-9 9M10 5H5v14h14v-5"/></g>,
  'pause': <g><path d="M8 5v14M16 5v14"/></g>,
  'play': <g><path d="m7 4 13 8-13 8z"/></g>,
  'plus': <g><path d="M12 4v16M4 12h16"/></g>,
  'rename': <g><path d="m5 15 11-11 4 4L9 19l-5 1zM13 7l4 4"/></g>,
  'retry': <g><path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/></g>,
  'search': <g><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></g>,
  'settings': <g><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="var(--chrome, var(--canvas))"/><circle cx="15" cy="12" r="2" fill="var(--chrome, var(--canvas))"/><circle cx="8" cy="18" r="2" fill="var(--chrome, var(--canvas))"/></g>,
  'shield': <g><path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6z"/><path d="m8 12 3 3 5-5"/></g>,
  'team': <g><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20a6 6 0 0 1 12 0M15 16.3A4.5 4.5 0 0 1 21 20"/></g>,
  'stop': <g><rect x="6" y="6" width="12" height="12" rx="1"/></g>,
  'trash': <g><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/></g>,
  'undo': <g><path d="m8 5-5 5 5 5M3 10h11a6 6 0 0 1 6 6v3"/></g>,
  'warning': <g><path d="M10.2 4.7a2 2 0 0 1 3.6 0L21 18a2 2 0 0 1-1.8 3H4.8A2 2 0 0 1 3 18zM12 9v5"/><circle cx="12" cy="17.5" r=".6"/></g>,
};

export type ActionIconName = keyof typeof glyphs;

export function ActionIcon({ name, size = 16, className = 'ui-icon' }: { name: ActionIconName; size?: 16 | 24 | number; className?: string }) {
  return (
    <svg
      className={className}
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {glyphs[name]}
    </svg>
  );
}

/** Símbolo vectorial oficial de ARCONTE («Vector» en Futurismo industrial). */
export type MarkSignal = 'idle' | 'working' | 'needs' | 'done';
export function ArconteMark({ size = 24, className = 'ui-icon', signal = 'idle' }: { size?: number; className?: string; signal?: MarkSignal }) {
  return (
    <svg className={className} aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 100 100">
      <path fill="none" stroke="currentColor" strokeWidth="9" strokeLinecap="square" d="M19 15H8v70h11M81 15h11v70H81M29 68l21-36 21 36" />
      <rect className="signal-core" data-state={signal} x="43" y="61" width="14" height="14" />
    </svg>
  );
}

/** Rótulo vectorial de FORJA adaptable a tema claro/oscuro vía currentColor. */
export function ForjaWordmark({ width = 66, height = 14 }: { width?: number; height?: number }) {
  return (
    <svg className="ui-icon" role="img" aria-label="FORJA" focusable="false" width={width} height={height} viewBox="0 0 110 22">
      <g fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="square" strokeLinejoin="bevel">
        <path d="M3 18.5v-15h14M3 10.5h11" />
        <path d="M26 3.5h11l3 3v9l-3 3H26l-3-3v-9z" />
        <path d="M47 18.5v-15h13l2 2v4l-2 2H47m9 0 7 7" />
        <path d="M83 3.5V15l-3.5 3.5h-8L68 15" />
        <path d="m90 18.5 7-15h3l7 15m-14.5-5h12" />
      </g>
    </svg>
  );
}

/** Gesto de tinta de LIENZO, con las curvas redibujadas a partir de la marca aprobada. */
export function LienzoMark({ size = 24, className = 'ui-icon' }: { size?: number; className?: string }) {
  return (
    <svg className={`${className} lienzo-mark`} aria-hidden="true" focusable="false" width={size} height={size} viewBox="7 21 242 242" fill="currentColor">
      <path d="M17 214C16 208 39 195 67 178C85 166 109 149 115 139C119 133 116 128 110 128
        C102 129 94 129 93 124C90 116 96 106 104 97C118 82 137 71 156 67
        C176 63 190 67 197 74C204 82 203 95 199 104C194 117 182 127 175 132
        C145 152 105 172 51 195C96 185 129 173 154 161C174 150 197 136 211 136
        C227 133 235 140 235 152C236 168 226 182 213 194C192 211 169 217 149 218H36
        C23 218 16 218 17 214Z" />
      <path d="M168 145C182 130 210 104 219 82L239 81C234 99 221 113 209 123C197 133 181 143 168 145Z" />
    </svg>
  );
}

/** Rótulo vectorial minimalista de LIENZO adaptable a tema claro/oscuro. */
export function LienzoWordmark({ width = 76, height = 14 }: { width?: number; height?: number }) {
  return (
    <svg className="ui-icon" role="img" aria-label="LIENZO" focusable="false" width={width} height={height} viewBox="0 0 128 22">
      <g fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="square" strokeLinejoin="bevel">
        <path d="M3 3.5v15h13" />
        <path d="M24 3.5v15" />
        <path d="M34 18.5v-15h14M34 11h11M34 18.5h14" />
        <path d="M56 18.5v-15l15 15v-15" />
        <path d="M79 3.5h15l-15 15h15" />
        <path d="M104 3.5h13l3 3v9l-3 3h-13l-3-3v-9z" />
      </g>
    </svg>
  );
}
