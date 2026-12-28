import { useState, type ReactNode } from 'react';
import { AppearanceControl } from './appearance.tsx';
import { READING_PREFS_CHANGED_EVENT } from './use-live-announce.ts';
import './reading-preferences.css';

export interface ReadingPreferences {
  text: 'normal' | 'large';
  density: 'comfortable' | 'compact';
  contrast: 'system' | 'more';
  motion: 'system' | 'reduced';
  announce: boolean;
}

const defaults: ReadingPreferences = {
  text: 'normal',
  density: 'comfortable',
  contrast: 'system',
  motion: 'system',
  announce: true,
};
const storageKey = 'arconte.reading.v1';

function load(): ReadingPreferences {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    return {
      text: stored?.text === 'large' ? 'large' : 'normal',
      density: stored?.density === 'compact' ? 'compact' : 'comfortable',
      contrast: stored?.contrast === 'more' ? 'more' : 'system',
      motion: stored?.motion === 'reduced' ? 'reduced' : 'system',
      announce: stored?.announce !== false,
    };
  } catch {
    return { ...defaults };
  }
}

function apply(value: ReadingPreferences) {
  const ds = document.documentElement.dataset;
  ds.reading = value.text;
  ds.density = value.density;
  ds.motion = value.motion;
  ds.announce = String(value.announce);
  if (value.contrast === 'more') {
    ds.contrast = 'more';
  } else {
    delete ds.contrast;
  }
}

let current = load();
apply(current);

export function ReadingPreferencesPanel({
  showAppearance = true,
  languageControl,
  extraControls,
}: {
  showAppearance?: boolean;
  languageControl?: ReactNode;
  extraControls?: ReactNode;
} = {}) {
  const [settings, setSettings] = useState(current);
  const [error, setError] = useState('');

  function save(next: ReadingPreferences) {
    current = next;
    setSettings(next);
    apply(next);
    window.dispatchEvent(new CustomEvent(READING_PREFS_CHANGED_EVENT, { detail: next }));
    try {
      const encoded = JSON.stringify(next);
      localStorage.setItem(storageKey, encoded);
      if (localStorage.getItem(storageKey) !== encoded) throw new Error();
      setError('');
    } catch {
      setError('El cambio se aplicó a esta sesión. No se pudo guardar en el perfil.');
    }
  }

  return (
    <section className="reading-prefs" aria-label="Preferencias de ARCONTE">
      <section className="acp-panel">
        <h2>Aspecto, lectura y accesibilidad</h2>
        {languageControl}
        {showAppearance && <AppearanceControl />}
        <label>
          Tamaño de lectura
          <select
            value={settings.text}
            onChange={e => save({ ...settings, text: e.target.value === 'large' ? 'large' : 'normal' })}
          >
            <option value="normal">Estándar</option>
            <option value="large">Grande</option>
          </select>
        </label>
        <label>
          Densidad de las listas
          <select
            value={settings.density}
            onChange={e => save({ ...settings, density: e.target.value === 'compact' ? 'compact' : 'comfortable' })}
          >
            <option value="comfortable">Cómoda</option>
            <option value="compact">Compacta</option>
          </select>
        </label>
        <label>
          Contraste reforzado
          <select
            data-testid="settings-contrast-select"
            value={settings.contrast}
            onChange={e => save({ ...settings, contrast: e.target.value === 'more' ? 'more' : 'system' })}
          >
            <option value="system">Según Windows</option>
            <option value="more">Reforzado</option>
          </select>
        </label>
        <label>
          Movimiento
          <select
            value={settings.motion}
            onChange={e => save({ ...settings, motion: e.target.value === 'reduced' ? 'reduced' : 'system' })}
          >
            <option value="system">Según Windows</option>
            <option value="reduced">Reducido</option>
          </select>
        </label>
        <label className="prefs-check">
          <input
            type="checkbox"
            checked={settings.announce}
            onChange={e => save({ ...settings, announce: e.target.checked })}
          />
          Anunciar la actividad del proyecto al lector de pantalla
        </label>
        {extraControls}
        {error && <p role="alert" className="status-banner is-error">{error}</p>}
      </section>
      <aside className="acp-panel prefs-preview">
        <h2>Así se leerá</h2>
        <p>Los proyectos, las conversaciones y sus archivos se consultan con el tamaño de lectura y contraste elegidos.</p>
        <button className="button" type="button" onClick={() => save({ ...defaults })}>
          Restablecer lectura y avisos
        </button>
      </aside>
    </section>
  );
}
