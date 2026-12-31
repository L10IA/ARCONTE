import { useSyncExternalStore } from 'react';
import { readStoredValue, writeStoredValue } from './ui/safe-storage.ts';

/** Proyectos fijados y usados hace poco. Solo se guardan identificadores: ni nombres ni carpetas. */
function ids(key: string, limit: number) {
  const watching = new Set<() => void>();
  const read = (): readonly string[] => {
    try {
      const saved: unknown = JSON.parse(readStoredValue(key) ?? '[]');
      return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [];
    } catch { return []; }
  };
  let current: readonly string[] | undefined;
  const get = () => current ??= read();
  const set = (next: readonly string[]) => {
    current = next.slice(0, limit);
    const saved = writeStoredValue(key, JSON.stringify(current));
    for (const tell of watching) tell();
    return saved;
  };
  const watch = (tell: () => void) => { watching.add(tell); return () => { watching.delete(tell); }; };
  return { get, set, use: () => useSyncExternalStore(watch, get) };
}

export const pinnedProjects = ids('arconte.projectFavorites.v1', 500);
export const recentProjects = ids('arconte.projectRecents.v1', 12);

/** Devuelve `false` si el cambio solo dura mientras ARCONTE siga abierto. */
export const togglePinned = (id: string) => pinnedProjects.set(pinnedProjects.get().includes(id) ? pinnedProjects.get().filter(other => other !== id) : [id, ...pinnedProjects.get()]);
export function noteProject(id: string) {
  const recent = recentProjects.get();
  if (recent[0] !== id) recentProjects.set([id, ...recent.filter(other => other !== id)]);
}

export const searchable = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-MX');
export interface Choosable { id: string; name: string; root: string }

/** Fijados, recientes y el resto por nombre. Cada proyecto sale una vez. Al buscar, una sola lista. */
export function projectSections<T extends Choosable>(projects: readonly T[], query: string, pinned: readonly string[], recent: readonly string[]) {
  const needle = searchable(query.trim()), byName = projects.toSorted((a, b) => a.name.localeCompare(b.name, 'es'));
  if (needle) return [{ title: 'Resultados', list: byName.filter(({ name, root }) => searchable(name + ' ' + root).includes(needle)) }];
  const known = new Map(projects.map(project => [project.id, project])), used = new Set<string>();
  const take = (from: readonly string[], limit = Infinity) => {
    const list = from.flatMap(id => known.get(id) ?? []).filter(({ id }) => !used.has(id)).slice(0, limit);
    for (const { id } of list) used.add(id);
    return list;
  };
  const sections = [{ title: 'Fijados', list: take(pinned) }, { title: 'Recientes', list: take(recent, 5) }];
  return [...sections, { title: used.size ? 'Todos los demás' : 'Proyectos', list: byName.filter(({ id }) => !used.has(id)) }].filter(({ list }) => list.length);
}
