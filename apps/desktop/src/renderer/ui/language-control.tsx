import { useState } from 'react';
import { LANGUAGES, isLanguagePreference, resolveLanguage, type LanguagePreference } from '../../../../../packages/contracts/src/language.ts';

/** El idioma se fija al abrir ARCONTE, por eso el cambio pide reiniciar en lugar de aplicarse a medias. */
export function LanguageControl({ value, disabled, onChange }: {
  value: LanguagePreference;
  disabled?: boolean;
  onChange: (next: LanguagePreference) => void;
}) {
  const [notice, setNotice] = useState('');
  const pending = resolveLanguage(value, navigator.languages) !== document.documentElement.lang;

  async function restart() {
    setNotice('');
    try {
      if (await window.arconte.preferences.restart()) return;
      setNotice('ARCONTE sigue abierto. El idioma cambiará la próxima vez que lo abras.');
    } catch {
      setNotice('No se pudo reiniciar ARCONTE. Ciérralo y ábrelo de nuevo para cambiar el idioma.');
    }
  }

  return (
    <div className="language-control">
      <label>
        Idioma · Language
        <select
          data-testid="settings-language-select"
          value={value}
          disabled={disabled}
          aria-describedby={pending ? 'language-pending' : undefined}
          onChange={event => {
            setNotice('');
            if (isLanguagePreference(event.target.value)) onChange(event.target.value);
          }}
        >
          <option value="system">Según Windows</option>
          {LANGUAGES.map(language => <option key={language.code} value={language.code} lang={language.code}>{language.name}</option>)}
        </select>
      </label>
      {pending && (
        <div className="language-pending">
          <p id="language-pending" className="meta" role="status">El idioma nuevo se aplica al reiniciar ARCONTE.</p>
          <button className="button" type="button" data-testid="settings-language-restart" onClick={() => void restart()}>
            Reiniciar ARCONTE
          </button>
        </div>
      )}
      {notice && <p role="alert" className="meta">{notice}</p>}
    </div>
  );
}
