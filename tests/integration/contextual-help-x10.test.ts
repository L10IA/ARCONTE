import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { transformSync } from 'esbuild';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CONTEXTUAL_HELP_SECTIONS,
  MANUAL_GUIDES,
  getContextualHelpForView,
  getGuidesForSection,
  type ContextualHelpViewKind,
} from '../../apps/desktop/src/renderer/ui/contextual-help-content.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const manualDir = join(repoRoot, 'docs', 'manual');

const EXPECTED_GUIDES = [
  '01-instalar-y-primer-arranque.md',
  '02-organizar-proyectos.md',
  '03-memoria-e-historiales.md',
  '04-encargos-permisos-y-tareas.md',
  '05-editar-y-versionar-entregables.md',
  '06-revisar-y-resolver-qa.md',
  '07-capacidades-en-forja.md',
  '08-flujos-y-entregas-coordinadas.md',
  '09-vigilar-avisos-y-apagado.md',
] as const;

const EXPECTED_VIEWS: readonly ContextualHelpViewKind[] = [
  'home',
  'chat',
  'tasks',
  'task',
  'projects',
  'organization',
  'lienzo',
  'forge',
  'preferences',
];

function extractRelativeMarkdownLinks(markdown: string): string[] {
  const links: string[] = [];
  const pattern = /\[[^\]]+\]\(([^)]+)\)/g;
  for (const match of markdown.matchAll(pattern)) {
    const rawTarget = match[1]?.trim() ?? '';
    if (!rawTarget || /^(?:https?:|mailto:|#)/i.test(rawTarget)) continue;
    const cleanTarget = rawTarget.split('#')[0]?.trim() ?? '';
    if (cleanTarget) links.push(cleanTarget);
  }
  return links;
}

function loadContextualHelpComponent(): ComponentType<{
  viewKind: ContextualHelpViewKind;
  open?: boolean;
}> {
  const uiDir = join(repoRoot, 'apps', 'desktop', 'src', 'renderer', 'ui');
  const req = createRequire(import.meta.url);
  const cache = new Map<string, Record<string, unknown>>();

  const compileLocalModule = (filePath: string): Record<string, unknown> => {
    const normalized = resolve(filePath);
    const cached = cache.get(normalized);
    if (cached) return cached;
    const { code } = transformSync(readFileSync(normalized, 'utf8'), {
      loader: normalized.endsWith('.tsx') ? 'tsx' : 'ts',
      format: 'cjs',
      jsx: 'automatic',
    });
    const mod = { exports: {} as Record<string, unknown> };
    const localRequire = (specifier: string) => {
      if (specifier.startsWith('.')) {
        return compileLocalModule(resolve(dirname(normalized), specifier));
      }
      return req(specifier);
    };
    const evaluate = new Function('module', 'exports', 'require', code);
    evaluate(mod, mod.exports, localRequire);
    cache.set(normalized, mod.exports);
    return mod.exports;
  };

  const loaded = compileLocalModule(join(uiDir, 'contextual-help.tsx'));
  return loaded.ContextualHelpControl as ComponentType<{
    viewKind: ContextualHelpViewKind;
    open?: boolean;
  }>;
}

test('X-10 manual provides all 9 Spanish walkthrough guides with working links and honest scope disclosures', () => {
  const actualFiles = readdirSync(manualDir).sort();
  for (const guideFile of EXPECTED_GUIDES) {
    assert.ok(actualFiles.includes(guideFile), `Missing manual guide: ${guideFile}`);
    const fullPath = join(manualDir, guideFile);
    const content = readFileSync(fullPath, 'utf8');
    assert.ok(content.trim().length > 400, `Guide ${guideFile} should be substantive`);
    assert.match(content, /^#\s+\d+\./m, `Guide ${guideFile} should start with a numbered H1 heading`);
    assert.match(
      content,
      /##\s+Alcance actual y funciones parciales o pendientes/,
      `Guide ${guideFile} must disclose partial/pending features`,
    );

    const links = extractRelativeMarkdownLinks(content);
    assert.ok(links.includes('README.md'), `Guide ${guideFile} should link back to README.md`);
    for (const rel of links) {
      const target = resolve(dirname(fullPath), rel);
      assert.ok(existsSync(target), `Broken relative link "${rel}" inside ${guideFile}`);
    }
  }

  const readmePath = join(manualDir, 'README.md');
  const readmeContent = readFileSync(readmePath, 'utf8');
  const readmeLinks = extractRelativeMarkdownLinks(readmeContent);
  assert.ok(readmeLinks.length >= EXPECTED_GUIDES.length, 'README.md must link to all 9 guides');
  for (const guideFile of EXPECTED_GUIDES) {
    assert.ok(readmeLinks.includes(guideFile), `README.md missing link to ${guideFile}`);
  }
  for (const rel of readmeLinks) {
    const target = resolve(manualDir, rel);
    assert.ok(existsSync(target), `Broken relative link "${rel}" inside docs/manual/README.md`);
  }
});

test('X-10 manual and contextual help contain zero local paths, usernames, or credential patterns', () => {
  const windowsUsersPath = new RegExp(String.raw`[A-Za-z]:\\Users\\`, 'i');
  const posixUsersPath = new RegExp(String.raw`/(?:Users|home)/[A-Za-z0-9._-]+`, 'i');
  const localAppDataUserPath = new RegExp(String.raw`AppData[\\/](?:Local|Roaming)[\\/].*nvidia_api_key`, 'i');
  const secretTokenPattern = /(?:sk-[A-Za-z0-9]{20,}|nvapi-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,})/;

  const filesToScan = [
    join(manualDir, 'README.md'),
    ...EXPECTED_GUIDES.map(file => join(manualDir, file)),
    join(repoRoot, 'apps', 'desktop', 'src', 'renderer', 'ui', 'contextual-help-content.ts'),
    join(repoRoot, 'apps', 'desktop', 'src', 'renderer', 'ui', 'contextual-help.tsx'),
  ];

  for (const filePath of filesToScan) {
    const text = readFileSync(filePath, 'utf8');
    assert.equal(windowsUsersPath.test(text), false, `Windows user path found in ${filePath}`);
    assert.equal(posixUsersPath.test(text), false, `POSIX user path found in ${filePath}`);
    assert.equal(localAppDataUserPath.test(text), false, `Credential file reference found in ${filePath}`);
    assert.equal(secretTokenPattern.test(text), false, `Secret token pattern found in ${filePath}`);
  }
});

test('X-10 contextual help covers all main desktop views and renders accessible toggle and drawer markup', () => {
  assert.equal(MANUAL_GUIDES.length, 9);
  for (const [index, guide] of MANUAL_GUIDES.entries()) {
    assert.equal(guide.filename, EXPECTED_GUIDES[index]);
    assert.ok(existsSync(join(repoRoot, guide.relativePath)), `Missing guide on disk: ${guide.relativePath}`);
  }

  for (const viewKind of EXPECTED_VIEWS) {
    const section = CONTEXTUAL_HELP_SECTIONS[viewKind];
    assert.ok(section, `Missing contextual help section for ${viewKind}`);
    assert.equal(section.view, viewKind);
    assert.ok(section.title.trim().length > 0, `Empty title for ${viewKind}`);
    assert.ok(section.summary.trim().length > 0, `Empty summary for ${viewKind}`);
    assert.ok(section.steps.length >= 3, `Expected at least 3 steps for ${viewKind}`);
    assert.ok(section.limitations.trim().length > 0, `Empty limitations disclosure for ${viewKind}`);
    assert.ok(section.guideIds.length >= 1, `Expected at least 1 guide reference for ${viewKind}`);
    const guides = getGuidesForSection(section);
    assert.equal(guides.length, section.guideIds.length, `Unresolved guideIds in ${viewKind}`);
    assert.deepEqual(getContextualHelpForView(viewKind), section);
  }

  const ContextualHelpControl = loadContextualHelpComponent();
  const closedHtml = renderToStaticMarkup(createElement(ContextualHelpControl, { viewKind: 'home', open: false }));
  assert.match(closedHtml, /data-testid="contextual-help-toggle"/);
  assert.match(closedHtml, /aria-expanded="false"/);
  assert.match(closedHtml, /aria-controls="contextual-help-drawer"/);
  assert.equal(closedHtml.includes('data-testid="contextual-help-drawer"'), false);

  const openHtml = renderToStaticMarkup(createElement(ContextualHelpControl, { viewKind: 'forge', open: true }));
  assert.match(openHtml, /aria-expanded="true"/);
  assert.match(openHtml, /data-testid="contextual-help-drawer"/);
  assert.match(openHtml, /data-testid="contextual-help-close"/);
  assert.match(openHtml, /FORJA · Taller de capacidades/);
  assert.match(openHtml, /docs\/manual\/07-capacidades-en-forja\.md/);

  const mainTsx = readFileSync(join(repoRoot, 'apps', 'desktop', 'src', 'renderer', 'main.tsx'), 'utf8');
  assert.match(mainTsx, /<ContextualHelpControl\s+viewKind=\{view\.kind\}\s*\/>/);

  const guide09 = readFileSync(join(manualDir, '09-vigilar-avisos-y-apagado.md'), 'utf8');
  assert.match(guide09, /Configuración\s*→\s*Integraciones\s*→\s*Apagado automático con drenaje/);
  assert.match(CONTEXTUAL_HELP_SECTIONS.preferences.steps.join('\n'), /Integraciones.*Apagado automático con drenaje/);
});
