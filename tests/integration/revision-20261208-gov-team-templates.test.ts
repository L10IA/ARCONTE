import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BASE_TEAM_TEMPLATE_ID, validateTeamTemplate, type MemberRef, type TeamTemplate } from '../../packages/contracts/src/api-workers.ts';
import { TeamTemplateService } from '../../packages/core/src/team-template-service.ts';

const cli = (agentId: 'claude-code' | 'codex' | 'antigravity', model: string): MemberRef => ({ kind: 'cli-agent', agentId, model });
const seat = (id: string, member: MemberRef) =>
  ({ id, label: id, member, fallback: [], access: 'read-only' as const, budget: { maxOutputTokens: 4096, maxCalls: 4, maxConcurrent: 2 } });

function template(id: string, name: string): TeamTemplate {
  return {
    schemaVersion: 1, id, name, builtin: false, revision: 1, updatedAt: '2026-12-08T00:00:00.000Z',
    levels: [
      { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
      { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('linea-a', cli('codex', 'gpt-6.2-astra')), seat('linea-b', cli('claude-code', 'claude-opus-5-5'))] },
    ],
    verifier: seat('verificador', cli('antigravity', 'gemini-4-neon-high')), secondOpinion: null, runTokenCap: null,
  };
}

test('revisión 2026-12-08 · una plantilla que deja de validar no se borra del archivo al guardar otra', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-templates-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot);
  const statePath = join(dataRoot, 'team-templates', 'templates-v1.json');
  const service = new TeamTemplateService(dataRoot);
  const readFile = () => JSON.parse(readFileSync(statePath, 'utf8')) as { defaultTemplateId: string; templates: TeamTemplate[] };

  assert.deepEqual(validateTeamTemplate(template('tpl-aaaaaaaaaaaa', 'Uno')), []);
  await service.save({ template: template('tpl-aaaaaaaaaaaa', 'Uno') });
  await service.save({ template: template('tpl-bbbbbbbbbbbb', 'Dos') });
  await service.setDefault({ id: 'tpl-bbbbbbbbbbbb' });

  // Simula un cambio de reglas: «Dos» deja de validar tal como está guardada.
  const stored = readFile();
  const validLevels = stored.templates.find(tpl => tpl.id === 'tpl-bbbbbbbbbbbb')!.levels;
  stored.templates.find(tpl => tpl.id === 'tpl-bbbbbbbbbbbb')!.levels = [];
  writeFileSync(statePath, JSON.stringify(stored), 'utf8');

  // No se ofrece ni se ejecuta, y la predeterminada cae a la base.
  const hidden = await service.getSnapshot();
  assert.deepEqual(hidden.templates.map(tpl => tpl.id), [BASE_TEAM_TEMPLATE_ID, 'tpl-aaaaaaaaaaaa']);
  assert.ok(!hidden.templates.some(tpl => tpl.id === 'tpl-bbbbbbbbbbbb'));
  assert.equal(hidden.defaultTemplateId, BASE_TEAM_TEMPLATE_ID);
  assert.throws(() => service.resolve('tpl-bbbbbbbbbbbb'), /template-not-found/);

  // Guardar, duplicar y borrar otras plantillas no elimina la apartada.
  const afterSave = await service.save({ template: template('tpl-cccccccccccc', 'Tres') });
  assert.ok(!afterSave.templates.some(tpl => tpl.id === 'tpl-bbbbbbbbbbbb'));
  await service.duplicate({ id: 'tpl-aaaaaaaaaaaa' });
  await service.remove({ id: 'tpl-cccccccccccc' });
  const kept = readFile();
  assert.ok(kept.templates.some(tpl => tpl.id === 'tpl-bbbbbbbbbbbb' && tpl.name === 'Dos'), 'la plantilla apartada sigue en el archivo');
  assert.equal(kept.defaultTemplateId, 'tpl-bbbbbbbbbbbb', 'su marca de predeterminada también se conserva');

  // Un id ya usado por una plantilla apartada no se reutiliza.
  const collided = await service.save({ template: template('tpl-bbbbbbbbbbbb', 'Otra con el mismo id') });
  const fresh = collided.templates.find(tpl => tpl.name === 'Otra con el mismo id')!;
  assert.notEqual(fresh.id, 'tpl-bbbbbbbbbbbb');
  assert.equal(readFile().templates.filter(tpl => tpl.id === 'tpl-bbbbbbbbbbbb').length, 1);

  // Cuando vuelve a validar, reaparece con su contenido y como predeterminada.
  const repaired = readFile();
  repaired.templates.find(tpl => tpl.id === 'tpl-bbbbbbbbbbbb')!.levels = validLevels;
  writeFileSync(statePath, JSON.stringify(repaired), 'utf8');
  const back = await service.getSnapshot();
  assert.ok(back.templates.some(tpl => tpl.id === 'tpl-bbbbbbbbbbbb' && tpl.name === 'Dos'));
  assert.equal(back.defaultTemplateId, 'tpl-bbbbbbbbbbbb');

  // Elegir otra predeterminada mientras está apartada sí sustituye la marca.
  repaired.templates.find(tpl => tpl.id === 'tpl-bbbbbbbbbbbb')!.levels = [];
  writeFileSync(statePath, JSON.stringify(repaired), 'utf8');
  await service.setDefault({ id: 'tpl-aaaaaaaaaaaa' });
  assert.equal(readFile().defaultTemplateId, 'tpl-aaaaaaaaaaaa');
  assert.ok(readFile().templates.some(tpl => tpl.id === 'tpl-bbbbbbbbbbbb'));
});
