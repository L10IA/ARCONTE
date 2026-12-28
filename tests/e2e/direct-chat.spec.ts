import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import type { CliAgentRequest, CliAgentRun } from '../../packages/contracts/src/cli-agent-project.ts';
import type { CodexProjectRequest, CodexProjectRun } from '../../packages/contracts/src/codex-project.ts';
import { openLienzo } from './helpers/lienzo.ts';

type Request = CliAgentRequest | CodexProjectRequest;
type Run = CliAgentRun | CodexProjectRun;
type FixtureState = { calls: Request[]; runs: Run[] };
type FixtureGlobal = typeof globalThis & { directChatFixture: FixtureState };

async function checkChatReading(chat: Locator, studio = false) {
  await expect(chat.getByTestId('chat-transcript')).toHaveAttribute('aria-live', 'off');
  await expect(chat.getByTestId('chat-phase')).toContainText('Respuesta de Codex disponible');
  if (studio) {
    const table = chat.getByRole('table', { name: /Comparación de cambios/ });
    await expect(table.getByRole('columnheader')).toHaveText(['Campo', 'Actual', 'Propuesta']);
    await expect(table.getByRole('rowheader').first()).toHaveAttribute('scope', 'row');
    await expect(table.getByRole('row').nth(1).getByRole('cell')).toHaveCount(2);
  }
  const result = await chat.evaluate((root, inStudio) => {
    const prefs = document.documentElement.dataset;
    const previous = prefs.reading;
    const selectors = ['.chat-question', '.chat-reply .acp-markdown', '.chat-foot', ...(inStudio ? ['.chat-diff'] : [])];
    const sizes = () => selectors.map(selector => Number.parseFloat(getComputedStyle(root.querySelector(selector)!).fontSize));
    prefs.reading = 'normal';
    const before = sizes();
    prefs.reading = 'large';
    const after = sizes();
    const fits = [...root.querySelectorAll('.chat-transcript, .chat-diff, .chat-composer')].every(el => el.scrollWidth <= el.clientWidth + 1);
    if (previous === undefined) delete prefs.reading;
    else prefs.reading = previous;
    return { before, after, fits };
  }, studio);
  expect(result.fits).toBe(true);
  result.after.forEach((size, i) => expect(size).toBeGreaterThan(result.before[i]!));
}

