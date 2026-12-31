import { pickMore } from './helpers/chat-shell.ts';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { codexDouble } from '../fixtures/codex-double.ts';
import { openForgeTab } from './helpers/routes.ts';

test('El aviso de Estudio Visual lleva a «Emparejar Codex» y, tras conectarlo, la imagen se crea con esa sesión', async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-imagen-emparejada-'));
  const at = (...parts: string[]) => join(root, ...parts);
  const double = codexDouble(at('registro.jsonl'), at('cuenta.txt'));
  const rows = async () => (await readFile(at('registro.jsonl'), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as { started?: string; sent?: string });
  let app: ElectronApplication | undefined;
  try {
    for (const name of ['proyecto', 'codex', 'state', 'bin', 'AppData/Roaming', 'AppData/Local']) await mkdir(at(name), { recursive: true });
    await copyFile(process.execPath, at('bin', 'codex.exe'));
    await writeFile(at('codex', 'AGENTS.md'), '# Estilo\n- Responde en verso\n');
    await writeFile(at('cuenta.txt'), 'emparejada@arconte.invalid');
    await writeFile(at('registro.jsonl'), '');
    await writeFile(at('proyecto', 'app-server'), double);
    const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|path|pathext|temp|tmp|comspec|os|processor_architecture|number_of_processors)$/i.test(key)));
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    app = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: {
      ...system, HOME: root, USERPROFILE: root, APPDATA: at('AppData', 'Roaming'), LOCALAPPDATA: at('AppData', 'Local'), CODEX_HOME: at('codex'), CODEX_BIN: at('bin', 'codex.exe'),
      ARCONTE_DATA_DIR: at('state'), ARCONTE_LANGUAGE: 'es', ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none',
      ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
    } as Record<string, string> });
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
    const page = await app.firstWindow();
    await page.getByTestId('nav-forge').waitFor();
    await page.evaluate(folder => window.arconte.acp.createProject('Puente', folder), at('proyecto'));

    await openForgeTab(page, 'tab-visual-studio');
    const panel = page.getByTestId('visual-studio-panel');
    await panel.getByTestId('vs-codex-prompt-input').fill('Un puente de noche.');
    await panel.getByTestId('vs-codex-generate-btn').click();
    await expect(panel).toContainText('Abre «Emparejar Codex» en el menú «Más» del chat');
    expect((await rows()).filter(row => row.sent)).toEqual([]);

    await page.getByTestId('nav-direct-chat').click();
    await pickMore(page, 'pair-codex');
    const dialog = page.getByTestId('codex-pairing');
    await dialog.getByRole('button', { name: 'Guardar selección', exact: true }).click();
    const connect = dialog.getByRole('button', { name: 'Conectar Codex', exact: true });
    await expect(connect).toBeEnabled();
    await expect(dialog).toContainText('en el chat, los equipos, EGM, LIENZO 1.1 y las imágenes');
    await page.screenshot({ path: info.outputPath('emparejar.png'), animations: 'disabled' });
    // El inicio de sesión del cliente termina bien y deja la cuenta en la carpeta de ARCONTE.
    const session = (await readdir(at('state'))).find(name => name.startsWith('codex-session-'))!;
    await writeFile(at('state', session, 'login'), '');
    await writeFile(at('state', session, 'app-server'), double);
    await connect.click();
    await expect(dialog).toContainText('Codex está conectado');
    await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();

    await openForgeTab(page, 'tab-visual-studio');
    await panel.getByTestId('vs-codex-prompt-input').fill('Un puente de noche.');
    await panel.getByTestId('vs-codex-generate-btn').click();
    await expect(panel.getByTestId('vs-codex-last-result')).toContainText('PNG (8×8)');
    expect((await rows()).filter(row => row.sent).map(row => row.sent)).toEqual([at('state', session)]);
    await page.screenshot({ path: info.outputPath('imagen.png'), animations: 'disabled' });
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
