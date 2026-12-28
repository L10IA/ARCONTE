import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

// Read the selected draft during render. Effects run too late to keep the previous
// project's fields out of the chat context. A late picker also writes to its owner.
export function useForgeProjectState<T>(
  projectId: string, initial: T, retention: 'draft' | 'latest' = 'draft',
): [T, Dispatch<SetStateAction<T>>] {
  const [values, setValues] = useState(() => new Map<string, T>());
  const set = useCallback((next: SetStateAction<T>) => {
    setValues(previous => {
      const before = previous.has(projectId) ? previous.get(projectId)! : initial;
      const after = typeof next === 'function' ? (next as (current: T) => T)(before) : next;
      if (Object.is(before, after)) return previous;
      // Keep at most one large result per tool, even when many projects are opened.
      const updated = retention === 'latest' ? new Map<string, T>() : new Map(previous);
      updated.set(projectId, after);
      return updated;
    });
  }, [projectId, initial, retention]);
  return [values.has(projectId) ? values.get(projectId)! : initial, set];
}
