import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  BASE_TEAM_TEMPLATE,
  BASE_TEAM_TEMPLATE_ID,
  TEAM_LIMITS,
  validateTeamTemplate,
  type SaveTeamTemplateInput,
  type TeamTemplate,
  type TeamTemplateRef,
  type TeamTemplatesApi,
  type TeamTemplatesSnapshot,
} from '../../contracts/src/api-workers.ts';
import { assertPlainDirectory, assertPlainFile, maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { readBoundedFileByFd } from './security-primitives.ts';

interface PersistedTemplates { version: 1; defaultTemplateId: string; templates: TeamTemplate[] }
/**
 * Estado leído. `retained` son las entradas del archivo que hoy no validan: no se muestran ni se
 * ejecutan, pero se vuelven a escribir tal cual para que un cambio de reglas no las borre para siempre.
 */
interface LoadedTemplates extends PersistedTemplates { retained: unknown[]; retainedDefaultId: string | null }

export class TeamTemplateService implements TeamTemplatesApi {
  private readonly dir: string;
  private readonly statePath: string;

  readonly dataRoot: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, now: () => Date = () => new Date()) {
    this.dataRoot = dataRoot;
    this.now = now;
    this.dir = join(dataRoot, 'team-templates');
    this.statePath = join(this.dir, 'templates-v1.json');
  }

  private load(): LoadedTemplates {
    assertPlainDirectory(this.dataRoot);
    if (!existsSync(this.dir)) mkdirSync(this.dir);
    assertPlainDirectory(this.dir);
    assertPlainFile(this.statePath);
    if (!existsSync(this.statePath)) {
      return { version: 1, defaultTemplateId: BASE_TEAM_TEMPLATE_ID, templates: [], retained: [], retainedDefaultId: null };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.dataRoot }).toString('utf8')) as Partial<PersistedTemplates>;
    if (parsed?.version !== 1 || !Array.isArray(parsed.templates)) throw new Error('[team-templates:incompatible] El registro de plantillas guardado es incompatible.');
    // Una plantilla que dejó de ser válida (p. ej. por un cambio de reglas) se descarta al leer, nunca se ejecuta.
    // Se aparta de la lista utilizable, pero sigue en el archivo: guardar otra plantilla no debe eliminarla.
    const usable = (t: TeamTemplate) => !t?.builtin && validateTeamTemplate(t).length === 0;
    const templates = parsed.templates.filter(usable);
    const retained: unknown[] = parsed.templates.filter(t => !usable(t) && t !== null && typeof t === 'object' && !Array.isArray(t));
    const hasDefault = templates.some(t => t.id === parsed.defaultTemplateId);
    const defaultTemplateId = hasDefault ? parsed.defaultTemplateId! : BASE_TEAM_TEMPLATE_ID;
    const retainedDefaultId = !hasDefault && typeof parsed.defaultTemplateId === 'string' &&
      retained.some(t => (t as { id?: unknown }).id === parsed.defaultTemplateId) ? parsed.defaultTemplateId : null;
    return { version: 1, defaultTemplateId, templates, retained, retainedDefaultId };
  }

  /** Escribe las plantillas utilizables seguidas de las apartadas, y conserva la predeterminada apartada si nadie eligió otra. */
  private write(state: LoadedTemplates) {
    const file: PersistedTemplates = {
      version: 1,
      defaultTemplateId: state.retainedDefaultId ?? state.defaultTemplateId,
      templates: [...state.templates, ...(state.retained as TeamTemplate[])],
    };
    writeProjectState(this.statePath, file);
  }

  private snapshot(state: PersistedTemplates): TeamTemplatesSnapshot {
    return { templates: [structuredClone(BASE_TEAM_TEMPLATE), ...structuredClone(state.templates)], defaultTemplateId: state.defaultTemplateId };
  }

  async getSnapshot() { return this.snapshot(this.load()); }

  /** Plantilla por id, o la predeterminada. Devuelve una copia. */
  resolve(id?: string | null): TeamTemplate {
    const state = this.load();
    const wanted = id ?? state.defaultTemplateId;
    if (wanted === BASE_TEAM_TEMPLATE_ID) return structuredClone(BASE_TEAM_TEMPLATE);
    const found = state.templates.find(t => t.id === wanted);
    if (!found) throw new Error('[team:template-not-found] La plantilla de equipo no existe.');
    return structuredClone(found);
  }

  async save(input: SaveTeamTemplateInput) {
    const state = this.load();
    const raw = input?.template;
    if (!raw || typeof raw !== 'object') throw new Error('[team-templates:invalid-input] Plantilla inválida.');
    if (raw.id === BASE_TEAM_TEMPLATE_ID || String(raw.id).startsWith('builtin-')) {
      throw new Error('[team-templates:builtin] «Equipo base» no se edita; duplícala para personalizarla.');
    }
    const existing = state.templates.find(t => t.id === raw.id);
    if (existing && raw.revision !== existing.revision) throw new Error('[team-templates:stale-revision] La plantilla cambió en otra ventana. Vuelve a abrirla.');
    if (!existing && state.templates.length >= TEAM_LIMITS.maxTemplates) throw new Error(`[team-templates:limit] Hasta ${TEAM_LIMITS.maxTemplates} plantillas.`);
    // Un id que ya usa una plantilla apartada no se reutiliza: evitaría dos entradas con el mismo id en el archivo.
    const idTaken = state.retained.some(t => (t as { id?: unknown }).id === raw.id);
    const id = existing ? existing.id : (/^tpl-[0-9a-f]{12}$/.test(String(raw.id)) && !idTaken ? String(raw.id) : 'tpl-' + randomBytes(6).toString('hex'));
    const template: TeamTemplate = {
      schemaVersion: 1,
      id,
      name: raw.name,
      builtin: false,
      levels: raw.levels,
      verifier: raw.verifier,
      secondOpinion: raw.secondOpinion ?? null,
      runTokenCap: raw.runTokenCap ?? null,
      revision: (existing?.revision ?? 0) + 1,
      updatedAt: this.now().toISOString(),
    };
    // schemaVersion, builtin y updatedAt los fija el servicio; se ignoran si el renderer devuelve la plantilla completa.
    const unknownKeys = Object.keys(raw).filter(k => !['id', 'name', 'levels', 'verifier', 'secondOpinion', 'runTokenCap', 'revision', 'schemaVersion', 'builtin', 'updatedAt'].includes(k));
    if (unknownKeys.length) throw new Error('[team-templates:invalid-input] Campos no admitidos en la plantilla.');
    const errors = validateTeamTemplate(template);
    if (errors.length) throw new Error('[team-templates:invalid-template] ' + errors.join(' '));
    state.templates = existing ? state.templates.map(t => t.id === id ? template : t) : [...state.templates, template];
    this.write(state);
    return this.snapshot(state);
  }

  async remove(input: TeamTemplateRef) {
    const state = this.load();
    if (input?.id === BASE_TEAM_TEMPLATE_ID) throw new Error('[team-templates:builtin] «Equipo base» no se puede borrar.');
    if (!state.templates.some(t => t.id === input?.id)) throw new Error('[team-templates:not-found] Plantilla no encontrada.');
    state.templates = state.templates.filter(t => t.id !== input.id);
    if (state.defaultTemplateId === input.id) state.defaultTemplateId = BASE_TEAM_TEMPLATE_ID;
    this.write(state);
    return this.snapshot(state);
  }

  async setDefault(input: TeamTemplateRef) {
    const state = this.load();
    if (input?.id !== BASE_TEAM_TEMPLATE_ID && !state.templates.some(t => t.id === input?.id)) {
      throw new Error('[team-templates:not-found] Plantilla no encontrada.');
    }
    state.defaultTemplateId = input.id;
    state.retainedDefaultId = null;
    this.write(state);
    return this.snapshot(state);
  }

  async duplicate(input: TeamTemplateRef) {
    const source = this.resolve(input?.id);
    const copy = structuredClone(source);
    return this.save({ template: {
      id: 'tpl-' + randomBytes(6).toString('hex'),
      name: (source.name + ' (copia)').slice(0, 80),
      levels: copy.levels, verifier: copy.verifier, secondOpinion: copy.secondOpinion, runTokenCap: copy.runTokenCap,
    } });
  }
}
