import { useEffect, useRef, useState } from 'react';

export type Appearance = 'system' | 'light' | 'dark';
export const APPEARANCE_STORAGE_KEY = 'arconte.appearance';
export const APPEARANCE_CHANGED_EVENT = 'arconte:appearance-changed';

const system = window.matchMedia('(prefers-color-scheme: dark)');
const valid = (value: unknown): value is Appearance => value === 'system' || value === 'light' || value === 'dark';

export function readAppearance(): Appearance {
  try {
    const value = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    return valid(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

function updateThemeColorMeta(resolvedTheme: 'light' | 'dark') {
  if (typeof document === 'undefined') return;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = resolvedTheme === 'dark' ? '#191a19' : '#eae9e4';
}

export function applyAppearance(value: Appearance) {
  const next = value === 'system' ? (system.matches ? 'dark' : 'light') : value;
  const root = document.documentElement;
  if (root.dataset.theme && root.dataset.theme !== next) {
    root.dataset.themeSwitching = 'true';
    root.dataset.theme = next;
    void root.offsetHeight;
    delete root.dataset.themeSwitching;
  } else {
    root.dataset.theme = next;
  }
  updateThemeColorMeta(next);
}

async function syncThemeToBarIfEnabled(value: Appearance): Promise<void> {
  const prefsApi = window.arconte?.preferences;
  const barApi = window.arconte?.systemBar;
  if (!barApi?.syncTheme) return;
  if (prefsApi?.get && !(await prefsApi.get()).syncThemeToSystemBar) return;
  if (!(await barApi.syncTheme(value)).synced) throw new Error('No se pudo sincronizar el tema.');
}

// Apply before React paints; the native window stays hidden until ready-to-show.
const initial = readAppearance();
applyAppearance(initial);

export function AppearanceControl() {
  const [appearance, setAppearance] = useState<Appearance>(readAppearance);
  const [error, setError] = useState('');
  const changeRequest = useRef(0);

  useEffect(() => {
    const updateSystem = () => applyAppearance(appearance);
    updateSystem();
    system.addEventListener('change', updateSystem);
    return () => system.removeEventListener('change', updateSystem);
  }, [appearance]);

  useEffect(() => {
    const onExternalChange = (event: Event) => {
      const next = (event as CustomEvent<{ appearance?: unknown }>).detail?.appearance;
      if (valid(next) && next !== appearance) {
        changeRequest.current++;
        setAppearance(next);
        applyAppearance(next);
      }
    };
    window.addEventListener(APPEARANCE_CHANGED_EVENT, onExternalChange);
    return () => window.removeEventListener(APPEARANCE_CHANGED_EVENT, onExternalChange);
  }, [appearance]);

  function change(value: string) {
    if (!valid(value)) return;
    setAppearance(value);
    applyAppearance(value);
    setError('');
    window.dispatchEvent(new CustomEvent(APPEARANCE_CHANGED_EVENT, { detail: { appearance: value } }));
    const request = ++changeRequest.current;
    void syncThemeToBarIfEnabled(value).catch(() => {
      if (request === changeRequest.current) {
        setError(current => [current, 'No se pudo sincronizar el aspecto con la barra.'].filter(Boolean).join(' '));
      }
    });
    try {
      localStorage.setItem(APPEARANCE_STORAGE_KEY, value);
      if (localStorage.getItem(APPEARANCE_STORAGE_KEY) !== value) throw new Error('Appearance not persisted');
    } catch {
      setError('El aspecto cambió solo para esta sesión. No se pudo guardar la preferencia.');
    }
  }

  return (
    <div className="appearance-control">
      <label htmlFor="appearance">Aspecto</label>
      <select
        id="appearance"
        value={appearance}
        onChange={event => change(event.target.value)}
        aria-describedby={error ? 'appearance-error' : undefined}
      >
        <option value="system">Según Windows</option>
        <option value="light">Claro</option>
        <option value="dark">Oscuro</option>
      </select>
      {error && <p id="appearance-error" role="alert">{error}</p>}
    </div>
  );
}
