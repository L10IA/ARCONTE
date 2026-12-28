import { ModelSymbol } from '../ui/model-identity.tsx';
import { useEffect, useId, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode } from 'react';
import type { LiveAgentView, LiveFileChange, LiveUsage } from '../../../../../packages/contracts/src/live-chat.ts';
import { stripIpcErrorPrefix } from '../acp-feedback.ts';
import { LocalDialog } from '../chat-requests.tsx';
import { ActionIcon } from '../ui/icons.tsx';
import { clock, initials, patchLines, spentIn, tokens, totals } from './live-model.ts';
import type { Act, Question } from './use-live.ts';

type Who = Pick<LiveAgentView, 'provider' | 'name'> & { model?: string | undefined };

/** El nombre distingue a los agentes repetidos y queda como texto accesible. */
export function Mark({ agent }: { agent: Who }) {
  return <i className="lc-mark" data-agent={agent.provider} aria-hidden="true">
    <ModelSymbol model={{ id: agent.model || agent.provider, name: agent.provider }} />
    <span>{initials(agent)}</span>
  </i>;
}

/** Un botón que no se puede pulsar dos veces mientras se cumple lo que pide. */
export function Do({ act, run, className = 'button', disabled, children, ...rest }: { act: Act; run: () => Promise<unknown> } & Omit<ComponentPropsWithoutRef<'button'>, 'onClick'>) {
  const [busy, setBusy] = useState(false);
  return <button {...rest} type="button" className={className} disabled={disabled || busy} onClick={async () => {
    setBusy(true);
    await act(run);
    setBusy(false);
  }}>{children}</button>;
}

/** Un panel junto a su botón. Se cierra al pulsar fuera o con Escape. */
export function Menu({ label, name, className = 'button', children, ...rest }: {
  label: ReactNode; name: string; children: (close: () => void) => ReactNode;
} & Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'name'>) {
  const id = useId(), anchor = '--lc' + id.replace(/\W/g, '');
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button {...rest} type="button" className={className} popoverTarget={id} aria-haspopup="dialog" style={{ anchorName: anchor } as CSSProperties}>{label}</button>
    <div ref={panel} id={id} popover="auto" role="dialog" aria-label={name} className="lc-menu" style={{ positionAnchor: anchor } as CSSProperties}
      onToggle={event => { if (event.target === panel.current) setOpen(event.newState === 'open'); }}>
      {open && children(() => panel.current?.hidePopover())}
    </div>
  </>;
}

export function Confirm({ question: { title, text, action, run }, act, close }: { question: Question; act: Act; close: () => void }) {
  return <LocalDialog title={title} close={close}>
    <p>{text}</p>
    <div className="lc-row lc-end">
      <button type="button" className="button" data-initial-focus onClick={close}>Cancelar</button>
      <Do act={act} className="button lc-danger" run={() => run().finally(close)}>{action}</Do>
    </div>
  </LocalDialog>;
}

export function Counts({ files }: { files: readonly LiveFileChange[] }) {
  const { added, removed } = totals(files);
  return <span className="lc-counts"><span className="lc-plus">+{added}</span> <span className="lc-minus">−{removed}</span></span>;
}

/** Tiempo desde que se escribió el mensaje. Sin `to`, sigue contando. */
export function Elapsed({ from, to }: { from: string; to?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (to) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [to]);
  return <span className="lc-time">{clock((to ? Date.parse(to) : now) - Date.parse(from))}</span>;
}

/** Lo que gastó un agente en una respuesta, con su detalle al pasar por encima. */
export function Spent({ usage }: { usage: LiveUsage }) {
  const { input, cached, output } = usage;
  return <span className="lc-spent" title={`Entrada: ${tokens(input)}, de ellos ${tokens(cached)} en caché. Salida: ${tokens(output)}.`}>{`${tokens(spentIn(usage))} tokens`}</span>;
}

const statuses = { added: 'nuevo', modified: '', deleted: 'borrado' };

/** Un archivo y, al abrirlo, sus líneas. */
export function FileChange({ file, load }: { file: LiveFileChange; load: (path: string) => Promise<string> }) {
  const [patch, setPatch] = useState<{ text: string } | { problem: string }>();
  return <details className="lc-file" data-status={file.status} onToggle={event => {
    if (!event.currentTarget.open || patch && 'text' in patch) return;
    load(file.path).then(text => setPatch({ text }), cause => setPatch({ problem: stripIpcErrorPrefix(cause, 'No se pudo leer este cambio.') }));
  }}>
    <summary><span className="lc-path" title={file.path}><bdi>{file.path}</bdi></span>
      {file.status !== 'modified' && <small>{statuses[file.status]}</small>}
      {file.binary ? <small>binario</small> : <Counts files={[file]} />}</summary>
    {patch && ('problem' in patch ? <p role="alert">{patch.problem}</p> : <Patch text={patch.text} />)}
  </details>;
}

const signs = { same: ' ', added: '+', removed: '−', gap: '⋯' };
function Patch({ text }: { text: string }) {
  const lines = patchLines(text), shown = lines.slice(0, 400), hidden = lines.length - shown.length;
  if (!lines.length) return <p>Este cambio no se puede mostrar como texto.</p>;
  return <pre className="lc-patch" tabIndex={0} role="region" aria-label="Líneas que cambian">
    {shown.map((line, i) => <span key={i} data-kind={line.kind}>{signs[line.kind]} {line.text}{'\n'}</span>)}
    {hidden > 0 && <span data-kind="gap">{hidden === 1 ? '⋯ una línea más' : `⋯ ${hidden} líneas más`}</span>}
  </pre>;
}

export function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return <button type="button" className="lc-quiet" title="Copiar la respuesta" aria-label={copied ? 'Copiado' : 'Copiar la respuesta'}
    onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => {})}><ActionIcon name={copied ? 'check' : 'copy'} size={14} /></button>;
}
