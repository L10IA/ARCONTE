import type { Lienzo11Reply } from '../../contracts/src/lienzo-11.ts';
import { answerDesign11, type DesignWorld } from './lienzo-11-agent.ts';
import { writeUnited, type StudioSource, type Work11 } from './lienzo-11-document.ts';
import type { FreeDoc } from './lienzo-11-free.ts';
import { diff11, merge11, pagesOf11, same, touched11, type Author11, type Change11 } from './lienzo-11-live.ts';

/** Lo que el estudio abierto hace cuando un agente trabaja en el mismo diseño que la persona. */

/** El diseño tal como lo tiene delante la persona, con la pantalla y la pieza que eligió. */
export interface Shot11 extends Work11 { page: string; pick?: string }
/** El diseño y los pasos que la persona puede deshacer y rehacer, del más cercano al más lejano. */
export interface Story11 { shot: Shot11; past: Shot11[]; future: Shot11[] }

/** La persona sigue en su pantalla y con su pieza, si todavía existen. */
function placed(shot: Shot11, work: Work11): Shot11 {
  const { pages, start } = work.doc, page = pages.find(item => item.id === shot.page) ?? pages.find(item => item.id === start)!;
  return { ...work, page: page.id, ...(page.layers.some(layer => layer.id === shot.pick) && { pick: shot.pick }) };
}

/**
 * Pone en el diseño, y en cada paso del historial de la persona, lo que hizo otro. Así Deshacer y Rehacer siguen
 * moviendo solo lo de ella. Un paso que ya no cambia nada se quita.
 */
export function weave11({ shot, past, future }: Story11, work: Work11, changes: readonly Change11[]): Story11 {
  const now = placed(shot, work);
  const steps = (list: readonly Shot11[]) => {
    const kept: Shot11[] = [];
    for (const step of list) {
      const next = placed(step, merge11(step, changes, true).work), near = kept.at(-1) ?? now;
      if (diff11(near, next).length || !same(near.meta, next.meta)) kept.push(next);
    }
    return kept;
  };
  return { shot: now, past: steps(past), future: steps(future) };
}

/** Mientras la pantalla que se ve esté vacía, se enseña aquella en la que un agente ya dibujó algo. */
export function led11(shot: Shot11, page: string | undefined): Shot11 {
  const drawn = (id: string | undefined) => !!shot.doc.pages.find(item => item.id === id)?.layers.length;
  return page && !drawn(shot.page) && drawn(page) ? { ...shot, page, pick: undefined } : shot;
}

export interface Served11 {
  reply: Lienzo11Reply;
  /** Cómo queda el diseño, si cambió. */
  story?: Story11;
  /** Un diseño nuevo que sustituye al que había. */
  blank?: FreeDoc;
  /** Dónde trabaja, para enseñárselo a la persona. */
  page?: string;
  layers: string[];
}

/** Atiende una petición de un agente. */
export function serve11(story: Story11, agent: Author11, tool: string, input: unknown, world: DesignWorld): Served11 {
  const { text, isError, look, blank, edit } = answerDesign11(story.shot, story.shot, agent, tool, input, world), changes = edit?.changes ?? [];
  return {
    reply: { text, ...(isError && { isError }), ...(look && { look }), ...(edit && changes.length && { changes, pages: pagesOf11(changes, edit.work.doc) }) },
    layers: edit?.layers ?? [], ...(edit?.page && { page: edit.page }), ...(look && { page: look.start }),
    ...(edit && changes.length && { story: weave11(story, edit.work, changes) }), ...(blank && { blank }),
  };
}

/**
 * La persona quita desde el chat lo que hizo un agente, o lo vuelve a poner. Lo que alguien cambió después se conserva
 * y se cuenta. No entra en su historial: desde el mismo sitio se vuelve atrás.
 */
export function restore11(story: Story11, changes: readonly Change11[], source: StudioSource): Pick<Served11, 'reply' | 'story'> {
  const { work, applied, skipped } = merge11(story.shot, changes);
  if (applied.length) {
    try { writeUnited(work, source); }
    catch (error) { return { reply: { text: error instanceof Error ? error.message : 'El diseño no sería válido.', isError: true } }; }
  }
  return { reply: { text: '', changes: applied, skipped: touched11(skipped) }, ...(applied.length && { story: weave11(story, work, applied) }) };
}

/**
 * Una propuesta que la persona revisaba mientras los agentes cambiaban el diseño. Se lleva a lo que hay ahora, o `null`
 * si alguien tocó lo mismo.
 */
export function carry11(base: Work11, proposal: Work11, now: Work11): Work11 | null {
  // Los datos vinculados y los trazos a mano no se comparan dato a dato: con ellos se prepara otra propuesta.
  if (!same(base.meta, proposal.meta)) return null;
  const { work, skipped } = merge11(now, diff11(base, proposal));
  return skipped.length ? null : work;
}
