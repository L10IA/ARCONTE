import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { LiveClientView, LiveProvider, LiveSessionChange, LiveSessionView, LiveSkill } from '../../../../../packages/contracts/src/live-chat.ts';
import { stripIpcErrorPrefix } from '../acp-feedback.ts';
import { applyChange } from './live-model.ts';

export const live = () => window.arconte.liveChat;

export type Act = (work: () => Promise<unknown>) => Promise<boolean>;
/** Lo que necesita cualquier pieza de una conversación abierta. */
export interface LiveTools {
  id: string;
  act: Act;
  /** Quita uniones de la carpeta. Si hay trabajo encima, lo explica. */
  undo(joinIds: string[]): Promise<void>;
  /** Abre los cambios de una unión. */
  show(joinId: string): void;
  confirm(question: Question): void;
  /** La conversación está dentro de LIENZO, junto al diseño. */
  inStudio?: boolean;
  /** Lleva a la primera de esas pantallas que siga en el diseño. */
  showDesign?(pages: string[]): void;
}
/** Lo que se pregunta antes de perder algo. */
export interface Question { title: string; text: string; action: string; run: () => Promise<unknown> }
export const LiveContext = createContext<LiveTools | null>(null);
export const useLiveTools = () => useContext(LiveContext)!;

/** Ejecuta una acción y deja el error a la vista hasta la siguiente. */
export function useAct() {
  const [problem, setProblem] = useState('');
  const act = useCallback<Act>(async work => {
    setProblem('');
    try { await work(); return true; }
    catch (cause) { setProblem(stripIpcErrorPrefix(cause)); return false; }
  }, []);
  return { act, problem, forget: useCallback(() => setProblem(''), []) };
}

/** La conversación al día. Se pide entera al abrirla y si se pierde un aviso. */
export function useConversation(id: string) {
  const [view, setView] = useState<LiveSessionView>();
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true, loading = false;
    let current: LiveSessionView | null = null;
    let waiting: LiveSessionChange[] = [];
    async function load() {
      loading = true;
      try {
        do {
          current = await live().open(id);
          for (const change of waiting.splice(0)) current = current && applyChange(current, change);
        } while (!current && alive);
        if (alive && current) { setView(current); setProblem(''); }
      } catch (cause) {
        if (alive) setProblem(stripIpcErrorPrefix(cause, 'No se pudo abrir la conversación.'));
      } finally { loading = false; }
    }
    const off = live().onChange(change => {
      if (change.id !== id) return;
      if (loading || !current) waiting = [...waiting, change].slice(-200);
      else {
        current = applyChange(current, change);
        if (current) { setView(current); return; }
      }
      // Se perdió un aviso, o la última lectura falló: se pide entera otra vez.
      if (!loading) void load();
    });
    void load();
    return () => { alive = false; off(); };
  }, [id, attempt]);
  return { view, problem, retry: () => setAttempt(n => n + 1) };
}

/** Lo último que dijo cada cliente se ve mientras responde otra vez: la cuenta o sus modelos pueden haber cambiado. */
const known = new Map<LiveProvider, LiveClientView>();
const watching = new Set<(provider: LiveProvider) => void>();
/** Tras iniciar sesión, todo lo que enseñe a ese cliente se pone al día. */
export function rememberClient(provider: LiveProvider, info: LiveClientView) {
  if (info.problem) known.delete(provider); else known.set(provider, info);
  for (const tell of watching) tell(provider);
}
export function useClient(provider: LiveProvider) {
  const [asked, setAsked] = useState<{ provider: LiveProvider; info: LiveClientView }>();
  const [attempt, setAttempt] = useState(0);
  const info = asked?.provider === provider ? asked.info : known.get(provider);
  useEffect(() => {
    let alive = true;
    live().client(provider).then(info => {
      if (!info.problem) known.set(provider, info);
      if (alive) setAsked({ provider, info });
    }, cause => { if (alive) setAsked({ provider, info: { problem: stripIpcErrorPrefix(cause, 'No se pudo consultar este cliente.'), models: [] } }); });
    return () => { alive = false; };
  }, [provider, attempt]);
  useEffect(() => {
    const tell = (changed: LiveProvider) => { if (changed === provider) { setAsked(undefined); setAttempt(n => n + 1); } };
    watching.add(tell);
    return () => { watching.delete(tell); };
  }, [provider]);
  return { info, retry: () => { setAsked(undefined); setAttempt(n => n + 1); } };
}

