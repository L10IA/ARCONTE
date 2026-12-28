import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConversationForm, conversationForms, validateFormAnswers, formatFormAnswer } from '../../packages/contracts/src/conversation-form.ts';

const form = { version: 1, id: 'review', title: 'Definir entrega', fields: [
  { id: 'features', type: 'multiple', label: 'Prioridades', required: true, options: [{ id: 'code', label: 'Código' }, { id: 'markdown', label: 'Markdown' }] },
  { id: 'date', type: 'date', label: 'Fecha' }, { id: 'name', type: 'text', label: 'Nombre', required: true },
] };
test('form schema rejects unknown versions, types, duplicate IDs and unbounded inputs', () => {
  assert.ok(parseConversationForm(JSON.stringify(form)));
  for (const invalid of [{ ...form, version: 2 }, { ...form, fields: [form.fields[0], form.fields[0]] },
    { ...form, fields: [{ ...form.fields[0], type: 'html' }] }, { ...form, id: '__proto__' },
    { ...form, fields: Array(13).fill(form.fields[0]) }, { ...form, fields: [{ ...form.fields[0], options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }] }]) assert.equal(parseConversationForm(JSON.stringify(invalid)), null);
  assert.equal(parseConversationForm('x'.repeat(24001)), null);
  assert.equal(parseConversationForm('{'), null);
  for (const fieldId of ['toString', 'valueOf', 'hasOwnProperty']) assert.equal(parseConversationForm(JSON.stringify({ ...form, fields: [{ ...form.fields[2], id: fieldId }] })), null);
});
test('Markdown parsing uses fences and does not interpret JSON embedded in code examples', () => {
  const source = JSON.stringify(form);
  assert.equal(conversationForms('```arconte-form\n' + source + '\n```').length, 1);
  assert.equal(conversationForms('~~~arconte-form\n' + source + '\n~~~').length, 1);
  assert.equal(conversationForms('````text\n```arconte-form\n' + source + '\n```\n````').length, 0);
  assert.equal(conversationForms(source).length, 0);
  assert.equal(conversationForms(('```arconte-form\n' + source + '\n```\n').repeat(2)).length, 0);
});
test('answers validate real options, dates, types, required fields and unknown keys', () => {
  const schema = parseConversationForm(JSON.stringify(form))!;
  const invalid = validateFormAnswers(schema, { values: { features: ['invented'], name: '', date: '2026-02-30', unknown: 'value' }, comment: '' });
  assert.deepEqual(Object.keys(invalid.errors).sort(), ['_form', 'date', 'features', 'name']);
  const valid = validateFormAnswers(schema, { values: { features: ['code', 'markdown'], name: '<script>literal</script>', date: '2026-11-17' }, comment: 'Mi comentario' });
  assert.deepEqual(valid.errors, {});
  assert.match(formatFormAnswer(schema, valid.answers), /Código/);
  assert.match(formatFormAnswer(schema, valid.answers), /<script>literal/);
  assert.ok(validateFormAnswers(schema, { values: { features: ['code', 'code'], name: 'Proyecto' }, comment: '' }).errors.features);
});
test('free text can replace a choice only when offered, never other mandatory fields', () => {
  const schema = parseConversationForm(JSON.stringify({ ...form, allowFreeText: true }))!;
  const result = validateFormAnswers(schema, { values: {}, comment: 'Prefiero otro enfoque' });
  assert.equal(result.errors.features, undefined);
  assert.equal(result.errors.name, 'Completa este campo.');
});
