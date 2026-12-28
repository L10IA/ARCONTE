// Lectura y escritura de preferencias en localStorage que nunca lanzan.
// El almacenamiento puede estar denegado, dañado o lleno; en ese caso la
// preferencia simplemente no se recuerda. Un fallo aquí durante el render
// tumbaría la ventana completa.
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const browserStorage = (): StorageLike => globalThis.localStorage;

export function readStoredValue(key: string, getStorage: () => StorageLike = browserStorage): string | null {
  try {
    return getStorage().getItem(key);
  } catch {
    return null;
  }
}

/** Devuelve `false` si el valor no se pudo guardar. */
export function writeStoredValue(key: string, value: string, getStorage: () => StorageLike = browserStorage): boolean {
  try {
    getStorage().setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