// Solo en el proceso Main efímero de Playwright. Proyectos, preload, controles y navegación son reales.
function installChatFixture({ ipcMain }: Pick<typeof import('electron'), 'ipcMain'>) {
  const state: FixtureState = { calls: [], runs: [] };
  (globalThis as FixtureGlobal).directChatFixture = state;
  const model = 'gpt-5.3-codex';
  for (const channel of ['arconte:codex', 'arconte:cli-agent']) {
    const codex = channel === 'arconte:codex';
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (_event, method: string, first, second) => {
      if (method === 'listModels' && codex) {
        return { models: [{ id: model, model, displayName: 'GPT-5.3 Codex', isDefault: true }],
          effectiveDefaultModel: model, cliVersion: 'fixture' };
      }
      if (method === 'chooseFile') return 'informe.md';
      if (method === 'snapshot') {
        const runs = state.runs.filter(run => run.projectId === first &&
          ('provider' in run ? !codex && run.provider === second : codex));
        const busy = state.runs.some(run => ('provider' in run) !== codex && run.status === 'running');
        const latest = runs.find((run): run is CliAgentRun => 'provider' in run && !!run.sessionId);
        return { runs, busy, available: true, hasMore: false, dispatches: [],
          ...(!codex && { provider: second, activeSessionId: latest?.sessionId ?? null }) };
      }
      if (method === 'cancel') {
        const run = state.runs.find(row => row.id === second && row.projectId === first &&
          ('provider' in row) !== codex && row.status === 'running');
        if (!run) throw new Error('Se intentó cancelar otro turno.');
        run.status = 'cancelled';
        run.message = 'Consulta cancelada.';
        return;
      }
      if (method !== 'run') throw new Error('Método inesperado en la prueba de conversación.');
      const request = first as Request;
      if (('provider' in request) === codex) throw new Error('Canal de conversación equivocado.');
      state.calls.push(request);
      if (request.prompt.startsWith('Perder acuse') && state.calls.some(previous =>
        previous !== request && previous.dispatchId === request.dispatchId)) return;
      const id = `00000000-0000-4000-8000-${String(state.calls.length).padStart(12, '0')}`;
      const denied = request.prompt.startsWith('Denegar');
      const waiting = request.prompt.startsWith('Esperar');
      const status = denied ? 'cancelled' : waiting ? 'running' : 'completed';
      const common = {
        id, startedAt: new Date().toISOString(), status,
        ...(request.dispatchId && { harnessRunId: 'desktop:' + request.dispatchId }),
        dispatchAccountKey: denied ? null : (codex ? 'a' : 'b').repeat(64),
        message: denied ? 'Se denegó el permiso de envío.' : null,
        output: '',
      } as const;
      if ('provider' in request) {
        const output = request.sessionId
          ? 'La prueba debe confirmar que **el borrador se conserva** al rechazar la acción.'
          : 'El punto más delicado es el **permiso de escritura**. Prueba primero el recorrido de rechazo.';
        state.runs.unshift({ ...request, ...common, profileId: 'desktop:claude',
          sessionId: denied ? null : request.sessionId || id, output: status === 'completed' ? output : '' });
      } else {
        const output = request.prompt === 'Consulta de opciones'
          ? 'Se mencionan FORJA y LIENZO.\n\n```arconte-form\n{"version":1,"id":"prioridad","title":"¿Qué entregamos primero?","description":"La vista que elijas abrirá la revisión. Puedes comentar los cambios antes del envío.","fields":[{"id":"vista","type":"single","label":"Primera entrega","required":true,"options":[{"id":"mobile","label":"Vista móvil","description":"Revisar los controles táctiles."},{"id":"desktop","label":"Vista de escritorio","description":"Revisar la navegación completa."}]}]}\n```'
          : request.prompt === 'Pregunta sin formulario'
          ? '¿Quieres revisar la navegación?'
          : request.prompt.startsWith('Ensánchalo')
          ? 'Propongo ampliar el rectángulo y oscurecer el relleno.\n\n```json\n{"changes":{"ancho":320,"relleno":"#204B8C"}}\n```'
          : request.prompt.startsWith('Aclara el objetivo')
          ? 'Así queda claro qué recibe la herramienta y qué produce.\n\n```json\n{"changes":{"Objetivo":"Convertir tablas CSV en JSON sin enviar datos fuera del equipo."}}\n```'
          : request.resumeThreadId
          ? 'Quedan **tres entregas pendientes**. Empezaría por las dos que vencen hoy.'
          : request.ephemeral ? 'Puedes adjuntar un informe para revisar sus entregas.'
            : 'El informe registra **12 entregas**. Nueve se completaron y tres siguen pendientes.';
        state.runs.unshift({ ...request, ...common, profileId: 'desktop:codex',
          threadId: denied ? null : request.resumeThreadId || id, turnId: id,
          requestedModel: request.model ?? null, model: request.model || model, serverVersion: 'fixture',
          output: status === 'completed' ? output : '' });
      }
      if (request.prompt.startsWith('Perder acuse')) throw new Error('Acuse de prueba perdido');
    });
  }
}

