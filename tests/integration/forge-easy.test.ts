import assert from 'node:assert/strict';
import test from 'node:test';
import type { ForgeCapabilityRecord } from '../../packages/contracts/src/forge.ts';
import type { LocalExtension } from '../../packages/contracts/src/local-extensions.ts';
import type { OrganizationEntity } from '../../packages/contracts/src/organization.ts';
import { installSkill, missingStep, type SkillApi } from '../../apps/desktop/src/renderer/studios/forge/forge-skill.ts';
import { forgeTarget } from '../../apps/desktop/src/renderer/studio-chat-targets.ts';

const draft = { name: 'Resumen de reunión', description: 'Saca acuerdos de unas notas.', instructions: 'Enumera los acuerdos.' };
const entity = (id: string, nativeId: string, extra: Partial<OrganizationEntity> = {}) => ({
  id, kind: 'project', name: id, source: { provider: 'acp-v1', kind: 'project', nativeId }, ...extra,
}) as OrganizationEntity;

function library(entities = [entity('ent-1', 'acp-1')]) {
  const calls: unknown[][] = [];
  let rows: LocalExtension[] = [];
  const failing = { enable: false, hidden: false };
  const api: SkillApi = {
    organization: { snapshot: async () => ({ entities, relations: [] }) as never },
    localExtensions: {
      list: async () => rows,
      create: async input => {
        calls.push(['create', input]);
        rows = [{ id: 'nueva', enabled: false, revision: 3, scope: input.scope } as LocalExtension];
        return { id: 'nueva', items: rows };
      },
      manage: async input => {
        calls.push(['manage', input]);
        if (failing.enable) throw new Error('La revisión se canceló.');
        rows = rows.map(row => ({ ...row, enabled: true, revision: row.revision + 1 }));
        return rows;
      },
    },
    extensions: { commands: async projectId => {
      calls.push(['commands', projectId]);
      return failing.hidden ? [] : [{ id: 'plugin:nueva', command: 'otra' }, { id: 'skill:nueva', command: 'resumen-de-reunion-2' }] as never;
    } },
  };
  return { api, calls, failing };
}

test('Crear una herramienta la guarda y la activa solo en su proyecto, y devuelve su comando real', async () => {
  const { api, calls } = library([entity('vieja', 'acp-1', { archivedAt: '2026-01-01' }), entity('otra', 'acp-2'), entity('ent-1', 'acp-1')]);
  const saved: string[] = [];
  assert.equal(await installSkill(api, 'acp-1', draft, '', id => saved.push(id)), 'resumen-de-reunion-2');
  assert.deepEqual(saved, ['nueva']);
  assert.deepEqual(calls, [
    ['create', { kind: 'skill', ...draft, scope: { mode: 'selected', organizationIds: [], projectIds: ['ent-1'] } }],
    // Sin alcance: cambiarlo aquí pediría otra revisión.
    ['manage', { action: 'enable', items: [{ id: 'nueva', revision: 3 }] }],
    ['commands', 'acp-1'],
  ]);
});

test('Si la activación se cancela, repetirla no crea la herramienta otra vez', async () => {
  const { api, calls, failing } = library();
  failing.enable = true;
  let saved = '';
  await assert.rejects(installSkill(api, 'acp-1', draft, saved, id => { saved = id; }), /se canceló/);
  assert.equal(saved, 'nueva');
  failing.enable = false;
  assert.equal(await installSkill(api, 'acp-1', draft, saved, () => assert.fail('No debe crearla de nuevo')), 'resumen-de-reunion-2');
  assert.equal(calls.filter(([name]) => name === 'create').length, 1);
});

test('Un proyecto que no está en Organización no instala nada, y una herramienta sin comando se avisa', async () => {
  const missing = library([]);
  await assert.rejects(installSkill(missing.api, 'acp-1', draft, '', () => {}), /proyecto/);
  assert.deepEqual(missing.calls, []);
  const hidden = library();
  hidden.failing.hidden = true;
  await assert.rejects(installSkill(hidden.api, 'acp-1', draft, '', () => {}), /chat/);
});

test('PDF e imágenes dicen qué falta con las mismas condiciones que aplica FORJA al ejecutar', () => {
  const ready = { status: 'active', sourceKind: 'built-in-forge', activeVersion: '1.0.0', packageSha256: 'a',
    lastSandbox: { passed: true, version: '1.0.0', packageSha256: 'a' }, approval: { version: '1.0.0', packageSha256: 'a' } };
  const step = (patch: object) => missingStep({ ...ready, ...patch } as ForgeCapabilityRecord);
  assert.equal(step({}), null);
  assert.equal(step({ status: 'draft', lastSandbox: undefined, approval: undefined }), 'test');
  assert.equal(step({ status: 'sandbox-failed', lastSandbox: { passed: false, version: '1.0.0', packageSha256: 'a' } }), 'test');
  assert.equal(step({ status: 'sandbox-passed', approval: undefined }), 'approve');
  assert.equal(step({ packageSha256: 'b' }), 'test');
  assert.equal(step({ approval: { version: '0.9.0', packageSha256: 'a' } }), 'test');
  assert.equal(step({ status: 'disabled' }), 'test');
  assert.equal(step({ sourceKind: 'imported-untrusted' }), 'blocked');
});

test('El chat de FORJA lleva la necesidad como dato, prepara la petición y solo rellena los campos de la ficha', async () => {
  let applied: Record<string, string> = {};
  const fields = { Nombre: '', Instrucciones: '' };
  const target = forgeTarget({ projectId: 'p', title: 'Nueva herramienta', fields, need: 'Resumir "reuniones"',
    apply: changes => { applied = changes; } });
  assert.deepEqual(JSON.parse(target.context), { ficha: 'Nueva herramienta', necesidad: 'Resumir "reuniones"', editables: fields });
  assert.ok(target.initialPrompt);
  assert.doesNotMatch(target.initialPrompt!, /reuniones/);
  assert.notEqual(target.stamp, forgeTarget({ projectId: 'p', title: 'Nueva herramienta', fields, need: 'Otra cosa', apply() {} }).stamp);
  await target.propose('{"changes":{"Nombre":"Resumen"}}').apply();
  assert.deepEqual(applied, { Nombre: 'Resumen' });
  assert.throws(() => target.propose('{"changes":{"necesidad":"otra"}}'));
  const plain = forgeTarget({ projectId: 'p', title: 'Compositor PDF', fields, apply() {} });
  assert.equal(plain.initialPrompt, undefined);
  assert.deepEqual(JSON.parse(plain.context), { ficha: 'Compositor PDF', editables: fields });
});
