import { THEME_FONTS, THEME_PALETTES, THEME_RADII } from '../../../../packages/contracts/src/theme-palette.ts';
import { RestoreRecoveryError } from '../../../../packages/core/src/continuity-backup-service.ts';
import { DatabaseCopyPendingError } from '../../../../packages/storage/src/open-database.ts';
import { diagnosticFailure } from '../../../../packages/core/src/diagnostic-metadata.ts';

// What the person who started ARCONTE is told when it could not open. Kept
// apart from index.ts so that it can be tested without Electron.
export function startupErrorMessage(error: unknown): string {
  if (error instanceof RestoreRecoveryError) return error.message;
  if (error instanceof DatabaseCopyPendingError) {
    // Why the copy could not be deleted is not known here: say what it may be.
    // As plain text this is shown only if the window of copyPendingPage cannot
    // be opened: the system's message box shortens a long folder with "...".
    return [
      'ARCONTE no se abrió.',
      '',
      'Antes de abrir la base de tareas hizo una copia temporal para comprobarla y no pudo eliminarla. Puede estar abierta en otro programa o faltar permiso para eliminarla. La base original no se modificó.',
      '',
      'La copia temporal sigue en esta carpeta:',
      error.copyPath,
      '',
      'Contiene una copia de esa base y ARCONTE no la borrará después. Si otro programa la tiene abierta, ciérralo. Después borra esa carpeta a mano y vuelve a abrir ARCONTE. Si no puedes borrarla, revisa los permisos de esa carpeta.',
    ].join('\n');
  }
  return 'No se pudo abrir el espacio de trabajo local.';
}

// Tells the person why ARCONTE did not open, and returns when they have been
// told. A copy left behind is shown in the window where its folder can be read
// whole and copied; if that window cannot be shown, or for any other failure,
// the system's message box is used. The caller then ends with 1.
export async function reportStartupError(
  error: unknown,
  show: { window: (copyPath: string) => Promise<void>; box: (message: string) => void; log: (message: string) => void },
): Promise<void> {
  const phase = error instanceof DatabaseCopyPendingError ? 'database-copy-pending'
    : error instanceof RestoreRecoveryError ? 'restore-recovery' : 'startup';
  show.log(phase + ' ' + diagnosticFailure(error));
  if (error instanceof DatabaseCopyPendingError) {
    try {
      await show.window(error.copyPath);
      return;
    } catch (failure) {
      show.log('startup-window ' + diagnosticFailure(failure));
    }
  }
  show.box(startupErrorMessage(error));
}

// The same notice as a page for a window of ARCONTE's own, where the folder
// can be read whole, selected and copied. It is text and two links: no
// script, nothing loaded from anywhere. The links only change the address
// within the page (#copiar, #cerrar); the main process sees that and does the
// rest (startup-error-window.ts).
export const copyPendingTitle = 'ARCONTE: no se abrió';
export const copyPendingActions = { copy: '#copiar', close: '#cerrar' } as const;
// Where the window finds the page: a scheme that exists only in that window's
// own session, answered from memory by the main process. (In a page given as
// a data: address the links are not followed at all.)
export const copyPendingScheme = 'arconte-error';
export const copyPendingAddress = {
  first: 'arconte-error://aviso/',
  copied: 'arconte-error://aviso/?copiada',
  notCopied: 'arconte-error://aviso/?sin-copiar',
} as const;
export type CopyPendingState = keyof typeof copyPendingAddress;
// What the page says next to "Copiar ruta" after it was used.
const copyPendingNote: Record<CopyPendingState, string> = {
  first: '',
  copied: '<span id="nota" role="status">Ruta copiada al portapapeles.</span>',
  notCopied: '<span id="nota" role="status">No se pudo copiar. Selecciona la ruta y cópiala con Ctrl+C.</span>',
};

const escapeHtml = (text: string): string => text
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

export function copyPendingPage(copyPath: string, state: CopyPendingState): string {
  const dark = THEME_PALETTES.dark;
  const light = THEME_PALETTES.light;
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(copyPendingTitle)}</title>
<style>
  /* v8 semantic colors. Follow Windows without reading the profile that failed to open. */
  :root { color-scheme: dark; --canvas: ${dark.canvas}; --surface: ${dark.surface}; --raised: ${dark.raised}; --text: ${dark.text}; --muted: ${dark.muted}; --line: ${dark.line}; --control: ${dark.control}; --accent: ${dark.accent}; }
  @media (prefers-color-scheme: light) {
    :root { color-scheme: light; --canvas: ${light.canvas}; --surface: ${light.surface}; --raised: ${light.raised}; --text: ${light.text}; --muted: ${light.muted}; --line: ${light.line}; --control: ${light.control}; --accent: ${light.accent}; }
  }
  @media (forced-colors: active) {
    :root { --canvas: Canvas; --surface: Canvas; --raised: Canvas; --text: CanvasText; --muted: CanvasText; --line: CanvasText; --control: ButtonText; --accent: Highlight; }
  }
  html, body { height: 100%; }
  /* The text scrolls if the window is made small; the two actions stay in sight below it. */
  body { margin: 0; display: flex; flex-direction: column; background: var(--canvas); color: var(--text); font: 14px/1.5 ${THEME_FONTS.ui}; }
  main { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 20px 26px 4px; }
  footer { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 26px 16px; border-top: 1px solid var(--line); }
  h1 { margin: 0 0 12px; font-size: 18px; font-weight: 600; }
  p { margin: 0 0 12px; }
  /* The folder, exactly: every space kept, broken wherever the line ends, never shortened; one click selects all of it. */
  #ruta { padding: 10px 12px; background: var(--surface); border: 1px solid var(--line); border-radius: ${THEME_RADII.control};
    font: 13px/1.5 ${THEME_FONTS.mono}; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-all;
    user-select: all; cursor: text; }
  a { flex: none; padding: 5px 16px; border: 1px solid var(--control); border-radius: ${THEME_RADII.control}; background: var(--raised); color: var(--text); text-decoration: none; }
  a:hover { border-color: var(--accent); }
  a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  #nota { flex: 1 1 auto; color: var(--muted); }
  #cerrar { margin-left: auto; }
  @media (max-width: 520px) { #nota { order: 3; flex-basis: 100%; } }
</style>
</head>
<body>
<main>
<h1>ARCONTE no se abrió</h1>
<p>Antes de abrir la base de tareas hizo una copia temporal para comprobarla y no pudo eliminarla. Puede estar abierta en otro programa o faltar permiso para eliminarla. La base original no se modificó.</p>
<p>La copia temporal sigue en esta carpeta:</p>
<p id="ruta">${escapeHtml(copyPath)}</p>
<p>Contiene una copia de esa base y ARCONTE no la borrará después. Si otro programa la tiene abierta, ciérralo. Después borra esa carpeta a mano y vuelve a abrir ARCONTE. Si no puedes borrarla, revisa los permisos de esa carpeta.</p>
</main>
<footer>
<a id="copiar" href="${copyPendingActions.copy}">Copiar ruta</a>${copyPendingNote[state]}
<a id="cerrar" href="${copyPendingActions.close}">Cerrar</a>
</footer>
</body>
</html>
`;
}

// The page for an address the window asks for, or nothing when it is not one of its own.
export function copyPendingAnswer(address: string, copyPath: string): string | null {
  for (const state of Object.keys(copyPendingAddress) as CopyPendingState[]) {
    if (address === copyPendingAddress[state]) return copyPendingPage(copyPath, state);
  }
  return null;
}