async function withChat(names: string[], check: (page: Page, ids: string[], state: () => Promise<FixtureState>, desktop: ElectronApplication) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-direct-chat-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let desktop: ElectronApplication | undefined;
  try {
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'),
        ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    await page.getByTestId('nav-direct-chat').waitFor();
    await desktop.evaluate(installChatFixture);
    const ids: string[] = [];
    for (const name of names) {
      const path = join(root, name);
      await mkdir(path);
      await writeFile(join(path, 'informe.md'), '# Entregas\n9 completadas, 3 pendientes. Dos vencen hoy.');
      ids.push(await page.evaluate(async project =>
        (await window.arconte.acp.createProject(project.name, project.path)).id, { name, path }));
    }
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByLabel('Aspecto', { exact: true }).selectOption('dark');
    await page.getByTestId('nav-direct-chat').click();
    await expect(page.getByTestId('chat-project')).toHaveValue('');
    if(ids.length===1) await page.getByTestId('chat-project').selectOption(ids[0]!);
    await check(page, ids, () => desktop!.evaluate(() => (globalThis as FixtureGlobal).directChatFixture), desktop);
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

test.describe.configure({ timeout: 90_000 });

test('Chat directo · al volver a Proyectos mantiene el foco en el botón de origen sin enviar', async () => {
  await withChat(['Entregas'], async (page, _ids, state) => {
    const projects = page.getByRole('button', { name: 'Proyectos', exact: true });
    await projects.click();
    await page.locator('#project-agent').selectOption('codex');
    const openChat = page.getByRole('button', { name: 'Abrir en Chat directo', exact: true });
    await openChat.click();
    await page.getByTestId('return-to-origin').click();
    await expect(openChat).toBeVisible();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(openChat).toBeFocused();
    await projects.click();
    await expect(page.locator('#acp-workspace-title')).toBeFocused();
    expect((await state()).calls).toHaveLength(0);
  });
});

test('Chat directo · Codex abre consultas independientes y solo reanuda el hilo guardado con permiso', async ({}, info) => {
  await withChat(['Entregas'], async (page, ids, state) => {
    const prompt = page.getByTestId('chat-prompt');
    const send = page.getByTestId('chat-send');
    const save = page.getByTestId('chat-save-thread');
    const transcript = page.getByTestId('chat-transcript');
    await expect(page.getByTestId('chat-project')).toHaveValue(ids[0]!);
    await expect(page.getByTestId('chat-provider')).toHaveValue('codex');
    await expect(save).not.toBeChecked();
    await page.getByTestId('chat-model').selectOption('gpt-5.3-codex');
    await prompt.fill('¿Cómo puedo revisar las entregas?');
    await prompt.press('Enter');
    await expect(transcript).toContainText('Puedes adjuntar un informe');
    await checkChatReading(page.locator('.direct-workspace'));
    const initial = await state();
    expect(initial.calls).toHaveLength(1);
    expect(initial.calls[0]).toMatchObject({ projectId: ids[0], ephemeral: true, model: 'gpt-5.3-codex' });
    expect((initial.calls[0] as CodexProjectRequest).resumeThreadId).toBeFalsy();

    await page.getByTestId('chat-attach').click();
    await prompt.fill('Pendiente del chat anterior');
    await page.getByTestId('chat-new').click();
    await expect(prompt).toHaveValue('');
    await expect(page.locator('.chat-file')).toHaveCount(0);
    await save.check();
    await page.getByTestId('chat-attach').click();
    await prompt.fill('Resume las entregas de este informe.');
    await send.click();
    await expect(transcript).toContainText('12 entregas');
    await expect(prompt).toHaveValue('');
    const first = await state();
    const threadId = (first.runs[0] as CodexProjectRun).threadId;
    expect(threadId).toBeTruthy();
    expect(first.calls[1]).toMatchObject({ projectId: ids[0], ephemeral: false, file: 'informe.md' });
    expect((first.calls[1] as CodexProjectRequest).resumeThreadId).toBeFalsy();
    await prompt.fill('¿Cuántas siguen pendientes y por dónde empiezo?');
    await send.click();
    await expect(transcript).toContainText('tres entregas pendientes');
    await expect(transcript).toContainText('12 entregas');
    await expect(transcript).not.toContainText('Puedes adjuntar un informe');
    const saved = await state();
    expect(saved.calls).toHaveLength(3);
    expect(saved.calls[2]).toMatchObject({ projectId: ids[0], ephemeral: false, resumeThreadId: threadId });
    expect(saved.calls.every(call => !!call.dispatchId)).toBe(true);
    expect(new Set(saved.calls.map(call => call.dispatchId)).size).toBe(3);
    expect(saved.calls.every(call => (call as CodexProjectRequest).sandboxMode === 'read-only')).toBe(true);
    await page.screenshot({ scale: 'css', path: info.outputPath('chat-codex.png') });
    await page.getByTestId('new-free-chat').click();
    await page.getByTestId('chat-project').selectOption(ids[0]!);
    await expect(page.getByTestId('inbox-prompt')).toHaveValue('');
    await expect(transcript).toBeHidden();
    await page.getByTestId('chat-library').click();
    const library=page.getByRole('dialog');
    await library.getByRole('searchbox').fill('Resume las entregas de este informe');
    const match=library.getByRole('button',{name:/Resume las entregas de este informe/});
    await expect(match).toHaveCount(1);
    await match.click();
    await expect(transcript).toContainText('12 entregas');
    await expect(transcript).toContainText('tres entregas pendientes');
    expect((await state()).calls).toHaveLength(3);
  });
});

test('Chat directo · Claude reanuda la sesión visible y separa los proyectos y clientes', async ({}, info) => {
  await withChat(['Norte', 'Sur'], async (page, ids, state) => {
    const provider = page.getByTestId('chat-provider');
    const project = page.getByTestId('chat-project');
    const prompt = page.getByTestId('chat-prompt');
    const transcript = page.getByTestId('chat-transcript');
    const send = page.getByTestId('chat-send');
    await project.selectOption(ids[0]!);
    await provider.selectOption('claude');
    await prompt.fill('¿Qué debería probar antes de publicar?');
    await send.click();
    await expect(transcript).toContainText('permiso de escritura');
    const initial = await state();
    expect(initial.calls[0]).toMatchObject({ projectId: ids[0], provider: 'claude', continueSession: false, textOnly: true });
    expect((initial.calls[0] as CliAgentRequest).sessionId).toBeFalsy();
    const sessionId = (initial.runs[0] as CliAgentRun).sessionId;
    expect(sessionId).toBeTruthy();
    await prompt.fill('¿Qué debe pasar si deniego el permiso?');
    await send.click();
    await expect(transcript).toContainText('el borrador se conserva');
    await expect(transcript).toContainText('permiso de escritura');
    expect((await state()).calls[1]).toMatchObject({ provider: 'claude', continueSession: true, sessionId });
    await page.screenshot({ scale: 'css', path: info.outputPath('chat-claude.png') });

    await prompt.fill('Borrador de Norte');
    await provider.selectOption('codex');
    await expect(prompt).toHaveValue('Borrador de Norte');
    await expect(transcript).not.toContainText('permiso de escritura');
    await project.selectOption(ids[1]!);
    await provider.selectOption('claude');
    await expect(prompt).toHaveValue('');
    await expect(transcript).not.toContainText('permiso de escritura');
    await prompt.fill('Revisa los permisos de Sur.');
    await send.click();
    await expect(transcript).toContainText('permiso de escritura');
    const results = await state();
    expect(results.calls).toHaveLength(3);
    expect(results.calls[2]).toMatchObject({ provider: 'claude', projectId: ids[1], continueSession: false });
    expect((results.calls[2] as CliAgentRequest).sessionId).toBeFalsy();
    expect(results.calls.every(call => !!call.dispatchId && (call as CliAgentRequest).readOnly === true)).toBe(true);
    await project.selectOption(ids[0]!);
    await provider.selectOption('claude');
    await expect(prompt).toHaveValue('Borrador de Norte');
    await expect(transcript).toContainText('el borrador se conserva');
    await expect(transcript).not.toContainText('Revisa los permisos de Sur.');
  });
});

test('Chat directo · tras perder el acuse y pasar por Gemini el reintento conserva el identificador', async () => {
  await withChat(['Pruebas'], async (page, _ids, state) => {
    const provider = page.getByTestId('chat-provider');
    const prompt = page.getByTestId('chat-prompt');
    const send = page.getByTestId('chat-send');
    for (const client of ['codex', 'claude']) {
      await provider.selectOption(client);
      const text = 'Perder acuse ' + client;
      await prompt.fill(text);
      await send.click();
      await expect(page.getByText(/Acuse de prueba perdido/)).toBeVisible();
      await provider.selectOption('gemini');
      await expect(page.getByTestId('chat-agy-connect')).toBeVisible();
      await provider.selectOption(client);
      await expect(prompt).toHaveValue(text);
      await send.click();
      await expect(prompt).toHaveValue('');
      const results = await state();
      const attempts = results.calls.filter(row => row.prompt === text);
      expect(attempts).toHaveLength(2);
      expect(attempts[0]!.dispatchId).toBeTruthy();
      expect(attempts[1]!.dispatchId).toBe(attempts[0]!.dispatchId);
      expect(results.runs.filter(row => row.prompt === text)).toHaveLength(1);
    }
  });
});

test('Chat directo · conserva el texto si se deniega el envío y cancela solo el turno en curso', async () => {
  await withChat(['Pruebas'], async (page, _ids, state) => {
    const prompt = page.getByTestId('chat-prompt');
    const send = page.getByTestId('chat-send');
    const cancel = page.getByTestId('chat-cancel');
    const denied = 'Denegar esta solicitud de prueba';
    await prompt.fill(denied);
    await send.click();
    await expect.poll(async () => (await state()).runs[0]?.status).toBe('cancelled');
    await expect(send).toBeEnabled();
    await expect(prompt).toHaveValue(denied);
    await expect(page.getByTestId('chat-phase')).toContainText('Cancelada');
    await expect(cancel).toBeHidden();
    await prompt.fill('Esperar la decisión');
    await send.click();
    await expect(cancel).toBeVisible();
    await cancel.click();
    await expect(cancel).toBeHidden();
    const results = await state();
    expect(results.calls).toHaveLength(2);
    expect(results.runs.map(run => run.status)).toEqual(['cancelled', 'cancelled']);
    expect(results.runs[0]?.message).toBe('Consulta cancelada.');
    expect(results.runs[1]?.message).toBe('Se denegó el permiso de envío.');
  });
});

test('Chat directo · la navegación pendiente respeta el foco del resumen y permite abrirlo con Enter', async () => {
  await withChat(['Norte'], async (page, _ids, state) => {
    const prompt = page.getByTestId('chat-prompt');
    await prompt.fill('Consulta para activar el resumen');
    await prompt.press('Enter');
    await expect(page.getByTestId('chat-phase')).toContainText('Respuesta de Codex disponible');
    const open = page.getByRole('button', { name: 'Resumen para otro chat' });
    await expect(open).toBeVisible();
    // Se vuelve a elegir Chat y se llega al botón antes de que termine la navegación.
    await open.evaluate(async button => {
      const entry = document.querySelector<HTMLButtonElement>('[data-testid="nav-direct-chat"]')!;
      entry.focus();
      entry.click();
      button.focus();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await expect(open).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Resumen para otro chat' });
    await expect(dialog.getByRole('textbox', { name: 'Texto para copiar' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    await page.getByTestId('nav-direct-chat').click();
    await expect(page.locator('#direct-heading')).toBeFocused();
    expect((await state()).calls).toHaveLength(1);
  });
});

test('Chat directo · copia solo el texto revisado, conserva el borrador y devuelve el foco', async () => {
  await withChat(['Norte'], async (page, _ids, state) => {
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text: string) => { document.body.dataset.manualCopy = text; },
      } });
    });
    const prompt = page.getByTestId('chat-prompt');
    await prompt.fill('Pregunta que no debe aparecer en el resumen.');
    await prompt.press('Enter');
    await expect(page.getByTestId('chat-phase')).toContainText('Respuesta de Codex disponible');
    await prompt.fill('Mi borrador');
    const open = page.getByRole('button', { name: 'Resumen para otro chat' });
    await open.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Resumen para otro chat' });
    const text = dialog.getByRole('textbox', { name: 'Texto para copiar' });
    await expect(text).toBeFocused();
    await expect(text).toHaveValue('');
    await text.fill('Revisar la fecha de entrega.');
    expect(await page.evaluate(() => document.body.dataset.manualCopy)).toBeUndefined();
    await dialog.getByRole('button', { name: 'Copiar resumen' }).click();
    await expect(dialog.getByRole('status')).toContainText('Resumen copiado');
    expect(await page.evaluate(() => document.body.dataset.manualCopy)).toBe('Revisar la fecha de entrega.');
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    await open.click();
    await expect(text).toHaveValue('');
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await expect(prompt).toHaveValue('Mi borrador');
    expect((await state()).calls).toHaveLength(1);
  });
});

test('LIENZO · una propuesta edita la selección tras revisión y caduca con la versión', async ({}, info) => {
  await withChat(['Diseño'], async (page, ids, state, desktop) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByLabel('Aspecto', { exact: true }).selectOption('dark');
    await openLienzo(page, '1.0');
    await page.getByRole('button', { name: 'Crear documento', exact: true }).click();
    const tools = page.getByRole('group', { name: 'Insertar en Maqueta' });
    await tools.getByRole('button', { name: 'Rectángulo', exact: true }).click();
    await expect(page.locator('[data-node-kind="rect"]')).toHaveAttribute('aria-pressed', 'true');
    const read = () => page.evaluate(async id => {
      const [doc] = await window.arconte.lienzo.listDocuments(id);
      return window.arconte.lienzo.getDocument({ projectId:id, documentId:doc!.id });
    }, ids[0]!);
    const original = await read();
    const chat = page.locator('.lienzo-shell .studio-chat');
    await chat.getByRole('button', { name: 'Chat de LIENZO' }).click();
    const prompt = chat.getByTestId('chat-prompt');
    const send = chat.getByTestId('chat-send');
    await prompt.fill('Ensánchalo y usa un azul oscuro.');
    await expect(send).toBeDisabled();
    const approve = chat.getByRole('checkbox', { name: /Compartir esta selección/ });
    await approve.check();
    await prompt.fill('Ensánchalo a 320 y usa un azul oscuro.');
    await expect(approve).not.toBeChecked();
    await approve.check();
    await send.click();
    const apply = chat.getByRole('button', { name: 'Aplicar cambios' });
    await expect(apply).toBeVisible();
    await expect(chat.locator('.chat-turn[data-product="LIENZO"] .chat-byline').getByRole('img', { name: 'LIENZO' })).toBeVisible();
    await chat.locator('.chat-turn').screenshot({ path: info.outputPath('turno-lienzo.png') });
    await checkChatReading(chat, true);
    expect((await read()).revision).toBe(original.revision);
    const request = (await state()).calls[0]!;
    expect(request.file).toBe('');
    expect(request.prompt).not.toContain('imageRelativePath');
    await page.screenshot({ path: info.outputPath('chat-lienzo.png'), scale: 'css' });
    await prompt.fill('Borrador de la capa');
    await approve.check();
    await chat.getByRole('button', { name: 'Resumen para otro chat' }).click();
    await expect(chat.getByRole('dialog').getByRole('textbox')).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(approve).not.toBeChecked();
    await expect(send).toBeDisabled();
    await approve.check();
    await page.getByTestId('lienzo-prototype').click();
    await desktop.evaluate(() => {
      const fixture = (globalThis as FixtureGlobal).directChatFixture;
      const row = fixture.runs[0]!;
      // The first page now only contains unrelated requests.
      fixture.runs = Array.from({length:12}, (_, i) => ({...row, id:'other-'+i, prompt:'Consulta '+i, harnessRunId:'other-'+i}));
    });
    await page.getByRole('button', { name:'Maqueta', exact:true }).click();
    await chat.getByRole('button', { name:'Chat de LIENZO' }).click();
    await expect(prompt).toHaveValue('Borrador de la capa');
    await expect(approve).not.toBeChecked();
    await approve.check();
    await expect(send).toBeEnabled();
    await approve.uncheck();
    await expect(approve).not.toBeChecked();
    await expect(apply).toBeVisible();
    await apply.click();
    await expect.poll(async () => (await read()).nodes[0]).toMatchObject({width:320, style:{fill:'#204B8C'}});
    const edited = await read();
    expect(edited.revision).toBe(original.revision + 1);
    await page.getByRole('button', { name: 'Deshacer', exact: true }).click();
    await expect.poll(async () => (await read()).nodes[0]!.width).toBe(original.nodes[0]!.width);
    await prompt.fill('Ensánchalo de nuevo.');
    await approve.check();
    await send.click();
    await expect(apply).toBeVisible();
    await tools.getByRole('button', { name: 'Elipse', exact: true }).click();
    await expect(chat.getByText(/La selección o el trabajo cambió/)).toBeVisible();
    await expect(apply).toHaveCount(0);
    expect((await read()).nodes[0]!.width).toBe(original.nodes[0]!.width);
  });
});

