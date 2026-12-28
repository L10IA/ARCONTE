import type { BrowserWindow, Rectangle } from 'electron';
import type { LanguageCode } from '../../../../packages/contracts/src/language.ts';

// Only Main holds this capability. The native pipe can request presentation,
// never choose a grant, identify a thread, or provide text for an agent.
export type SurfacePermission = {
  previewLanguage?:LanguageCode;
  beforeShow(): Promise<boolean>;
  beforeDetail?(): boolean;
  shown(window: BrowserWindow): void;
  decided?():void;
  end(): void;
};
export interface BarSurface {
  canAnchor?():boolean;
  permission(agent: string, signal: AbortSignal): SurfacePermission;
}
export const surfaces = new WeakMap<BrowserWindow, BarSurface>();
export function activeSurface(owner:BrowserWindow) {
  const surface=surfaces.get(owner);
  return surface?.canAnchor?.()===false?undefined:surface;
}

// A suspended Desktop renderer must not strand the notification or the permission queue.
export async function barTheme(owner:BrowserWindow) {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const value:unknown=await Promise.race([
      owner.webContents.executeJavaScript('document.documentElement.dataset.theme'),
      new Promise(resolve=>{timer=setTimeout(resolve,220);}),
    ]);
    if(value==='dark'||value==='light') return value;
  } catch { /* Fall back to the synchronized or system theme. */ }
  finally {clearTimeout(timer);}
}

export function barBounds(area: Rectangle, preferredWidth = 462, preferredHeight = 548) {
  const gap = Math.min(12, Math.floor(Math.min(area.height, area.width) / 45));
  const width = Math.min(preferredWidth, area.width - gap * 2);
  const height = Math.min(preferredHeight, area.height - gap * 2);
  return { x:area.x + area.width - width - gap, y:area.y + gap, width, height };
}
