import { useEffect, useRef, useState } from 'react';
import { clientProviders, clientTitles, signInNeeded } from '../../../../packages/contracts/src/client-problem.ts';
import type { LiveClientView, LiveProvider } from '../../../../packages/contracts/src/live-chat.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { Mark } from './live-chat/live-parts.tsx';
import { live, rememberClient, useClient } from './live-chat/use-live.ts';
import { Signal } from './ui/signal.tsx';
import './agent-accounts.css';

/** Dónde termina de conectarse cada uno. */
const places: Record<LiveProvider, string> = {
  'claude-code': 'Termina en el navegador que se abrió.', codex: 'Termina en el navegador que se abrió.',
  opencode: 'Sigue los pasos de la ventana que se abrió y ciérrala al terminar.', antigravity: 'Inicia sesión en la ventana que se abrió y ciérrala al terminar.',
};

/** Abre el inicio de sesión oficial del cliente. ARCONTE no ve la contraseña. */
export function ConnectButton({ provider, done }: { provider: LiveProvider; done?: (info: LiveClientView) => void }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [problem, setProblem] = useState('');
  const busy = useRef(false);
  useEffect(() => () => { if (busy.current) void live().cancelSignIn().catch(() => {}); }, []);
  async function connect() {
    busy.current = true;
    setState('busy');
    setProblem('');
    try {
      const info = await live().signIn(provider);
      rememberClient(provider, info);
      setProblem(info.problem ?? '');
      setState(info.problem ? 'idle' : 'done');
      done?.(info);
    } catch (cause) {
      setProblem(stripIpcErrorPrefix(cause, 'No se pudo iniciar sesión.'));
      setState('idle');
    } finally { busy.current = false; }
  }
  return <span className="account-connect">
    {state === 'busy' ? <><Signal state="working" /><span role="status">{places[provider]}</span>
      <button type="button" className="button" onClick={() => void live().cancelSignIn().catch(() => {})}>Cancelar</button></>
      : state === 'done' ? <span role="status">{`${clientTitles[provider]} ya está conectado.`}</span>
        : <button type="button" className="button primary" data-testid={'connect-' + provider} onClick={() => void connect()}>{`Conectar ${clientTitles[provider]}`}</button>}
    {problem && <span role="alert">{problem}</span>}
  </span>;
}

/** El botón que arregla un aviso de sesión. Con otro problema no aparece. */
export function ConnectFor({ message, done }: { message?: string; done?: () => void }) {
  const provider = signInNeeded(message);
  return provider ? <ConnectButton key={provider} provider={provider} done={info => { if (!info.problem) done?.(); }} /> : null;
}

function Account({ provider }: { provider: LiveProvider }) {
  const { info, retry } = useClient(provider);
  return <li data-testid={'account-' + provider} data-state={!info ? 'asking' : info.needs ?? (info.problem ? 'problem' : 'ready')}>
    <Mark agent={{ provider, name: clientTitles[provider] }} />
    <span className="account-name"><strong translate="no">{clientTitles[provider]}</strong>
      <small role="status">{!info ? 'Comprobando…' : info.problem ? info.problem : info.account ? `Conectado con ${info.account}` : 'Listo para usarse'}</small></span>
    {info?.needs === 'sign-in' ? <ConnectButton provider={provider} done={retry} />
      : info?.problem && <button type="button" className="button" onClick={retry}>Comprobar otra vez</button>}
  </li>;
}

/** Qué agentes hay en este equipo y si de verdad pueden contestar. */
export const AgentAccounts = () => <ul className="account-list" aria-label="Agentes y cuentas">{clientProviders.map(provider => <Account key={provider} provider={provider} />)}</ul>;
