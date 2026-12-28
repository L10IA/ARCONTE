import { useEffect, useRef, useState } from 'react';
import { DecisionButton } from './decision-button.tsx';

const questions = [
  '¿Dónde delegas una tarea en una carpeta?',
  'El agente espera permiso de lectura',
  'El agente también pide modificar el archivo',
  'Revisa la respuesta y su fuente',
];

export function DelegationPractice({ onStart }: { onStart: () => void }) {
  const [phase, setPhase] = useState(0);
  const [feedback, setFeedback] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [phase]);

  function advance(next: number) {
    setFeedback('');
    setPhase(next);
  }

  return <section className="guide-practice" aria-label="Ejercicio de delegación">
    <p className="meta">Simulación local · Sin cuentas, archivos reales ni envíos</p>
    <blockquote className="onboarding-example">«Busca en la carpeta Tienda la fecha de entrega del catálogo y dime dónde la encontraste. No modifiques archivos».</blockquote>
    <h3 ref={heading} tabIndex={-1}><span className="meta">{phase + 1} de 4</span>{questions[phase]}</h3>
    {phase === 0 && <>
      <p>Quieres que un agente revise archivos y que el encargo quede asociado al proyecto.</p>
      <div className="onboarding-quick-actions">
        <button type="button" className="button" onClick={() => setFeedback('Tareas guarda un pendiente privado. Para que el agente revise la carpeta, prueba Proyectos.')}>Tareas</button>
        <button type="button" className="button" onClick={() => advance(1)}>Proyectos</button>
        <button type="button" className="button" onClick={() => setFeedback('El Chat lateral guarda tus notas. Para delegar esta revisión, elige Proyectos.')}>Chat lateral</button>
      </div>
    </>}
    {phase === 1 && <>
      <p>En Proyectos elegirías una carpeta y un agente antes de enviar la instrucción. En este ejemplo, el agente pide <strong>leer Tienda/plan.txt</strong>. ¿Coincide con tu encargo?</p>
      <div className="practice-choices">
        <DecisionButton decision="allow" onClick={() => advance(2)}>Permitir esta lectura</DecisionButton>
        <DecisionButton decision="deny" onClick={() => setFeedback('Puedes rechazar si tienes dudas. La lectura queda pendiente en este ejercicio. Para continuar, revisa la ruta y permite solo esta lectura.')}>Rechazar lectura</DecisionButton>
      </div>
    </>}
    {phase === 2 && <>
      <p>Lectura completada. El agente propone <strong>cambiar la fecha en Tienda/plan.txt</strong>. Comprueba los límites de tu solicitud antes de decidir.</p>
      <div className="practice-choices">
        <DecisionButton decision="allow" onClick={() => setFeedback('El encargo solo pedía consultar la fecha. Una escritura cambiaría el archivo. Vuelve a elegir para mantenerlo intacto.')}>Permitir el cambio</DecisionButton>
        <DecisionButton decision="deny" onClick={() => advance(3)}>Rechazar el cambio</DecisionButton>
      </div>
    </>}
    {phase === 3 && <>
      <p><strong>Respuesta de ejemplo</strong> · El catálogo se entrega el 20 de junio, según la línea 3 de Tienda/plan.txt.</p>
      <p>Permitiste una lectura y rechazaste un cambio ajeno al encargo. En una conversación real, abre el archivo y contrasta la fecha antes de dar el trabajo por terminado.</p>
      <div className="onboarding-quick-actions">
        <button type="button" className="button primary" onClick={onStart}>Ir a mis proyectos</button>
        <button type="button" className="button" onClick={() => advance(0)}>Repetir práctica</button>
      </div>
    </>}
    <p role="status">{feedback}</p>
  </section>;
}
