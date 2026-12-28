export const PACKAGED_POWER_SIMULATOR_ERROR =
  'El simulador de energía no está disponible en la versión distribuida.';

export const PACKAGED_COORDINATOR_SIMULATION_ERROR =
  'La simulación de caída solo está disponible en compilaciones de prueba.';

/**
 * Habilita simuladores de laboratorio exclusivamente en compilaciones no empaquetadas.
 * Acepta el valor explícito `packaged` (p. ej. `app.isPackaged`) para pruebas deterministas.
 */
export function isLabSimulatorsEnabled(packaged?: boolean): boolean {
  if (typeof packaged === 'boolean') return !packaged;
  if (typeof process !== 'undefined' && process.versions?.electron) {
    return Boolean((process as NodeJS.Process & { defaultApp?: boolean }).defaultApp);
  }
  return true;
}

export function assertLabSimulatorEnabled(
  packaged: boolean | undefined,
  errorMessage: string,
): void {
  if (!isLabSimulatorsEnabled(packaged)) {
    throw new Error(errorMessage);
  }
}
