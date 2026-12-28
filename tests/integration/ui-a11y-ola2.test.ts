import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import { computeWcagContrastRatio } from '../../packages/contracts/src/visual-studio.ts';
import {
  READING_PREFS_CHANGED_EVENT,
  readLiveAnnouncePreference,
} from '../../apps/desktop/src/renderer/ui/use-live-announce.ts';

function readRendererFile(relPath: string): string {
  return readFileSync(new URL(`../../apps/desktop/src/renderer/${relPath}`, import.meta.url), 'utf8');
}

function extractButtonOpeningTags(source: string): string[] {
  const tags: string[] = [];
  let index = 0;
  while (index < source.length) {
    const start = source.indexOf('<button', index);
    if (start === -1) break;
    const nextChar = source[start + 7];
    if (nextChar && !/[\s/>]/.test(nextChar)) {
      index = start + 7;
      continue;
    }
    let pos = start + 7;
    let braceDepth = 0;
    let quote: string | null = null;
    while (pos < source.length) {
      const ch = source[pos]!;
      if (quote) {
        if (ch === '\\') {
          pos += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
      } else if (ch === '{') {
        braceDepth += 1;
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
      } else if (ch === '>' && braceDepth === 0) {
        tags.push(source.slice(start, pos + 1));
        pos += 1;
        break;
      }
      pos += 1;
    }
    index = pos;
  }
  return tags;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  assert.equal(clean.length, 6, `Expected 6-digit hex color, received ${hex}`);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

/** APCA W3 0.0.98G-4g perceptual lightness contrast (Lc). */
function computeApcaLc(textHex: string, bgHex: string): number {
  const srgbToY = (hex: string): number => {
    const [r, g, b] = parseHexRgb(hex);
    const y =
      0.2126729 * Math.pow(r / 255, 2.4) +
      0.7151522 * Math.pow(g / 255, 2.4) +
      0.072175 * Math.pow(b / 255, 2.4);
    const blkThrs = 0.022;
    const blkClmp = 1.414;
    return y > blkThrs ? y : y + Math.pow(blkThrs - y, blkClmp);
  };

  const yTxt = srgbToY(textHex);
  const yBg = srgbToY(bgHex);
  if (Math.abs(yBg - yTxt) < 0.0005) return 0;

  const scale = 1.14;
  if (yBg > yTxt) {
    const sapc = (Math.pow(yBg, 0.56) - Math.pow(yTxt, 0.57)) * scale;
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
  }
  const sapc = (Math.pow(yBg, 0.65) - Math.pow(yTxt, 0.62)) * scale;
  return sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
}

function loadRemapShikiColor(): (hex: string | undefined, theme: 'light' | 'dark') => string | undefined {
  const src = readRendererFile('conversation-code.tsx');
  const { code } = transformSync(src, {
    loader: 'tsx',
    format: 'cjs',
    jsx: 'automatic',
  });
  const mod = {
    exports: {} as { remapShikiColor?: (hex: string | undefined, theme: 'light' | 'dark') => string | undefined },
  };
  const fakeRequire = (spec: string) => {
    if (spec === 'react') {
      return { memo: (fn: unknown) => fn, useId: () => 'id', useMemo: (fn: () => unknown) => fn(), useRef: () => ({ current: null }), useState: (v: unknown) => [v, () => {}] };
    }
    if (spec === 'react/jsx-runtime') {
      return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') };
    }
    if (spec === './ui/code-review.tsx') return { languageLabel: (s: string) => s };
    if (spec === './ui/use-live-announce.ts') return { useLiveAnnounce: () => true };
    return { default: {} };
  };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, fakeRequire);
  assert.equal(typeof mod.exports.remapShikiColor, 'function');
  return mod.exports.remapShikiColor!;
}

test('remapShikiColor cumple WCAG 2.2 >= 5.25:1 y APCA |Lc| >= 60 en dark (#191613) y light (#f7f5ee)', () => {
  const remapShikiColor = loadRemapShikiColor();

  const darkExpected: Record<string, string> = {
    '#000080': '#85bdf2',
    '#646695': '#b0b2f0',
    '#808080': '#bcb9b0',
    '#f44747': '#fba49e',
    '#d16969': '#f29e9a',
    '#6a9955': '#99ca82',
    '#569cd6': '#88c4f7',
    '#6796e6': '#88c4f7',
    '#c586c0': '#e0aae0',
    '#ce9178': '#ebb29b',
  };

  const lightExpected: Record<string, string> = {
    '#d16969': '#a83f3f',
    '#ee0000': '#bf1818',
    '#267f99': '#1d6f85',
    '#098658': '#08734b',
    '#e50000': '#bd1c1c',
  };

  for (const [original, expected] of Object.entries(darkExpected)) {
    const mapped = remapShikiColor(original, 'dark');
    assert.equal(mapped, expected, `dark remap mismatch for ${original}`);
    assert.equal(remapShikiColor(original.toUpperCase(), 'dark'), expected, `case-insensitive dark remap for ${original}`);
    const wcag = computeWcagContrastRatio(mapped!, '#191613').ratio;
    const lc = Math.abs(computeApcaLc(mapped!, '#191613'));
    assert.ok(wcag >= 5.25, `dark ${original} -> ${mapped} WCAG=${wcag} < 5.25`);
    assert.ok(lc >= 60, `dark ${original} -> ${mapped} |Lc|=${lc.toFixed(1)} < 60`);
  }

  for (const [original, expected] of Object.entries(lightExpected)) {
    const mapped = remapShikiColor(original, 'light');
    assert.equal(mapped, expected, `light remap mismatch for ${original}`);
    assert.equal(remapShikiColor(original.toUpperCase(), 'light'), expected, `case-insensitive light remap for ${original}`);
    const wcag = computeWcagContrastRatio(mapped!, '#f7f5ee').ratio;
    const lc = Math.abs(computeApcaLc(mapped!, '#f7f5ee'));
    assert.ok(wcag >= 5.25, `light ${original} -> ${mapped} WCAG=${wcag} < 5.25`);
    assert.ok(lc >= 60, `light ${original} -> ${mapped} |Lc|=${lc.toFixed(1)} < 60`);
  }

  assert.equal(remapShikiColor(undefined, 'dark'), undefined);
  assert.equal(remapShikiColor('#d4d4d4', 'dark'), '#d4d4d4');
  assert.equal(remapShikiColor('#000000', 'light'), '#000000');
});

test('use-live-announce y conversation-code cumplen invariantes A11y reactivas y de diálogo', () => {
  assert.equal(READING_PREFS_CHANGED_EVENT, 'arconte:reading-prefs-changed');
  assert.equal(readLiveAnnouncePreference(), true);

  const prevDoc = globalThis.document;
  try {
    (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string | undefined> } } }).document = {
      documentElement: { dataset: { announce: 'false' } },
    };
    assert.equal(readLiveAnnouncePreference(), false);
    (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string | undefined> } } }).document.documentElement.dataset.announce = 'true';
    assert.equal(readLiveAnnouncePreference(), true);
  } finally {
    (globalThis as unknown as { document: typeof prevDoc }).document = prevDoc;
  }

  const hookSrc = readRendererFile('ui/use-live-announce.ts');
  assert.match(hookSrc, /MutationObserver/);
  assert.match(hookSrc, /attributeFilter:\s*\['data-announce'\]/);
  assert.match(hookSrc, /arconte:reading-prefs-changed/);
  assert.match(hookSrc, /arconte\.reading\.v1/);
  assert.match(hookSrc, /addEventListener\('storage'/);

  const codeSrc = readRendererFile('conversation-code.tsx');
  assert.match(codeSrc, /export function remapShikiColor/);
  assert.match(codeSrc, /'--code-dark':\s*remapShikiColor\(/);
  assert.match(codeSrc, /'--code-light':\s*remapShikiColor\(/);
  assert.match(codeSrc, /useId\(\)/);
  assert.match(codeSrc, /<dialog[^>]*aria-labelledby=\{`\$\{dialogId\}-title`\}/);
  assert.match(codeSrc, /<h3 id=\{`\$\{dialogId\}-title`\}>/);
  assert.match(codeSrc, /useLiveAnnounce\(\)/);
  assert.match(codeSrc, /role="status"\s+aria-live=\{announce \? 'polite' : 'off'\}/);
});

test('visual-studio-panel cumple invariantes WCAG 2.2 de pines, overlay sin role=application y cero hexes', () => {
  const src = readRendererFile('visual-studio-panel.tsx');
  const canvasSrc = readRendererFile('studios/visual-studio/AnnotationCanvas.tsx');
  const combined = `${src}\n${canvasSrc}`;
  assert.doesNotMatch(combined, /role="application"/);
  assert.doesNotMatch(combined, /<img\b[^>]*\bonClick=/s);
  assert.doesNotMatch(combined, /#[0-9a-f]{3,8}\b/i, 'visual-studio no debe contener colores hex hardcodeados');
  assert.doesNotMatch(combined, /clipPath:/, 'pin stale debe usar SVG inline en lugar de clipPath');

  assert.match(canvasSrc, /width:\s*28[\s\S]*?height:\s*28/);
  assert.match(canvasSrc, /minWidth:\s*24[\s\S]*?minHeight:\s*24/);
  assert.match(canvasSrc, /outline:\s*'1\.5px solid var\(--canvas\)'/);
  assert.match(canvasSrc, /border:\s*'2px solid var\(--onAccent\)'/);
  assert.match(canvasSrc, /<svg[^>]*>\s*<polygon/);
  for (const token of ['var(--warning)', 'var(--success)', 'var(--muted)', 'var(--danger)', 'var(--canvas)', 'var(--onAccent)']) {
    assert.ok(combined.includes(token), `Falta token ${token} en visual-studio`);
  }
  assert.ok(canvasSrc.includes("glyph: '!'"));
  assert.ok(canvasSrc.includes("glyph: '✓'"));
  assert.ok(canvasSrc.includes("glyph: '↺'"));
  assert.match(src, /Marcador movido a \$\{nextX\}%, \$\{nextY\}%/);
  assert.match(src, /useLiveAnnounce\(\)/);
  assert.match(canvasSrc, /role="status"[\s\S]*?aria-live=\{announce \? 'polite' : 'off'\}/);
  assert.match(src, /role="alert"/);
});

test('screen-control-panel usa type="button" en los 8 botones, aria-disabled y useLiveAnnounce', () => {
  const src = readRendererFile('screen-control-panel.tsx');
  const buttonTags = extractButtonOpeningTags(src);
  assert.equal(buttonTags.length, 8, `Se esperaban 8 botones en screen-control-panel.tsx, encontrados ${buttonTags.length}`);
  for (const tag of buttonTags) {
    assert.match(tag, /\btype="button"/, `Falta type="button" en ${tag}`);
    assert.match(tag, /\baria-disabled=/, `Falta aria-disabled en ${tag}`);
    assert.doesNotMatch(tag, /(?<!aria-)disabled=/, `No usar disabled nativo en botón de acción: ${tag}`);
  }
  assert.match(src, /useLiveAnnounce\(\)/);
  assert.match(src, /role="status"\s+aria-live=\{announce \? 'polite' : 'off'\}/);
  assert.match(src, /role="alert"/);
});

test('OrganizationWorkspace cumple botones con type, validación aria-invalid/describedby, Tarea con agente clicable y useLiveAnnounce', () => {
  const src = readRendererFile('OrganizationWorkspace.tsx');
  const buttonTags = extractButtonOpeningTags(src);
  assert.ok(buttonTags.length >= 13, `Se esperaban al menos 13 botones en OrganizationWorkspace.tsx, encontrados ${buttonTags.length}`);
  for (const tag of buttonTags) {
    assert.match(tag, /\btype="(?:button|submit)"/, `Falta atributo type explícito en botón: ${tag}`);
  }

  assert.match(src, /id="org-name"[^>]*aria-invalid=/);
  assert.match(src, /id="org-name"[^>]*aria-describedby=/);
  assert.match(src, /id="org-location"[^>]*aria-invalid=/);
  assert.match(src, /id="org-location"[^>]*aria-describedby=/);
  assert.match(src, /locationInput\.current\?\.focus\(\)/);
  assert.match(src, /task\.source\.provider === 'acp-v1'[\s\S]*?<button[\s\S]*?type="button"[\s\S]*?onOpenProject\(/);
  assert.match(src, /useLiveAnnounce\(\)/);
  assert.match(src, /role="status"\s+aria-live=\{announce \? 'polite' : 'off'\}/);
  assert.match(src, /role="alert"/);
});

test('hojas CSS satélites y ProjectUsage cumplen forced-colors, --backdrop y tabular-nums', () => {
  const conversationCss = readRendererFile('conversation.css');
  assert.match(conversationCss, /\.conversation-code-dialog::backdrop\s*\{\s*background:\s*var\(--backdrop\);/);
  assert.match(conversationCss, /\.code-gutter[\s\S]*?font-variant-numeric:\s*tabular-nums/);
  assert.match(conversationCss, /@media\s*\(forced-colors:\s*active\)/);

  const projectRecordsCss = readRendererFile('project-records.css');
  assert.match(projectRecordsCss, /\.record-dialog::backdrop\s*\{\s*background:\s*var\(--backdrop\);/);
  assert.match(projectRecordsCss, /@media\s*\(forced-colors:\s*active\)/);

  const codeReviewCss = readRendererFile('ui/code-review.css');
  assert.match(codeReviewCss, /@media\s*\(forced-colors:\s*active\)/);
  assert.match(codeReviewCss, /\.diff-added[\s\S]*?border-left:/);
  assert.match(codeReviewCss, /\.diff-removed[\s\S]*?border-left:/);

  const readingPrefsCss = readRendererFile('ui/reading-preferences.css');
  assert.match(readingPrefsCss, /@media\s*\(forced-colors:\s*active\)/);
  assert.match(readingPrefsCss, /:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight/);

  const projectUsageTsx = readRendererFile('ui/project-usage.tsx');
  assert.match(projectUsageTsx, /tabular-nums|fontVariantNumeric:\s*'tabular-nums'/);
  assert.match(projectUsageTsx, /toLocaleString\('es-MX'/);
});
