// Aplicación React ficticia: acceso, panel, componente compartido, marca y estados de error. Sin cuentas ni servicios reales.
export const aplicacion:Record<string,string>={
'index.html':`<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Muelle</title></head>
<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>
`,
'ayuda.html':`<!doctype html>
<html lang="es"><head><title>Ayuda</title></head><body>
<main><h1>Ayuda de Muelle</h1><p style="color:#333333">Escribe a tu responsable.</p><img src="plano.png" alt="Plano"></main>
</body></html>
`,
'src/main.tsx':`import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import './marca.css';
import App from './App';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
`,
'src/marca.css':`/* Marca de Muelle */
:root {
  --principal: #0b5c5c;
  --papel: #ffffff;
}

body { margin: 0; font-family: Arial, sans-serif; }

.boton {
  background: var(--principal);
  color: #ffffff; /* legible */
  border-radius: 8px
}
.boton:hover { background: #084848; }

.tarjeta { padding: 16px; border-radius: 12px; }
@media (max-width: 600px) {
  .tarjeta { padding: 8px; }
}
.aviso { color: #a11212; }
`,
'src/App.tsx':`import { useState } from 'react';
import { Acceso } from './Acceso';
import { Panel } from './Panel';

type Pantalla = 'acceso' | 'panel';

export default function App() {
  const [pantalla, setPantalla] = useState<Pantalla>('acceso');
  if (pantalla === 'panel')
    return <Panel alSalir={() => setPantalla('acceso')} />;
  return <Acceso alEntrar={() => setPantalla('panel')} />;
}
`,
'src/Acceso.tsx':`import { useState, type FormEvent } from 'react';
import { Boton } from './Boton';

// El envío real queda fuera de la vista.
export function Acceso({ alEntrar }: { alEntrar: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [correo, setCorreo] = useState('');
  async function enviar(e: FormEvent) {
    e.preventDefault();
    const r = await fetch('/api/acceso', { method: 'POST', body: JSON.stringify({ correo }) });
    if (r.status === 401) setError('El correo o la contraseña no coinciden.');
    else if (!r.ok) setError('El servicio no responde. Inténtalo más tarde.');
    else alEntrar();
  }
  return (
    <main className="tarjeta">
      <h1>Entrar en Muelle</h1>
      <form onSubmit={enviar}>
        <input type="email" placeholder="Tu correo" value={correo} onChange={e => setCorreo(e.target.value)} />
        <input type="password" placeholder="Contraseña" />
        {error && <p className="aviso" role="alert">{error}</p>}
        <Boton texto="Entrar" />
      </form>
    </main>
  );
}
`,
'src/Boton.tsx':`type Props = { texto: string; tipo?: 'submit' | 'button' };

export const Boton = ({ texto, tipo = 'submit' }: Props) => (
  <button type={tipo} className="boton">{texto}</button>
);
`,
'src/Panel.tsx':`import { useEffect, useState } from 'react';
import { Boton } from './Boton';
import estilos from './Panel.module.css';

const reservas = [
  { id: 1, titulo: 'Sala norte', nota: "Día completo" },
  { id: 2, titulo: 'Sala sur', nota: \`Solo mañana\` },
  { id: 3, titulo: 'Sala sur', nota: 'Tarde' },
];

export function Panel({ alSalir }: { alSalir: () => void }) {
  const [avisos, setAvisos] = useState<{ id: number; texto: string }[]>(cargar());
  useEffect(() => { void fetch('/api/avisos').then(r => r.json()).then(setAvisos); }, []);
  return (
    <section>
      <h1 style={{ color: '#142d32', fontSize: 28 }}>Reservas</h1>
      <ul className={estilos.lista}>
        {reservas.map(r => (
          <li key={r.id} className="tarjeta">
            <strong>{r.titulo}</strong>
            <span className={estilos.nota}>{r.nota}</span>
          </li>
        ))}
      </ul>
      {avisos.map(a => <p key={a.id}>{a.texto}</p>)}
      <p>Total: {reservas.length}</p>
      <Boton texto="Salir" tipo="button" />
      <Boton texto="Nueva reserva" tipo="button" />
    </section>
  );
}
function cargar() { return JSON.parse(localStorage.getItem('avisos') ?? '[]'); }
`,
'src/Panel.module.css':`.lista { list-style: none; padding: 0; }
.nota { color: #555555; font-size: 14px; }
`,
};
export const proyecto=(cambios:Record<string,string>={})=>new Map(Object.entries({...aplicacion,...cambios}));
