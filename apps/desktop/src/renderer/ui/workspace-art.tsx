import type { ReactNode } from 'react';
import type { AcpRunState } from '../../../../../packages/contracts/src/acp-workspace.ts';
import './workspace-art.css';

const extensions = {
  pdf: ['pdf'],
  document: ['doc', 'docx', 'odt', 'rtf'],
  sheet: ['xls', 'xlsx', 'ods'],
  slides: ['ppt', 'pptx', 'odp'],
  text: ['txt', 'log'],
  code: ['js', 'ts', 'jsx', 'tsx', 'py', 'java', 'cs', 'html', 'css', 'sql', 'sh', 'c', 'cpp', 'rs'],
  data: ['json', 'yaml', 'yml', 'xml', 'csv', 'tsv'],
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'tiff', 'avif', 'bmp'],
  vector: ['svg', 'eps', 'ai'],
  audio: ['wav', 'mp3', 'ogg', 'flac', 'm4a'],
  video: ['mp4', 'mov', 'webm', 'mkv'],
  archive: ['zip', '7z', 'tar', 'gz', 'rar'],
  markdown: ['md', 'mdx', 'markdown'],
};

const familyByExtension = new Map<string, string>();
for (const [family, suffixes] of Object.entries(extensions)) {
  for (const suffix of suffixes) familyByExtension.set(suffix, family);
}

export function fileFamily(path: string) {
  const leaf = path.split(/[\\/]/).pop() ?? '';
  const dot = leaf.lastIndexOf('.');
  return (dot > 0 && familyByExtension.get(leaf.slice(dot + 1).toLowerCase())) || 'generic';
}

const familyDetail: Record<string, ReactNode> = {
  pdf: <><path d="M8 15h8" stroke="var(--accent)" /><path d="M8 11h4" stroke="var(--accent)" /></>,
  document: <><path d="M8 11h8M8 14.5h8M8 18h5" /></>,
  sheet: <><path d="M8 11h8v7H8z" /><path d="M8 14.5h8M12 11v7" stroke="var(--accent)" /></>,
  slides: <><rect x="7.5" y="11" width="9" height="6.5" /><path d="M12 11v-1.5" stroke="var(--accent)" /></>,
  text: <><path d="M8 11.5h8M8 15h6" /></>,
  code: <><path d="m10 12.5-2 2 2 2M14 12.5l2 2-2 2" stroke="var(--accent)" /></>,
  data: <><path d="M9.5 11.5h5M8.5 14.5h7M9.5 17.5h5" stroke="var(--accent)" /></>,
  image: <><rect x="8" y="11" width="8" height="6.5" /><circle cx="10.5" cy="13.5" r=".9" fill="var(--accent)" stroke="none" /><path d="m8.5 17 2.5-2.2 2 1.6 1.5-1.2 1.5 1.8" /></>,
  vector: <><path d="M8.5 17 12 11l3.5 6z" /><circle cx="12" cy="11" r="1" fill="var(--accent)" stroke="none" /></>,
  audio: <><path d="M9 14v2M12 11.5v5M15 13v3" stroke="var(--accent)" /></>,
  video: <><path d="m10.5 11.5 4.5 3-4.5 3z" fill="var(--accent)" stroke="none" /></>,
  archive: <><path d="M12 8v9M10 11h4M10 14h4" stroke="var(--accent)" /></>,
  markdown: <><path d="M8 16.5v-4.5l2 2.2 2-2.2v4.5M14.5 14l1.5 2 1.5-2" stroke="var(--accent)" /></>,
  generic: <><path d="M8.5 14.5h7" /></>,
};

export function FileIcon({ path }: { path: string }) {
  const family = fileFamily(path);
  return (
    <svg
      key={family}
      className="workspace-file-icon"
      data-family={family}
      aria-hidden="true"
      focusable="false"
      width={22}
      height={22}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="square"
      strokeLinejoin="miter"
    >
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M15 3v4h4" />
      {familyDetail[family] ?? familyDetail.generic}
    </svg>
  );
}

const sceneFiles = {
  welcome: 'welcome.webp',
  recovery: 'recovery.png',
  connections: 'workspace/scenes/connections.webp',
  review: 'workspace/scenes/review.webp',
  progress: 'workspace/scenes/progress.webp',
  complete: 'workspace/scenes/complete.webp',
};

type Scene = keyof typeof sceneFiles;

export function projectScene({ hasProject, hasPermission, needsRecovery, connected, state }: {
  hasProject: boolean; hasPermission: boolean; needsRecovery: boolean; connected: boolean; state?: AcpRunState;
}): Scene | undefined {
  if (!hasProject) return 'welcome';
  if (hasPermission || state === 'waiting-permission') return 'review';
  if (state === 'running' || state === 'cancelling') return 'progress';
  if (state === 'completed') return 'complete';
  if (needsRecovery || state === 'interrupted' || state === 'failed' || state === 'cancelled') return 'recovery';
  if (!connected) return 'connections';
  return state ? undefined : 'welcome';
}

export function WorkspaceScene({ scene, placement }: { scene: Scene; placement: 'banner' | 'notice' | 'project' }) {
  const dimensions = { banner: [320, 144], notice: [80, 80], project: [152, 80] } as const;
  const [width, height] = dimensions[placement];
  return (
    <img
      key={scene}
      className={`${placement}-illustration`}
      data-scene={scene}
      src={`./visual/${sceneFiles[scene]}`}
      alt=""
      width={width}
      height={height}
      loading={placement === 'banner' ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      onError={event => { event.currentTarget.hidden = true; }}
    />
  );
}