test('FORJA · el agente propone editar la ficha sin ejecutar ni activar la herramienta', async ({}, info) => {
  await withChat(['Procesamiento'], async (page, ids, state) => {
    await page.setViewportSize({ width: 1400, height: 940 });
    await page.getByLabel('Aspecto', { exact: true }).selectOption('dark');
    await page.getByTestId('nav-forge').click();
    await page.locator('#forge-isolated-project').selectOption(ids[0]!);
    const panel = page.getByTestId('forge-acquisition-section');
    await panel.getByLabel('Nombre de la herramienta').fill('Conversor local');
    const goal = panel.getByLabel('Objetivo', { exact: false }).first();
    await goal.fill('Procesar tablas');
    const chat = panel.locator('.studio-chat');
    await chat.getByRole('button', { name: 'Chat de FORJA' }).click();
    await chat.getByTestId('chat-prompt').fill('Aclara el objetivo de esta herramienta.');
    await chat.getByRole('checkbox', { name: /Compartir esta selección/ }).check();
    await chat.getByTestId('chat-send').click();
    const apply = chat.getByRole('button', { name: 'Aplicar cambios' });
    await expect(apply).toBeVisible();
    await expect(goal).toHaveValue('Procesar tablas');
    await expect(chat.locator('.chat-turn[data-product="FORJA"] .chat-byline').getByRole('img', { name: 'FORJA' })).toBeVisible();
    await chat.locator('.chat-turn').screenshot({ path: info.outputPath('turno-forja.png') });
    await checkChatReading(chat, true);
    await page.screenshot({ path: info.outputPath('chat-forja.png'), scale: 'css' });
    await apply.click();
    await expect(goal).toHaveValue('Convertir tablas CSV en JSON sin enviar datos fuera del equipo.');
    const calls = (await state()).calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ projectId: ids[0], file: '', ephemeral: true, sandboxMode: 'read-only' });
    expect(calls[0]!.prompt).toContain('Procesar tablas');
    expect(calls[0]!.prompt).not.toContain('informe.md');
    await page.getByTestId('nav-direct-chat').click();
    await expect(page.getByTestId('chat-new')).toBeVisible();
    if (!await page.locator('.direct-workspace .chat-history').isVisible()) {
      await page.getByRole('button', { name:'Hilos del agente', exact:true }).click();
    }
    const row = page.locator('.chat-history button').filter({ hasText:'Aclara el objetivo' });
    await expect(row.getByRole('img', { name: 'FORJA' })).toBeVisible();
    await row.click();
    await expect(page.locator('.direct-workspace .chat-turn[data-product="FORJA"]')).toHaveCount(1);
  });
});

