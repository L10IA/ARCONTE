import { useState, type ReactNode } from 'react';
import './code-review.css';

const languageNames = new Map(Object.entries({
  ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TSX', js: 'JavaScript', javascript: 'JavaScript', jsx: 'JSX',
  py: 'Python', python: 'Python', sql: 'SQL', html: 'HTML', css: 'CSS', json: 'JSON', md: 'Markdown',
  markdown: 'Markdown', yaml: 'YAML', yml: 'YAML', bash: 'Bash', sh: 'Shell', powershell: 'PowerShell',
  ps1: 'PowerShell', cpp: 'C++', cs: 'C#', rust: 'Rust', txt: 'Texto', text: 'Texto', plaintext: 'Texto',
}));
export function languageLabel(language?: string): string {
  return language ? languageNames.get(language.toLowerCase()) ?? language : 'Texto';
}
const tsKeywords = 'as async await break case catch class const continue default else enum export extends false for from function if implements import in interface let new null of private public readonly return static string boolean number throw true try type typeof undefined var void while';
const syntax = {
  typescript: { comment: '//', keywords: new Set(tsKeywords.split(' ')) },
  python: { comment: '#', keywords: new Set('and as assert async await break class continue def del elif else except False finally for from if import in is lambda None not or pass raise return True try while with yield'.split(' ')) },
  sql: { comment: '--', keywords: new Set('ALL ALTER AND AS ASC BEGIN BY CASE CREATE DELETE DESC DISTINCT DROP ELSE END FALSE FROM GROUP HAVING IN INNER INSERT INTO IS JOIN LEFT LIKE LIMIT NOT NULL ON OR ORDER OUTER RIGHT SELECT SET TABLE THEN TRUE UNION UPDATE VALUES WHEN WHERE WITH'.split(' ')) },
};

function highlight(code: string, language: string): ReactNode {
  const family = ['TypeScript', 'TSX', 'JavaScript', 'JSX'].includes(language) ? 'typescript'
    : language === 'Python' ? 'python' : language === 'SQL' ? 'sql' : undefined;
  if (!family || code.length > 24000) return code;
  const { comment, keywords } = syntax[family];
  const pattern = new RegExp(comment + '[^\\n]*|"(?:\\\\.|[^"\\\\\\n])*"?|\'(?:\\\\.|[^\'\\\\\\n])*\'?|\\b[A-Za-z_]\\w*\\b|\\b\\d+(?:\\.\\d+)?\\b', 'g');
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of code.matchAll(pattern)) {
    const token = match[0];
    const kind = token.startsWith(comment) ? 'comment' : /^["']/.test(token) ? 'string'
      : /^\d/.test(token) ? 'value' : keywords.has(family === 'sql' ? token.toUpperCase() : token) ? 'keyword' : undefined;
    if (!kind) continue;
    if (match.index > end) parts.push(code.slice(end, match.index));
    parts.push(<span key={match.index} className={`code-syntax-${kind}`}>{token}</span>);
    end = match.index + token.length;
  }
  parts.push(code.slice(end));
  return parts;
}

function CopyText({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copiado.');
    } catch {
      setStatus('Selecciona el texto y usa Ctrl+C para copiarlo.');
    }
  }
  return <div className="code-copy">
    <button className="button" type="button" onClick={() => void copy()}>{label}</button>
    <span role="status">{status}</span>
  </div>;
}

export function CodeBlock({ code, language }: { code: string; language?: string }) {
  const label = language ? languageNames.get(language.toLowerCase()) ?? language : 'Texto';
  const lineCount = code.length <= 100000 ? code.split('\n').length : 0;
  return <div className="code-view">
    <div className="code-toolbar"><strong>{label}</strong><CopyText text={code} label="Copiar código" /></div>
    <div className="code-scroll" role="region" tabIndex={0} aria-label={`Bloque de código, ${label}`}>
      {lineCount > 0 && lineCount <= 2000 && <pre aria-hidden="true" className="code-gutter">{Array.from({ length: lineCount }, (_, i) => i + 1).join('\n')}</pre>}
      <pre className="code-source"><code>{highlight(code, label)}</code></pre>
    </div>
  </div>;
}

export function OriginalMessage({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <details className="message-source" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Texto original</summary>
    {open && <><CopyText text={text} label="Copiar texto original" />
      <pre tabIndex={0} role="region" aria-label="Texto original de la respuesta">{text}</pre></>}
  </details>;
}

export type LineChange = { kind: 'same' | 'removed' | 'added'; text: string };

export function compareLines(before: string, after: string): LineChange[] | undefined {
  if (before.length + after.length > 64000) return undefined;
  const a = before ? before.split(/\r\n|\r|\n/) : [];
  const b = after ? after.split(/\r\n|\r|\n/) : [];
  const stride = b.length + 1;
  if ((a.length + 1) * stride > 40000 || a.length + b.length > 1200) return undefined;
  const matches = new Uint16Array((a.length + 1) * stride);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const pos = i * stride + j;
      matches[pos] = a[i] === b[j] ? 1 + matches[pos + stride + 1]! : Math.max(matches[pos + stride]!, matches[pos + 1]!);
    }
  }
  const changes: LineChange[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const pos = i * stride + j;
    if (i < a.length && j < b.length && a[i] === b[j]) {
      changes.push({ kind: 'same', text: a[i++]! }); j++;
    } else if (i < a.length && (j === b.length || matches[pos + stride]! >= matches[pos + 1]!)) {
      changes.push({ kind: 'removed', text: a[i++]! });
    } else {
      changes.push({ kind: 'added', text: b[j++]! });
    }
  }
  return changes;
}

const changeLabels = { same: ' ', added: '+', removed: '−' };
export function ProposedDiff({ before, after }: { before: string; after: string }) {
  const [open, setOpen] = useState(false);
  const changes = open ? compareLines(before, after) : undefined;
  return <details className="proposed-diff" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Comparar cambios</summary>
    {open && (!changes ? <p>Usa las vistas Antes y Después para revisar el contenido completo.</p>
      : !changes.some(line => line.kind !== 'same') ? <p>{before === after ? 'Sin cambios.' : 'Solo cambian los saltos de línea.'}</p>
        : <><p>− Línea retirada · + Línea añadida</p><pre tabIndex={0} role="region" aria-label="Diferencias de la propuesta">{changes.map((line, i) =>
          <span key={i} className={`diff-${line.kind}`}>{changeLabels[line.kind]} {line.text}{'\n'}</span>)}</pre></>)}
  </details>;
}
