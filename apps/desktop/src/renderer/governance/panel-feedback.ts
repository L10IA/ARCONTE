import { useCallback, useState } from 'react';

export const errorText = (error: unknown): string =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : 'No se pudo completar la operación.';

export function usePanelFeedback() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const runAction = useCallback(async (work: () => Promise<void>, successMessage?: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, []);

  return { busy, error, setError, notice, setNotice, runAction };
}
