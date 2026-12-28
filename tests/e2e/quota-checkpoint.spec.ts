import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

interface DialogProbe {
  choice: number;
  offers: { buttons?: string[]; defaultId?: number; cancelId?: number; message: string }[];
}
type ElectronGlobal = typeof globalThis & { quotaDialogProbe: DialogProbe };

async function interceptQuotaDialog(desktop: ElectronApplication) {
  await desktop.evaluate(({ dialog }) => {
    const probe: DialogProbe = { choice: 0, offers: [] };
    (globalThis as ElectronGlobal).quotaDialogProbe = probe;
    const native = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = async (owner: Electron.BaseWindow | Electron.MessageBoxOptions, modal?: Electron.MessageBoxOptions) => {
      const options = modal ?? owner as Electron.MessageBoxOptions;
      if (options.title !== 'Cuota de modelos por agotarse') {
        return modal ? native(owner as Electron.BaseWindow, modal) : native(options);
      }
      probe.offers.push({ buttons: options.buttons, defaultId: options.defaultId, cancelId: options.cancelId, message: options.message });
      return { response: probe.choice, checkboxChecked: false };
    };
  });
}

test('El 2 % global permite cancelar o guardar el trabajo y mantiene la pausa tras reabrir Desktop', async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-cuota-e2e-'));
  const state = join(root, 'state');
  const bar = join(state, 'bar');
  const file = join(bar, 'global-quota-pools-v1.json');
  const periodEnd = Math.floor(Date.now() / 1000) + 86_400;
  async function publish(codex: number, claude: number) {
    const observedAt = Math.floor(Date.now() / 1000);
    const pool = (providerHash: string, remainingPercent: number) => ({
      account: providerHash.repeat(64), remainingPercent, observedAt, expiresAt: observedAt + 300, resetsAt: periodEnd,
    });
    await writeFile(file + '.tmp', JSON.stringify({ version: 1, pools: { codex: pool('a', codex), 'claude-code': pool('b', claude) } }));
    await rename(file + '.tmp', file);
  }
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const launch = () => _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: state, ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
  });
  const configure = (page: Page) => page.evaluate(() =>
    window.arconte.quotaCheckpoint.setCoverage({ complete: true, providers: ['codex', 'claude-code'] }));
  const snapshot = (page: Page) => page.evaluate(() => window.arconte.quotaCheckpoint.getSnapshot());
  const blocked = async (page: Page) => {
    await expect(page.evaluate(() => window.arconte.createTask('Esta tarea debe seguir bloqueada'))).rejects.toThrow(/pausa/);
  };
  let desktop: ElectronApplication | null = null;
  try {
    await mkdir(bar, { recursive: true });
    await publish(35, 50);
    desktop = await launch();
    await interceptQuotaDialog(desktop);
    let page = await desktop.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const existing = await page.evaluate(async () => {
      const task = await window.arconte.createTask('Revisar el borrador pendiente');
      const { item } = await window.arconte.workQueue.enqueueTask({
        taskId: task.id, projectId: 'proyecto-cuota', worktreeKey: 'copia-local', assignedAgent: 'codex', title: task.title,
      });
      return item;
    });
    await configure(page);
    await expect.poll(async () => (await snapshot(page)).remainingPercent).toBe(50);
    await publish(2, 50);
    await configure(page);
    await expect.poll(async () => (await snapshot(page)).remainingPercent).toBeNull();
    expect(await desktop.evaluate(() => (globalThis as ElectronGlobal).quotaDialogProbe.offers)).toHaveLength(0);

    await publish(2, 2);
    await configure(page);
    const offers = () => desktop!.evaluate(() => (globalThis as ElectronGlobal).quotaDialogProbe.offers);
    await expect.poll(offers).toHaveLength(1);
    expect((await offers())[0]).toMatchObject({ buttons: ['Cancelar', 'Detener tareas y guardar checkpoint'], defaultId: 0, cancelId: 0 });
    expect((await offers())[0]?.message).toContain('todos los modelos');
    expect((await snapshot(page)).phase).toBe('idle');
    const afterCancel = await page.evaluate(async () => {
      const task = await window.arconte.createTask('Tarea después de cancelar');
      const { backups } = await window.arconte.continuity.getSnapshot();
      const { items } = await window.arconte.workQueue.getSnapshot();
      return { task, backups, items };
    });
    expect(afterCancel.backups).toHaveLength(0);
    expect(afterCancel.items).toContainEqual(existing);
    await configure(page);
    await expect.poll(async () => (await snapshot(page)).remainingPercent).toBe(2);
    expect(await offers()).toHaveLength(1);

    // A healthy reading rearms this account cycle. Dropping back to 2% must produce a fresh offer.
    await publish(35, 50);
    await configure(page);
    await expect.poll(async () => (await snapshot(page)).remainingPercent).toBe(50);
    await desktop.evaluate(() => { (globalThis as ElectronGlobal).quotaDialogProbe.choice = 1; });
    await publish(2, 2);
    await configure(page);
    await expect.poll(offers).toHaveLength(2);
    await expect.poll(async () => (await snapshot(page)).phase, { timeout: 35_000 }).toBe('paused');
    const checkpoint = await snapshot(page);
    expect(checkpoint.backupId).toBeTruthy();
    const backupId = checkpoint.backupId!;
    const verification = await page.evaluate(id => window.arconte.continuity.verifyBackup(id), backupId);
    expect(verification.status).toBe('verified');
    await blocked(page);
    const saved = JSON.parse(await readFile(join(state, 'backups', backupId, 'files', 'work-queue', 'work-queue-v1.json'), 'utf8'));
    expect(saved.items).toContainEqual(existing);
    const { checkpoint: cut } = JSON.parse(await readFile(join(state, 'quota-checkpoints', 'current-v1.json'), 'utf8'));
    for (const records of [cut.before, cut.receipts, cut.after]) {
      expect(records).toContainEqual(expect.objectContaining({ source: 'queue', id: existing.id, taskId: existing.taskId }));
    }
    await expect(page.getByTestId('quota-pause-notice')).toContainText(backupId, { timeout: 10_000 });
    await info.attach('checkpoint-guardado.png', { body: await page.screenshot(), contentType: 'image/png' });

    await desktop.close();
    desktop = null;
    await publish(35, 50);
    desktop = await launch();
    await interceptQuotaDialog(desktop);
    page = await desktop.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const banner = page.getByTestId('quota-pause-notice');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(backupId);
    await blocked(page);
    await info.attach('checkpoint-tras-reabrir.png', { body: await page.screenshot(), contentType: 'image/png' });
    await banner.getByRole('button', { name: 'Habilitar trabajo' }).click();
    await expect(banner).toHaveCount(0);
    const final = await page.evaluate(async () => {
      await window.arconte.createTask('Nueva tarea habilitada');
      return { tasks: (await window.arconte.inspect()).tasks, items: (await window.arconte.workQueue.getSnapshot()).items,
        backups: (await window.arconte.continuity.getSnapshot()).backups };
    });
    expect(final.tasks.map(task => task.title).sort()).toEqual(['Nueva tarea habilitada', existing.title, afterCancel.task.title].sort());
    expect(final.items).toEqual([existing]);
    expect(final.backups.map(backup => backup.backupId)).toEqual([backupId]);
    expect(await offers()).toHaveLength(0);
  } finally {
    try { await desktop?.close(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  }
});
