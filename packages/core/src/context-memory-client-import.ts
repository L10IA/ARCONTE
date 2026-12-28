import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertPlainFile } from '../../storage/src/acp-workspace-store.ts';

export interface ClientHistoryMessage {
  sessionId: string;
  cwd: string | null;
  title: string | null;
  id: string | null;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string | null;
  position: number;
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string | null => typeof value === 'string' && value.length ? value : null;
const parse = (value: unknown): Record<string, unknown> => {
  try { return record(typeof value === 'string' ? JSON.parse(value) : value); } catch { return {}; }
};
const messageList = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
function content(value: unknown): string {
  return typeof value === 'string' ? value : messageList(value)
    .map(record).filter(part => part.thought !== true && (part.type === undefined || part.type === 'text'))
    .map(part => string(part.text) ?? '').filter(Boolean).join('\n');
}
function timestamp(value: unknown): string | null {
  const time = typeof value === 'number' ? value : Date.parse(string(value) ?? '');
  return Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? new Date(time).toISOString() : null;
}

function geminiProject(file: string): string | null {
  if (basename(dirname(file)) !== 'chats') return null;
  const projectDir = dirname(dirname(file));
  const marker = join(projectDir, '.project_root');
  try {
    assertPlainFile(marker);
    if (statSync(marker).size <= 32_000) {
      const root = string(readFileSync(marker, 'utf8').trim());
      if (root) return root;
    }
  } catch { /* Older sessions may only have a registry entry. */ }
  const temporary = dirname(projectDir);
  if (basename(temporary) !== 'tmp') return null;
  const registry = join(dirname(temporary), 'projects.json');
  try {
    assertPlainFile(registry);
    if (statSync(registry).size > 2 * 1024 * 1024) return null;
    const projects = record(parse(readFileSync(registry, 'utf8')).projects);
    return Object.keys(projects).find(root => projects[root] === basename(projectDir)) ?? null;
  } catch { return null; }
}

export function* readGeminiHistory(raw: string, file: string): Iterable<ClientHistoryMessage> {
  let metadata = parse(raw);
  let messages: { value: Record<string, unknown>; position: number }[] =
    messageList(metadata.messages).map((value, index) => ({ value: record(value), position: index + 1 }));
  if (/\.jsonl$/i.test(file)) {
    const byId = new Map<string, { value: Record<string, unknown>; position: number }>();
    for (const [index, line] of raw.split('\n').entries()) {
      const item = parse(line);
      if (item.sessionId) { metadata = item; continue; }
      if (item.$set) { metadata = { ...metadata, ...record(item.$set) }; continue; }
      if (typeof item.$rewindTo === 'string') {
        const kept = [...byId.keys()];
        const target = kept.indexOf(item.$rewindTo);
        for (const id of kept.slice(Math.max(0, target))) byId.delete(id);
        continue;
      }
      if (item.$patch) {
        const patch = record(item.$patch);
        for (const update of [patch, ...messageList(patch.updates).map(record)]) {
          const id = string(update.id);
          const existing = id ? byId.get(id) : undefined;
          if (existing && update.content !== undefined) existing.value.content = update.content;
        }
        for (const id of messageList(patch.removeIds)) if (typeof id === 'string') byId.delete(id);
        continue;
      }
      if (typeof item.id === 'string') byId.set(item.id, { value: item, position: index + 1 });
    }
    messages = [...byId.values()];
  }
  const sessionId = string(metadata.sessionId);
  if (!sessionId) return;
  const cwd = string(metadata.projectRoot) ?? string(metadata.cwd) ?? geminiProject(file);
  const title = string(metadata.summary) ?? string(metadata.title);
  for (const { value, position } of messages) {
    const role = value.type === 'user' ? 'user' : value.type === 'gemini' ? 'assistant' : null;
    const text = content(value.displayContent ?? value.content);
    if (role && text.trim()) yield { sessionId, cwd, title, id: string(value.id), role, text, timestamp: timestamp(value.timestamp), position };
  }
}

const openCodeV2 = `SELECT s.id AS session_id, s.directory AS cwd, s.title, m.id, m.type AS role,
  m.time_created, m.data FROM session_message m JOIN session_v2 s ON s.id = m.session_id
  WHERE m.type IN ('user', 'assistant') ORDER BY s.id, m.seq`;
const openCodeLegacy = `SELECT s.id AS session_id, s.directory AS cwd, s.title, m.id,
  NULL AS role, m.time_created, m.data FROM message m JOIN session s ON s.id = m.session_id`;

export function* readOpenCodeHistory(file: string): Iterable<ClientHistoryMessage> {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    database.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const names = new Set(database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
    const modern = ['session_v2', 'session_message', 'session_part'].every(name => names.has(name));
    const legacy = ['session', 'message', 'part'].every(name => names.has(name));
    if (!modern && !legacy) throw new Error('Unknown OpenCode history schema');
    let position = 0;
    function* readRows(query: string, partsQuery: string): Iterable<ClientHistoryMessage> {
      const parts = database.prepare(partsQuery);
      for (const row of database.prepare(query).iterate()) {
        position++;
        const sessionId = string(row.session_id);
        const id = string(row.id);
        const message = parse(row.data);
        const role = row.role ?? message.role;
        if (!sessionId || !id || (role !== 'user' && role !== 'assistant')) continue;
        const joined = parts.all(id).map(part => parse(part.data))
          .filter(part => part.type === 'text').map(part => string(part.text) ?? '').filter(Boolean).join('\n');
        const text = joined || content(message.text ?? message.content);
        if (text.trim()) yield { sessionId, cwd: string(row.cwd), title: string(row.title), id, role, text, timestamp: timestamp(row.time_created), position };
      }
    }
    if (modern) yield* readRows(openCodeV2,
      "SELECT data FROM session_part WHERE message_id = ? AND type = 'text' ORDER BY ordinal LIMIT 512");
    if (legacy) {
      const filter = modern ? ' WHERE NOT EXISTS (SELECT 1 FROM session_v2 v WHERE v.id = s.id)' : '';
      yield* readRows(openCodeLegacy + filter + ' ORDER BY s.id, m.time_created, m.id',
        'SELECT data FROM part WHERE message_id = ? ORDER BY time_created, id LIMIT 512');
    }
  } finally { database.close(); }
}
