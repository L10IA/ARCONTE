import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';

test('Cerrar ARCONTE mientras termina de abrirse no se presenta como un error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'arconte-cierre-'));
  try {
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    const app = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env, ARCONTE_DATA_DIR: dir } });
    await app.firstWindow();
    // El aviso nativo dejaría la prueba esperando a una persona.
    await app.evaluate(({ dialog }) => { dialog.showErrorBox = () => {}; });
    const exited = once(app.process(), 'exit');
    await app.close();
    expect((await exited)[0]).toBe(0);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
});
