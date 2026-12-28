import { useEffect, useState } from 'react';

const READING_PREFS_STORAGE_KEY = 'arconte.reading.v1';
export const READING_PREFS_CHANGED_EVENT = 'arconte:reading-prefs-changed';

export function readLiveAnnouncePreference(): boolean {
  return typeof document !== 'undefined' ? document.documentElement.dataset.announce !== 'false' : true;
}

export function useLiveAnnounce(): boolean {
  const [announce, setAnnounce] = useState<boolean>(() => readLiveAnnouncePreference());

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const sync = () => setAnnounce(readLiveAnnouncePreference());
    sync();

    let observer: MutationObserver | undefined;
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(sync);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-announce'],
      });
    }

    const onReadingPrefsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ announce?: unknown }>).detail;
      if (detail && typeof detail.announce === 'boolean') {
        setAnnounce(detail.announce);
        return;
      }
      sync();
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== READING_PREFS_STORAGE_KEY) return;
      if (typeof event.newValue === 'string') {
        try {
          const parsed = JSON.parse(event.newValue) as { announce?: unknown } | null;
          if (parsed && typeof parsed.announce === 'boolean') {
            setAnnounce(parsed.announce);
            return;
          }
        } catch {
          // Preserve dataset fallback when storage value is malformed.
        }
      }
      sync();
    };

    window.addEventListener(READING_PREFS_CHANGED_EVENT, onReadingPrefsChanged);
    window.addEventListener('storage', onStorage);

    return () => {
      observer?.disconnect();
      window.removeEventListener(READING_PREFS_CHANGED_EVENT, onReadingPrefsChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return announce;
}
