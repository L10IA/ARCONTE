import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const file = (name: string) => readFileSync(new URL('../../build/' + name, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const catalog = file('installer-languages.nsh');
const setup = file('installer.nsh');
const processes = file('installer-processes.nsh');
const scripts = [setup, file('installer-data.nsh'), file('installer-update.nsh'), file('installer-visual.nsh')].join('\n');

test('Los dos asistentes ofrecen español e inglés y no piden idioma al recuperar o en silencio', () => {
  const builder = file('electron-builder.yml');
  assert.match(builder, /installerLanguages:\s+- es_ES\s+- en_US\b/);
  assert.match(builder, /displayLanguageSelector: false/);
  assert.match(catalog, /LangString \$\{_ID\} 3082 "\$\{_ES\}"/);
  assert.match(catalog, /LangString \$\{_ID\} 1033 "\$\{_EN\}"/);
  assert.match(catalog, /\$\{IfNot\} \$\{Silent\}[^]*?MUI_LANGDLL_DISPLAY\s+\$\{EndIf\}/);
  assert.match(setup, /!macro preInit\s+!insertmacro ArconteUpdateAgentMode\s+!insertmacro ArconteLanguageDialog/);
  assert.match(setup, /!macro customUnInit\s+!insertmacro ArconteLanguageDialog\s+!insertmacro ArconteDataReadConsent/);
  assert.equal(setup.match(/!insertmacro ArconteLanguageDialog/g)?.length, 2);
});

test('Al actualizar desde ARCONTE el asistente sigue el idioma de la aplicación y no lo pregunta', () => {
  assert.match(catalog, /\$\{StdUtils\.GetParameter\} \$R8 "arconte-language" ""\n\s+\$\{If\} \$R8 == "es"\n\s+StrCpy \$LANGUAGE 3082\n\s+\$\{ElseIf\} \$R8 == "en"\n\s+StrCpy \$LANGUAGE 1033\n\s+\$\{Else\}\n[^]*?MUI_LANGDLL_DISPLAY\s+\$\{EndIf\}/);
  assert.match(readFileSync(new URL('../../apps/desktop/src/main/desktop-updater.ts', import.meta.url), 'utf8'),
    /\['--updated', '--arconte-language=' \+ language\]/);
});

test('Cada mensaje traducido mantiene los parámetros de la operación y todos tienen un uso', () => {
  const entries = new Map<string, [string, string]>();
  const fields = (s: string) => (s.match(/\$(?:\{\w+\}|\w+)/g) ?? []).sort();
  for (const [, id, es, en] of catalog.replace(/\\\n\s+/g, ' ').matchAll(/!insertmacro ArconteString (\w+) +"([^"]+)" +"([^"]+)"/g)) {
    assert.ok(id && es && en);
    assert.ok(!entries.has(id), id);
    entries.set(id, [es, en]);
    assert.notEqual(es, en, id);
    if (id !== 'ArcontePanelStage') assert.deepEqual(fields(en), fields(es), id);
  }
  const used = new Set(Array.from(scripts.matchAll(/\$\((Arconte\w+)\)/g), m => m[1]));
  assert.deepEqual(new Set(entries.keys()), used);
  assert.equal(entries.size, catalog.match(/!insertmacro ArconteString /g)?.length);
  for (const name of ['SetupWelcome', 'SetupBar', 'SummaryReady', 'PanelStage', 'UpdatePending', 'RemoveTitle', 'DataDelete']) {
    assert.ok(entries.has('Arconte' + name), name);
  }
  for (const text of entries.get('ArconteDataInvalid')!) assert.ok(text.endsWith('--arconte-delete-data=${ARCONTE_DATA_PHRASE}'));
  assert.match(file('installer-data.nsh'), /!define ARCONTE_DATA_PHRASE "eliminar-mis-datos-de-arconte"/);
});

test('El instalador usa la comprobación nativa, ofrece reintentar en ambos idiomas y cancela en silencio', () => {
  assert.match(setup, /!include ".*\\installer-processes\.nsh"/);
  assert.match(processes, /!macro customCheckAppRunning/);
  assert.match(processes, /ArconteProgress::CheckApplications .*"\$INSTDIR" "\$0"/);
  assert.doesNotMatch(processes, /powershell|taskkill|nsProcess::KillProcess/i);
  for (const key of ['Busy', 'Unknown']) {
    for (const locale of ['1033', '3082']) assert.ok(processes.includes('LangString ArconteProcesses' + key + ' ' + locale + ' "'));
    assert.ok(processes.includes('"$(ArconteProcesses' + key + ')" /SD IDCANCEL IDRETRY arconte_process_check'));
  }
});