test('Chat directo · tarjeta de pregunta, respuesta revisable y borrador intacto', async ({}, info) => {
  await withChat(['Respuestas'], async (page, _ids, state) => {
    const prompt = page.getByTestId('chat-prompt');
    await prompt.fill('Consulta de opciones');
    await page.getByTestId('chat-send').click();
    const card = page.locator('.chat-transcript .conversation-form');
    await expect(card.getByRole('heading')).toHaveText('¿Qué entregamos primero?');
    await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(page.locator('.chat-turn .product-label')).toHaveCount(0);
    await prompt.fill('Ya tengo un borrador.');
    await card.getByLabel('Vista móvil').check();
    await card.getByRole('button', { name: 'Responder después' }).click();
    const resume = card.getByRole('button', { name: 'Retomar respuesta' });
    await expect(resume).toBeFocused();
    await page.getByTestId('chat-new').click();
    if (!await page.locator('.direct-workspace .chat-history').isVisible()) {
      await page.getByRole('button', { name: 'Hilos del agente', exact: true }).click();
    }
    await page.locator('.chat-history button').filter({ hasText: 'Consulta de opciones' }).click();
    await expect(resume).toBeVisible();
    await expect(prompt).toHaveValue('Ya tengo un borrador.');
    await resume.press('Enter');
    await expect(card.getByRole('radio').first()).toBeFocused();
    await expect(card.getByLabel('Vista móvil')).toBeChecked();
    for (const [theme, width] of [['dark', 1350], ['light', 640]] as const) {
      await page.getByLabel('Aspecto', { exact: true }).selectOption(theme);
      await page.setViewportSize({ width, height: 960 });
      await expect(card).toBeVisible();
      expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBeTruthy();
      await card.screenshot({ path: info.outputPath('pregunta-' + theme + '.png') });
    }
    const use = card.getByRole('button', { name: 'Pasar al mensaje' });
    await use.click();
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue(/^Ya tengo un borrador\.[\s\S]*Vista móvil/);
    const prepared = await prompt.inputValue();
    await use.click();
    await expect(prompt).toHaveValue(prepared);
    await card.getByLabel('Vista de escritorio').check();
    await use.click();
    await expect(prompt).toHaveValue('Ya tengo un borrador.\n\nRespuesta a «¿Qué entregamos primero?»\n• Primera entrega — Vista de escritorio');
    expect((await state()).calls).toHaveLength(1);
    await prompt.fill('Pregunta sin formulario');
    await page.getByTestId('chat-send').click();
    await page.getByRole('button', { name: 'Responder', exact: true }).click();
    await expect(prompt).toBeFocused();
    expect((await state()).calls).toHaveLength(2);
  });
});
