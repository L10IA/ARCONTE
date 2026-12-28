import { useEffect, useRef, useState } from 'react';
import type { ContextMemoryProvider } from '../../../../../packages/contracts/src/context-memory.ts';
import { migrateWorkspace, migrationFolderKey, type WorkspaceMigration } from './workspace-migration.ts';
import { FolderReview } from './project-pickers.tsx';
import { suggestFolders } from './project-origins.ts';

const providers: ReadonlyArray<{ id: ContextMemoryProvider; name: string }> = [
  { id: 'codex', name: 'Codex' }, { id: 'claude-code', name: 'Claude Code' },
  { id: 'antigravity', name: 'Antigravity' }, { id: 'opencode', name: 'OpenCode' }, { id: 'gemini', name: 'Gemini CLI' },
];

export function WorkspaceMigrationDialog({ onOpenHistory }: { onOpenHistory: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef(false);
  const [folders, setFolders] = useState<string[]>([]);
  const [provider, setProvider] = useState<ContextMemoryProvider>('codex');
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<WorkspaceMigration | null>(null);
  const [error, setError] = useState('');
  const [step, setStep] = useState<'auto' | 'manual' | 'review' | null>(null);
  const [suggestions, setSuggestions] = useState<ReturnType<typeof suggestFolders>>([]);
  useEffect(() => {
    if (!step || !dialog.current) return;
    if (!dialog.current.open) dialog.current.showModal();
    dialog.current.scrollTop = 0;
    dialog.current.querySelector<HTMLElement>('#migration-title')?.focus();
  }, [step]);

  async function run(action: () => Promise<WorkspaceMigration | void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const outcome = await action();
      if (outcome) setReport(outcome);
    } catch {
      setError('No pudimos completar la importación. Puedes intentarlo de nuevo o elegir la ubicación manualmente.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const chooseFolder = () => run(async () => {
    const folder = await window.arconte.acp.chooseFolder();
    if (folder) setFolders(current => current.some(root => migrationFolderKey(root) === migrationFolderKey(folder))
      ? current : [...current, folder]);
  });

  const importHistory = () => run(async () => {
    const memory = window.arconte.contextMemory;
    const history = step === 'auto' ? await memory.importIncremental({ discoverProjects: true })
      : await memory.importFromPicker?.(provider);
    if (!history) return;
    const candidates = suggestFolders(history, folders);
    setSuggestions(candidates);
    if (candidates.length) setStep('review');
    else dialog.current?.close();
    return { added: 0, reused: 0, failedFolders: [], history };
  });

  const confirmSelection = (roots: string[]) => run(async () => {
    if (!roots.length || !report?.history) return;
    const result = await migrateWorkspace(roots, window.arconte.acp, window.arconte.contextMemory, report.history);
    dialog.current?.close();
    return result;
  });

  const registerFolders = () => run(async () => {
    if (!folders.length) return;
    const result = await migrateWorkspace(folders, window.arconte.acp, {
      importIncremental: () => window.arconte.contextMemory.importIncremental({ reclassifyOnly: true }),
    });
    dialog.current?.close();
    return { ...result, associationPending: !result.history, history: null, registeredOnly: true };
  });

  return <div className="onboarding-migration-entry">
    <p className="onboarding-footnote">Puedes traer historiales de Codex, Claude Code, Antigravity, OpenCode y Gemini CLI. Los originales se quedan en su sitio. Si los moviste, elige su ubicación manualmente.</p>
    <div className="onboarding-quick-actions">
      <button type="button" className="button primary" disabled={busy} onClick={() => setStep('auto')}>
        Migrar conversaciones y proyectos
      </button>
      <button type="button" className="button" disabled={busy} onClick={() => setStep('manual')}>Elegir ubicación manual</button>
    </div>
    <div role="status">
      {busy && <p>Preparando la importación…</p>}
      {report && <>
        <p>Proyectos añadidos: {report.added}. Proyectos que ya tenías: {report.reused}.</p>
        {report.history && <p>Conversaciones nuevas: {report.history.conversationsCreated}. Mensajes nuevos: {report.history.messagesImported}.</p>}
        {report.history?.filesScanned === 0 && <p>No encontramos historiales en las ubicaciones que revisamos. Si los guardas en otra carpeta, puedes elegirla manualmente.</p>}
        {report.history?.budgetExhausted && <p>Alcanzamos el límite del índice local. Puedes revisar lo que ya se importó en Organización.</p>}
        {report.associationPending && <p>El historial está disponible. Quedó pendiente actualizar algunos vínculos con sus proyectos.</p>}
        {!report.history && !report.registeredOnly && report.added + report.reused > 0 && <p>Los proyectos están disponibles. Puedes reintentar la lectura de los historiales.</p>}
        {!!report.history?.omittedProjectFolders && <p>{report.history.omittedProjectFolders === 1
          ? 'Omitimos una carpeta'
          : `Omitimos ${report.history.omittedProjectFolders} carpetas`} (temporales, de Windows, copias de trabajo o proyectos que quitaste). Si la necesitas, añádela con «Elegir ubicación manual».</p>}
        {report.failedFolders.length > 0 && <p>Algunas carpetas ya no están disponibles o no se pueden abrir como proyecto. Puedes elegir su ubicación actual manualmente.</p>}
        {report.history && report.history.skipped.some(item => item.reason.startsWith('unreadable') || item.reason === 'session-too-large') &&
          <p>Algunos historiales no se pudieron leer. Puedes elegir una copia compatible de esos archivos desde la ubicación manual.</p>}
      </>}
    </div>
    {error && <p role="alert">{error}</p>}
    {(report?.history || report?.registeredOnly) && <button type="button" className="button" onClick={onOpenHistory}>Ir a Organización</button>}
    <dialog ref={dialog} className="onboarding-migration" aria-labelledby="migration-title"
      onClose={() => { setStep(null); setFolders([]); setSuggestions([]); setError(''); }}
      onCancel={event => { if (running.current) event.preventDefault(); }}>
      {step === 'auto' && <>
        <header>
          <h3 id="migration-title" tabIndex={-1}>Importar historiales locales</h3>
          <p>ARCONTE buscará conversaciones en las ubicaciones habituales de Codex, Claude Code, Antigravity, OpenCode y Gemini CLI.</p>
          <p>Guardará un índice en este equipo y revisará los vínculos con proyectos existentes. Después podrás elegir qué carpetas añadir. Los archivos originales se conservan.</p>
        </header>
        <footer className="onboarding-quick-actions">
          <button className="button" type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancelar</button>
          <button className="button primary" type="button" disabled={busy} onClick={() => void importHistory()}>Importar historiales</button>
        </footer>
      </>}
      {step === 'review' && report?.history && <FolderReview folders={suggestions} busy={busy}
        onConfirm={roots => void confirmSelection(roots)} onSkip={() => dialog.current?.close()} />}
      {step === 'manual' && <>
      <header>
        <h3 id="migration-title" tabIndex={-1}>Elegir la ubicación de tus archivos</h3>
        <p>Elige un cliente y los archivos que quieres importar. Las sugerencias pueden incluir carpetas de historiales anteriores. Solo se registran las que elijas.</p>
        <p>«Registrar carpetas» añade las carpetas elegidas sin importar archivos. Al guardar, ARCONTE revisa los vínculos del índice local y conserva tus asignaciones manuales.</p>
      </header>
      <div className="onboarding-migration-folders">
        <label htmlFor="migration-provider">Cliente de origen</label>
        <select id="migration-provider" value={provider} disabled={busy} onChange={event => {
          const selected = providers.find(item => item.id === event.currentTarget.value);
          if (selected) setProvider(selected.id);
        }}>
          {providers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        {folders.length > 0 && <ul aria-label="Carpetas de proyecto seleccionadas">
          {folders.map(folder => <li key={folder}>
            <span>{folder}</span>
            <button type="button" className="button text-button" disabled={busy} aria-label={`Quitar ${folder}`}
              onClick={() => setFolders(current => current.filter(root => root !== folder))}>Quitar</button>
          </li>)}
        </ul>}
        <button className="button" disabled={busy} type="button" onClick={() => void chooseFolder()}>Añadir carpeta de proyecto</button>
      </div>
      <footer className="onboarding-quick-actions">
        <button className="button" disabled={busy} type="button" onClick={() => dialog.current?.close()}>Cancelar</button>
        <button className="button" disabled={busy || !folders.length} type="button" onClick={() => void registerFolders()}>Registrar carpetas</button>
        <button className="button primary" disabled={busy || !window.arconte.contextMemory.importFromPicker} type="button" onClick={() => void importHistory()}>Elegir archivos de historial</button>
      </footer>
      </>}
      {busy && <p role="status">Preparando la selección…</p>}
      {error && <p role="alert">{error}</p>}
    </dialog>
  </div>;
}
