import { createHash } from 'node:crypto';
import { findOutboundPrivateData } from './outbound-privacy.ts';

const kinds = { heading: 'Encabezado', paragraph: 'Párrafo', rule: 'Regla', code: 'Código' };

interface Part {
  raw: string;
  kind: keyof typeof kinds;
  level: number;
  blocked: boolean;
}

const malformed = () => new Error('No se pudieron separar las instrucciones de Codex con seguridad.');
const privateText = (text: string) => findOutboundPrivateData([{ source: 'instrucciones', text }]).length > 0;

// Ignore control markers, including multiline ones. Never make a hidden tail visible.
function withoutComments(text: string): string {
  const chunks: string[] = [];
  let start = 0;
  for (;;) {
    const open = text.indexOf('<!--', start);
    if (open < 0) break;
    const close = text.indexOf('-->', open + 4);
    if (close < 0 || text.slice(open + 4, close).includes('<!--')) throw malformed();
    chunks.push(text.slice(start, open));
    start = close + 3;
  }
  const result = chunks.join('') + text.slice(start);
  if (result.includes('<!--')) throw malformed();
  return result;
}

function fragments(source: string) {
  const parts: Part[] = [];
  let lines: string[] = [];
  let kind: Part['kind'] = 'paragraph';
  let fence = '';
  let inKey = false;
  function flush(level = 0) {
    if (!lines.length) return;
    const raw = lines.join('');
    lines = [];
    const hidden = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|\r(?!\n)/u.test(raw);
    if (!raw.trim() && !hidden) return;
    if (parts.length >= 100) throw new Error('Las instrucciones de Codex superan los 100 fragmentos.');
    // A PEM key may extend across paragraphs. Never expose even its continuation.
    const blocked = hidden || inKey || privateText(raw);
    for (const marker of raw.matchAll(/-----(BEGIN|END) (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/gi)) {
      inKey = marker[1]!.toUpperCase() === 'BEGIN';
    }
    parts.push({ raw, kind: level ? 'heading' : kind, level, blocked });
    kind = 'paragraph';
  }
  for (const [row] of source.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!row) break;
    const line = row.replace(/\r?\n$/, '');
    if (fence) {
      lines.push(row);
      const close = /^[ \t]*(\x60+|~+)[ \t]*$/.exec(line)?.[1];
      if (close?.startsWith(fence)) { fence = ''; flush(); }
      continue;
    }
    const heading = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(line);
    const bullet = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(line);
    const open = /^[ \t]*(\x60{3,}|~{3,})/.exec(line.slice(bullet?.[0].length ?? 0))?.[1];
    if (open) {
      flush();
      kind = 'code';
      fence = open;
      lines.push(row);
    } else if (heading) {
      flush();
      lines.push(row);
      flush(heading[1]!.length);
    } else if (lines.length && kind === 'paragraph' && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) {
      lines.push(row);
      flush(line.includes('=') ? 1 : 2);
    } else if (/^[ \t]*$/.test(line)) {
      if (kind === 'code') lines.push(row);
      else flush();
    } else {
      if (bullet || kind === 'code' && !/^(?: {4}|\t)/.test(line)) flush();
      if (bullet) kind = 'rule';
      else if (!lines.length && /^(?: {4}|\t)/.test(line)) kind = 'code';
      lines.push(row);
    }
  }
  // Markdown permits an unterminated fenced block extending to the end of the file.
  flush();
  return parts;
}

/** Deterministic preview only. Selection never grants permission to dispatch. */
export function splitCodexInstructions(text: string): { id: string; title: string; text: string; blocked: boolean }[] {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 64 * 1024) throw malformed();
  const parts = fragments(withoutComments(text.replace(/^\uFEFF/, '')));
  // Detect credentials split by whitespace between two otherwise innocuous blocks.
  const unsafe = parts.map(part => part.blocked);
  for (let i = 1; i < parts.length; i++) {
    const prev = parts[i - 1]!, next = parts[i]!;
    if (!prev.blocked && !next.blocked && privateText(prev.raw + '\n' + next.raw)) {
      unsafe[i - 1] = unsafe[i] = true;
    }
  }
  const parents: { level: number; title: string; blocked: boolean }[] = [];
  return parts.map(({ raw, level, kind }, index) => {
    const body = raw.trim();
    const id = createHash('sha256').update(String(index) + '\0' + body).digest('hex');
    if (level) while (parents.length && parents.at(-1)!.level >= level) parents.pop();
    const parent = parents.at(-1);
    const blocked = unsafe[index]! || !!parent?.blocked;
    const name = blocked ? '' : level ? body.replace(/^#{1,6}[ \t]*/, '').replace(/\r?\n[ \t]*[=-]+$/, '').trim() : parent?.title;
    if (level) parents.push({ level, title: name || '', blocked });
    const title = blocked ? 'Fragmento protegido' : [kinds[kind] + ' ' + (index + 1), name].filter(Boolean).join(' · ');
    return { id, title, text: blocked ? '' : body, blocked };
  });
}
