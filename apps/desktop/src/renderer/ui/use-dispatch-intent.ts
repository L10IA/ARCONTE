import { useState } from 'react';

/** A retry after a lost IPC response refers to the same submission until the form is accepted or edited. */
export function createDispatchIntent() {
  let pending: { payload: string; id: string } | null = null;
  return async function submit<T extends object>(request: T, send: (input: T & { dispatchId: string }) => Promise<void>) {
    const payload = JSON.stringify(request);
    if (pending?.payload !== payload) pending = { payload, id: crypto.randomUUID() };
    const intent = pending;
    await send({ ...request, dispatchId: intent.id });
    if (pending === intent) pending = null;
  };
}

export function useDispatchIntent() {
  return useState(createDispatchIntent)[0];
}
