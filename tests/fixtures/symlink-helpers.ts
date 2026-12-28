import { symlinkSync } from 'node:fs';
import type { TestContext } from 'node:test';

/** Return false after recording a Windows capability skip in the current test. */
export function createTestSymlink(t: TestContext, target: string, link: string, type: 'file' | 'dir' | 'junction'): boolean {
  try {
    symlinkSync(target, link, type);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP')) {
      t.skip(`Windows cannot create this ${type} link (${code}).`);
      return false;
    }
    throw error;
  }
}
