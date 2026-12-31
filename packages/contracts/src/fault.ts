const known: Record<string, string> = {
  EBUSY: 'Otro programa tiene abierto un archivo de la carpeta. Ciérralo y vuelve a intentarlo.',
  EPERM: 'Windows no dejó cambiar un archivo de la carpeta. Cierra los programas que lo usen y vuelve a intentarlo.',
  EACCES: 'Windows no dejó leer o cambiar un archivo de la carpeta. Comprueba sus permisos y vuelve a intentarlo.',
  ENOENT: 'Falta un archivo o una carpeta que hacía falta. Comprueba que el proyecto siga en su sitio y vuelve a intentarlo.',
  ENOSPC: 'No queda espacio en el disco. Libera espacio y vuelve a intentarlo.',
};

/** Un fallo que nadie previó: explica los de Windows que se conocen y, en los demás, deja el código para poder buscarlo. Nunca incluye rutas ni el mensaje original. */
export function faultMessage(error: unknown, fallback: string): string {
  const code = typeof error === 'object' && error && 'code' in error ? error.code : undefined;
  if (typeof code !== 'string' || !/^[A-Z][A-Z0-9_]{2,40}$/.test(code)) return fallback;
  return known[code] ?? `${fallback} Código: ${code}.`;
}
