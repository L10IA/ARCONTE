import { createContext } from 'react';

/** Deja escrito, en el panel de los agentes, de qué parte del diseño se habla. Falta cuando el estudio se abre sin agentes al lado. */
export const AskAgents11 = createContext<((about: string) => void) | undefined>(undefined);
