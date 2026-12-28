import assert from 'node:assert/strict';
import test from 'node:test';
import { classifySpdxExpression, isCopyleftLicense } from '../../packages/core/src/license-analyzer.ts';

test('revisión 20261208 · una cadena de licencia libre que nombra una licencia copyleft se clasifica como copyleft', () => {
  const copyleft: readonly string[] = [
    'GPL 3.0',
    'GNU GPLv3',
    'AGPL 3',
    'GPL-2.0, MIT',
    'GPL, MIT',
    'MIT, LGPL-2.1',
    'GNU LGPL 2.1 or later',
    '(GPL-3.0-only',
    'MPL 2.0',
    '"GPL-3.0"; revisar',
  ];
  for (const license of copyleft) {
    assert.equal(classifySpdxExpression(license), 'copyleft', license);
    assert.equal(isCopyleftLicense(license), true, license);
  }
});

test('revisión 20261208 · las expresiones SPDX válidas y las cadenas sin copyleft conservan su clase', () => {
  const expected: ReadonlyArray<readonly [string, string]> = [
    ['MIT', 'permissive'],
    ['MIT OR GPL-3.0-only', 'permissive'],
    ['GPL-3.0-only AND (MIT OR Apache-2.0)', 'copyleft'],
    ['GPLv3', 'copyleft'],
    ['Apache-2.0 WITH LLVM-exception', 'permissive'],
    ['BSD-3-Clause AND MIT', 'permissive'],
    ['Apache 2.0', 'unknown'],
    ['BSD 3 Clause', 'unknown'],
    ['Custom License v1', 'unknown'],
    ['MIT, Apache-2.0', 'unknown'],
    ['PROPRIETARY', 'proprietary-or-restricted'],
    ['SEE LICENSE IN LICENSE.txt', 'proprietary-or-restricted'],
    ['', 'missing'],
    ['UNLICENSED', 'missing'],
  ];
  for (const [license, classification] of expected) {
    assert.equal(classifySpdxExpression(license), classification, license);
  }
  for (const license of ['Apache 2.0', 'Custom License v1', 'MIT, Apache-2.0', 'Eclipse-like terms', 'Complex License']) {
    assert.equal(isCopyleftLicense(license), false, license);
  }
});
