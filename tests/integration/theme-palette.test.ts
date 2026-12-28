import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { THEME_PALETTES, THEME_RADII } from '../../packages/contracts/src/theme-palette.ts';
import { computeWcagContrastRatio } from '../../packages/contracts/src/visual-studio.ts';

test('v8 palette satisfies WCAG 2.2 AA contrast across all surfaces and omits pure #fff in light theme', () => {
  for (const [key, value] of Object.entries(THEME_PALETTES.light)) {
    if (typeof value === 'string' && value.startsWith('#')) {
      assert.notEqual(value.toLowerCase(), '#fff', `light.${key} must not be pure #fff`);
      assert.notEqual(value.toLowerCase(), '#ffffff', `light.${key} must not be pure #ffffff`);
    }
  }

  for (const mode of ['light', 'dark'] as const) {
    const p = THEME_PALETTES[mode];
    for (const surface of [p.chrome, p.canvas, p.surface, p.raised, p.banner]) {
      assert.ok(computeWcagContrastRatio(p.text, surface).ratio >= 4.5, `${mode} text vs ${surface}`);
      assert.ok(computeWcagContrastRatio(p.muted, surface).ratio >= 4.5, `${mode} muted vs ${surface}`);
      assert.ok(computeWcagContrastRatio(p.accent, surface).ratio >= 4.5, `${mode} accent vs ${surface}`);
      assert.ok(computeWcagContrastRatio(p.control, surface).ratio >= 3.0, `${mode} control vs ${surface}`);
    }
    assert.ok(computeWcagContrastRatio(p.onAccent, p.accent).ratio >= 4.5, `${mode} onAccent vs accent`);
    assert.ok(computeWcagContrastRatio(p.success, p.successBg).ratio >= 4.5, `${mode} success vs successBg`);
    assert.ok(computeWcagContrastRatio(p.warning, p.warningBg).ratio >= 4.5, `${mode} warning vs warningBg`);
    assert.ok(computeWcagContrastRatio(p.danger, p.dangerBg).ratio >= 4.5, `${mode} danger vs dangerBg`);
    assert.ok(computeWcagContrastRatio(p.info, p.infoBg).ratio >= 4.5, `${mode} info vs infoBg`);
  }
});

test('tokens.css matches THEME_PALETTES and satellite CSS avoids hardcoded colors and system colors', () => {
  const tokensCss = readFileSync(new URL('../../apps/desktop/src/renderer/ui/tokens.css', import.meta.url), 'utf8');
  for (const [role, radius] of Object.entries(THEME_RADII)) {
    assert.ok(tokensCss.includes(`--radius-${role}: ${radius};`), `Desktop and secondary windows must share the ${role} radius`);
  }
  for (const mode of ['light', 'dark'] as const) {
    const p = THEME_PALETTES[mode];
    for (const hex of [p.chrome, p.canvas, p.surface, p.raised, p.codeBg, p.banner, p.text, p.muted, p.line, p.control, p.accent, p.onAccent, p.success, p.warning, p.danger, p.info]) {
      assert.ok(tokensCss.toLowerCase().includes(hex.toLowerCase()), `tokens.css missing ${mode} ${hex}`);
    }
  }

  const forgeCss = readFileSync(new URL('../../apps/desktop/src/renderer/forge-workspace.css', import.meta.url), 'utf8');
  assert.doesNotMatch(forgeCss, /(?<!var\(--)\b(?:Canvas|Highlight|currentColor)\b/);
  assert.doesNotMatch(forgeCss, /#[0-9a-f]{3,8}\b/i);

  const screenCss = readFileSync(new URL('../../apps/desktop/src/renderer/screen-control.css', import.meta.url), 'utf8');
  assert.doesNotMatch(screenCss, /#[0-9a-f]{3,8}\b/i);

  const styleCss = readFileSync(new URL('../../apps/desktop/src/renderer/style.css', import.meta.url), 'utf8');
  assert.doesNotMatch(styleCss, /#20221f|\.primary:hover[^{]*\{[^}]*text-decoration:\s*underline/i);
});

test('v8 brand SVG and compressed welcome.webp asset meet requirements', () => {
  const wordmark = readFileSync(new URL('../../design/forja-wordmark.svg', import.meta.url), 'utf8');
  assert.ok(wordmark.includes('stroke="currentColor"'));
  assert.ok(!wordmark.includes('#f1e6d4'));

  const welcomeStat = statSync(new URL('../../apps/desktop/src/renderer/visual/welcome.webp', import.meta.url));
  assert.ok(welcomeStat.size > 0 && welcomeStat.size <= 80 * 1024, `welcome.webp size=${welcomeStat.size}`);
});

test('Los acentos de FORJA y LIENZO conservan contraste en controles y superficies de ambos temas', () => {
  const tokens = readFileSync(new URL('../../apps/desktop/src/renderer/ui/tokens.css', import.meta.url), 'utf8');
  for (const theme of ['light', 'dark'] as const) {
    const block = tokens.split('[data-theme="' + theme + '"] {')[1]!.split('}')[0]!;
    const value = (key: string) => block.split('--' + key + ':')[1]!.split(';')[0]!.trim();
    const p = THEME_PALETTES[theme];
    for (const key of ['forge-mark', 'lienzo-mark']) {
      const accent = value(key);
      for (const background of [p.chrome, p.canvas, p.surface, p.raised, p.banner, value('module-ink')]) {
        assert.ok(computeWcagContrastRatio(accent, background).ratio >= 4.5, theme + ' ' + key + ' / ' + background);
      }
      const red = parseInt(accent.slice(1, 3), 16);
      const blue = parseInt(accent.slice(5, 7), 16);
      assert.ok(key === 'forge-mark' ? red > blue : blue > red);
    }
  }
});
