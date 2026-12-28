const themes = ['industrial', 'umbral', 'vector', 'nexo'];
const views = ['desktop', 'installer'];
const sample = [
  { agent: 'Codex', time: '18:36', activity: 'Preparó las pruebas del asistente', tokens: 11240, quota: 36, reset: '22:15' },
  { agent: 'Claude Code', time: '18:42', activity: 'Revisó la retirada de archivos', tokens: 7640, quota: 62, reset: '23:30' },
];
const reviewSteps = [
  { agent: 'FORJA', time: '18:46', activity: 'Probó el cambio en un entorno aislado' },
  { agent: 'ARCONTE', time: '18:48', activity: 'Preparó el cambio para tu revisión' },
];
const format = new Intl.NumberFormat('es-MX');

function chooseTheme(theme) {
  if (!themes.includes(theme)) return;
  document.documentElement.dataset.theme = theme;
  const mark = theme === 'industrial' ? 'vector' : theme;
  document.querySelectorAll('[data-brand-symbol]').forEach(symbol => symbol.setAttribute('href', `#${mark}`));
  document.querySelectorAll('[data-theme-choice]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme));
  });
}

function chooseView(view) {
  if (!views.includes(view)) return;
  views.forEach(name => {
    document.getElementById(`${name}-preview`).hidden = name !== view;
  });
  document.querySelectorAll('[data-preview-choice]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.previewChoice === view));
  });
}

const params = new URLSearchParams(location.search);
chooseTheme(themes.includes(params.get('tema')) ? params.get('tema') : themes[0]);
chooseView(views.includes(params.get('vista')) ? params.get('vista') : 'desktop');

document.querySelectorAll('[data-theme-choice]').forEach(button => {
  button.addEventListener('click', () => chooseTheme(button.dataset.themeChoice));
});
document.querySelectorAll('[data-preview-choice]').forEach(button => {
  button.addEventListener('click', () => chooseView(button.dataset.previewChoice));
});

const total = sample.reduce((sum, entry) => sum + entry.tokens, 0);
document.getElementById('token-total').textContent = format.format(total);
document.getElementById('token-share').style.setProperty('--codex-share', `${100 * sample[0].tokens / total}%`);

document.getElementById('activity-list').innerHTML = [...sample, ...reviewSteps].map(entry => `
  <li>
    <time datetime="${entry.time}">${entry.time}</time>
    <span class="handoff-point" aria-hidden="true"></span>
    <div>
      ${entry.agent === 'FORJA'
        ? '<strong class="forja-lockup"><img src="forja.svg" alt="" width="16" height="16">FORJA</strong>'
        : `<strong>${entry.agent}</strong>`}
      <span>${entry.activity}</span>
    </div>
  </li>`).join('');

document.getElementById('usage-list').innerHTML = sample.map(entry => `
  <div class="usage-row">
    <dt>${entry.agent}<span>Cuota usada ${entry.quota}% · Reinicio ${entry.reset}</span></dt>
    <dd>${format.format(entry.tokens)}</dd>
  </div>`).join('');

const dialog = document.getElementById('change-dialog');
document.querySelectorAll('[data-open-review]').forEach(button => {
  button.addEventListener('click', () => dialog.showModal());
});
dialog.querySelector('form').addEventListener('submit', event => {
  const messages = {
    approve: ['Aprobación simulada', 'La maqueta registró una aprobación de ejemplo.'],
    postpone: ['Pospuesto', 'Puedes volver a revisar este cambio.'],
  };
  const state = messages[event.submitter?.value];
  if (state) {
    document.getElementById('change-state').textContent = state[0];
    document.getElementById('review-state').textContent = state[1];
  }
});

let shortcutsVisible = false;
const back = document.getElementById('wizard-back');
const next = document.getElementById('wizard-next');

function showShortcuts(visible) {
  shortcutsVisible = visible;
  document.getElementById('wizard-welcome').hidden = visible;
  document.getElementById('wizard-shortcuts').hidden = !visible;
  back.disabled = !visible;
  next.textContent = visible ? 'Volver al inicio' : 'Siguiente';
}

back.addEventListener('click', () => showShortcuts(false));
next.addEventListener('click', () => showShortcuts(!shortcutsVisible));
