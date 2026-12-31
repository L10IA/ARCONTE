import { useState } from 'react';
import { clientProviders } from '../../../../packages/contracts/src/client-problem.ts';
import type { LiveProvider } from '../../../../packages/contracts/src/live-chat.ts';
import { AgentAccounts } from './agent-accounts.tsx';
import { useClients } from './live-chat/use-live.ts';
import { ActionIcon } from './ui/icons.tsx';
import { readStoredValue, writeStoredValue } from './ui/safe-storage.ts';
import './first-steps.css';

const key = 'arconte.firstSteps.v1';
/** La persona ya usa ARCONTE: no hace falta volver a enseñarle a empezar. */
export const finishFirstSteps = () => { if (readStoredValue(key) !== 'done') writeStoredValue(key, 'done'); };

/** Lo que falta para la primera tarea, en el mismo sitio donde se escribe. Desaparece al terminar. */
export function FirstSteps(props: { projects: number; choose: () => void }) {
  const [closed, setClosed] = useState(() => readStoredValue(key) === 'done');
  // Cerrada, no arranca los clientes para preguntarles nada.
  return closed ? null : <Steps {...props} close={() => { finishFirstSteps(); setClosed(true); }} />;
}

function Steps({ projects, choose, close }: { projects: number; choose: () => void; close: () => void }) {
  const states = useClients(clientProviders);
  const connected = clientProviders.some((provider: LiveProvider) => states[provider] && !states[provider]?.problem);
  return <section className="first-steps" aria-labelledby="first-steps-title" data-testid="first-steps">
    <div className="ci-line"><h2 id="first-steps-title">Primeros pasos</h2>
      <button type="button" className="ci-link ci-end" onClick={close}>Ya sé usarlo</button></div>
    <ol>
      <li data-done={connected || undefined}><h3>Conecta un agente</h3>
        <p>ARCONTE usa los programas que ya tienes instalados y la cuenta con la que entras en ellos. Con uno basta.</p>
        <AgentAccounts /></li>
      <li data-done={projects > 0 || undefined}><h3>Elige una carpeta</h3>
        <p>Es donde trabajarán los agentes. Cada uno usa su propia copia y todo lo que unan se puede deshacer.</p>
        <button type="button" className="button primary" data-testid="first-folder" onClick={choose}><ActionIcon name="folder" />{projects > 0 ? 'Elegir proyecto' : 'Elegir carpeta'}</button></li>
      <li><h3>Pide lo que necesitas</h3>
        <p>Escríbelo con tus palabras. Verás cada cambio y, si un permiso te estorba, puedes guardarlo como «Siempre en este proyecto».</p></li>
    </ol>
  </section>;
}