/** El estado de varios clientes a la vez. Falta el que todavía no ha contestado. */
export function useClients(providers: readonly LiveProvider[]): Partial<Record<LiveProvider, LiveClientView>> {
  const [views, setViews] = useState<Partial<Record<LiveProvider, LiveClientView>>>(() => Object.fromEntries(known));
  const wanted = providers.join();
  useEffect(() => {
    let alive = true;
    const ask = (provider: LiveProvider) => void live().client(provider).then(info => {
      if (!info.problem) known.set(provider, info);
      return info;
    }, (cause): LiveClientView => ({ problem: stripIpcErrorPrefix(cause, 'No se pudo consultar este cliente.'), models: [] }))
      .then(info => { if (alive) setViews(all => ({ ...all, [provider]: info })); });
    const list = wanted.split(',').filter(Boolean) as LiveProvider[];
    list.forEach(ask);
    const tell = (changed: LiveProvider) => { if (list.includes(changed)) ask(changed); };
    watching.add(tell);
    return () => { alive = false; watching.delete(tell); };
  }, [wanted]);
  return views;
}

/** Las skills activas del proyecto. Se piden cada vez que hacen falta: la persona puede haberlas cambiado en Configuración. */
export function useSkills(projectId: string, wanted: boolean): readonly LiveSkill[] | undefined {
  const [known, setKnown] = useState<{ projectId: string; list: readonly LiveSkill[] }>();
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    live().skills(projectId).then(list => { if (alive) setKnown({ projectId, list }); }, () => {});
    return () => { alive = false; };
  }, [projectId, wanted]);
  return known?.projectId === projectId ? known.list : undefined;
}

/** Sigue lo último mientras la persona no suba a leer. */
export function useFollow<T extends HTMLElement>(moved: unknown, layout?: string): { ref: RefObject<T | null>; away: boolean; onScroll: () => void; follow: () => void } {
  const ref = useRef<T>(null);
  const following = useRef(true);
  const [away, setAway] = useState(false);
  const follow = useCallback(() => {
    following.current = true;
    setAway(false);
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, []);
  const stay = () => { if (following.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight; };
  useLayoutEffect(stay, [moved, layout]);
  // Un permiso que aparece debajo acorta este espacio.
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(stay);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [!moved]);
  return {
    ref, away, follow,
    onScroll() {
      const { scrollHeight, scrollTop, clientHeight } = ref.current!;
      following.current = scrollHeight - scrollTop - clientHeight < 40;
      setAway(!following.current);
    },
  };
}

/** El alto que queda desde este elemento hasta el final de la ventana, aunque la cabecera ocupe dos líneas. */
export function useRemainingHeight(active: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(230);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const measure = () => setTop(Math.round(element.getBoundingClientRect().top + window.scrollY));
    const sizes = new ResizeObserver(measure);
    // Lo que hay encima puede cambiar de alto, aparecer o desaparecer.
    const watch = () => {
      sizes.disconnect();
      for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
        for (let above = node.previousElementSibling; above; above = above.previousElementSibling) sizes.observe(above);
      }
      measure();
    };
    const lists = new MutationObserver(watch);
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) lists.observe(node, { childList: true });
    watch();
    return () => { sizes.disconnect(); lists.disconnect(); };
  }, [active]);
  return { ref, top };
}
