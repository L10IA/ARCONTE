import { _electron, expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

test('Barra · abre los productos de Desktop desde el canal de navegación', async () => {
  const data = await mkdtemp(join(tmpdir(), 'arconte-bar-destinations-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const app = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: data, ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' },
  });
  try {
    const page = await app.firstWindow();
    await page.getByTestId('nav-direct-chat').waitFor();
    const send = (kind: string) => app.evaluate(({ BrowserWindow }, input) => {
      BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && win.isVisible())!.webContents.send(input.channel, input.kind);
    }, { kind, channel:desktopChannels.systemBar });
    for (const [kind, id] of [['chat','nav-direct-chat'],['lienzo','nav-lienzo'],['forge','nav-forge'],['chat','nav-direct-chat']] as const) {
      await send(kind);
      await expect(page.getByTestId(id)).toHaveAttribute('aria-current', 'page');
    }
  } finally {
    await app.close();
    await rm(data, { recursive:true, force:true, maxRetries:5, retryDelay:150 });
  }
});
