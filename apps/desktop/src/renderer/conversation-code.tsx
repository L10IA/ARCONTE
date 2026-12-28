import { memo, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createHighlighterCoreSync } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import typescript from 'shiki/langs/typescript.mjs';
import javascript from 'shiki/langs/javascript.mjs';
import python from 'shiki/langs/python.mjs';
import sql from 'shiki/langs/sql.mjs';
import csharp from 'shiki/langs/csharp.mjs';
import powershell from 'shiki/langs/powershell.mjs';
import json from 'shiki/langs/json.mjs';
import html from 'shiki/langs/html.mjs';
import css from 'shiki/langs/css.mjs';
import bash from 'shiki/langs/bash.mjs';
import rust from 'shiki/langs/rust.mjs';
import markdown from 'shiki/langs/markdown.mjs';
import dark from 'shiki/themes/dark-plus.mjs';
import light from 'shiki/themes/light-plus.mjs';
import { languageLabel } from './ui/code-review.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';

const SHIKI_DARK_REMAP: Record<string, string> = {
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

const SHIKI_LIGHT_REMAP: Record<string, string> = {
  '#d16969': '#a83f3f',
  '#ee0000': '#bf1818',
  '#267f99': '#1d6f85',
  '#098658': '#08734b',
  '#e50000': '#bd1c1c',
};

export function remapShikiColor(hex: string | undefined, theme: 'light' | 'dark'): string | undefined {
  if (!hex) return hex;
  const normalized = hex.trim().toLowerCase();
  const table = theme === 'dark' ? SHIKI_DARK_REMAP : SHIKI_LIGHT_REMAP;
  return table[normalized] ?? hex;
}

let highlighter: ReturnType<typeof createHighlighterCoreSync> | undefined;
const aliases: Record<string, string> = { ts: 'typescript', js: 'javascript', py: 'python', cs: 'csharp', 'c#': 'csharp', ps1: 'powershell', ps: 'powershell', sh: 'shellscript', bash: 'shellscript', shell: 'shellscript', rs: 'rust', md: 'markdown' };
function tokenize(code: string, language: string) {
  highlighter ??= createHighlighterCoreSync({ themes: [dark, light], langs: [typescript, javascript, python, sql, csharp, powershell, json, html, css, bash, rust, markdown], engine: createJavaScriptRegexEngine({ forgiving: true }) });
  const lang = aliases[language.toLowerCase()] ?? language.toLowerCase();
  if (!highlighter.getLoadedLanguages().includes(lang)) return null;
  return highlighter.codeToTokensWithThemes(code, { lang, themes: { light: 'light-plus', dark: 'dark-plus' } });
}
type Tokens = ReturnType<typeof tokenize>;
const cache = new Map<string, Tokens>();
function tokensFor(code: string, language: string): Tokens {
  if (code.length > 16000 || code.split('\n').length > 300) return null;
  const key = `${language}\0${code}`;
  if (cache.has(key)) return cache.get(key)!;
  let result: Tokens = null;
  try { result = tokenize(code, language); } catch { /* Preserve the source when a grammar cannot tokenize it. */ }
  if (cache.size >= 24) cache.delete(cache.keys().next().value!);
  cache.set(key, result);
  return result;
}
export const ConversationCode = memo(function ConversationCode({ code, language = '', streaming = false }: { code: string; language?: string; streaming?: boolean }) {
  const tokens = useMemo(() => streaming ? null : tokensFor(code, language), [code, language, streaming]);
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState('');
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogId = useId();
  const announce = useLiveAnnounce();
  const displayLabel = language ? languageLabel(language) : 'Texto';
  const ariaRegionLabel = language ? `Bloque de código, ${displayLabel}` : 'Bloque de código';
  async function copy() {
    try { await navigator.clipboard.writeText(code); setCopied('Copiado.'); }
    catch { setCopied('No se pudo copiar. Selecciona el código para copiarlo.'); }
  }
  function openExpanded() {
    setExpanded(true);
    dialog.current?.showModal();
  }
  const content = <pre tabIndex={0} className={`conversation-source${wrap ? ' wrap' : ''}`} aria-label={`Código ${displayLabel}`}><code>
    {tokens ? tokens.map((line, i) => <span className="code-line" data-line={i + 1} key={i}><span>{line.map((token, j) => {
      const d = token.variants.dark; const l = token.variants.light;
      return <span className="code-token" key={j} style={{ '--code-dark': remapShikiColor(d?.color, 'dark'), '--code-light': remapShikiColor(l?.color, 'light'),
        fontStyle: (d?.fontStyle ?? 0) & 1 ? 'italic' : undefined, fontWeight: (d?.fontStyle ?? 0) & 2 ? 700 : undefined } as CSSProperties}>{token.content}</span>;
    })}{i < tokens.length - 1 ? '\n' : ''}</span></span>) : code}
  </code></pre>;
  const toolbar = <div className="conversation-code-toolbar"><span>{displayLabel}{streaming ? ' · Recibiendo…' : ''}</span><div>
    <button type="button" className="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>Ajustar líneas</button>
    <button type="button" className="button" onClick={() => void copy()}>Copiar código</button>
  </div></div>;
  return <section className="conversation-code" aria-label={ariaRegionLabel}>
    {toolbar}{content}<div className="conversation-code-footer"><span role="status" aria-live={announce ? 'polite' : 'off'}>{copied || (tokens ? 'Resaltado por lenguaje' : streaming ? 'El resaltado se aplica al terminar la respuesta.' : 'Texto original · sin resaltado para este bloque')}</span>
      <button type="button" className="button" onClick={openExpanded}>Ampliar código</button></div>
    <dialog ref={dialog} className="conversation-code-dialog" aria-labelledby={`${dialogId}-title`} onClose={() => setExpanded(false)}>
      {expanded && <><div className="acp-section-heading"><h3 id={`${dialogId}-title`}>Código · {displayLabel}</h3><button type="button" className="button" onClick={() => dialog.current?.close()}>Cerrar código</button></div>{toolbar}{content}<p role="status" aria-live={announce ? 'polite' : 'off'}>{copied}</p></>}
    </dialog>
  </section>;
});
