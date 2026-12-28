# Verificar la privacidad de una distribución de Windows

La revisión de una candidata requiere una lista privada local. Quien prepara la entrega mantiene el archivo fuera del repositorio, del directorio de salida y de los artefactos. No se sube al repositorio, a CI ni a los registros de la entrega.

En la sesión de PowerShell que usas para empaquetar, define `ARCONTE_PRIVACY_IDENTIFIERS` con la ruta absoluta del archivo. Usa un JSON de versión 1 con el mismo formato que acepta `public-release-check.mjs --identifiers`. Este ejemplo usa datos ficticios para las pruebas.

```json
{ "version": 1, "terms": ["perfil_sintetico", "Nébula Hub"] }
```

El archivo debe ser regular, sin enlaces, de hasta 64 KiB y con entre 1 y 256 términos de 3 a 96 caracteres. Incluye los nombres, variantes, alias y cuentas que se deben proteger. El verificador ignora acentos y mayúsculas. Para evitar coincidencias dentro de palabras comunes, los términos de hasta cuatro caracteres se buscan como palabras completas y en los nombres históricos de Hub, Bar y Clipboard.

1. Comprueba la copia del código por separado con `node build/public-release-check.mjs --dry-run --identifiers "$env:ARCONTE_PRIVACY_IDENTIFIERS"`. Una simulación correcta aún requiere revisar la copia final de distribución.
2. Al empaquetar con `npm run package:win`, el verificador de NSIS examina la DLL de progreso, los archivos de la aplicación, el contenido de ASAR y el instalador. Un resultado negativo impide emitir el recibo de esa compilación.
3. Para revisar el directorio extraído usa `node build/verify-dist-privacy.cjs dist/win-unpacked`. Para repetir la calificación de la entrega completa usa `npm run release:verify` con la misma lista. Repite la verificación si cambian los archivos. Una comprobación de dependencias sin distribución es parcial.
4. Si el control indica `private-identifier`, localiza el origen en privado, corrígelo y vuelve a construir. Los informes omiten los términos y ocultan los nombres afectados.

La calificación falla si la lista falta o es inválida. Las pruebas de paquetes ficticios usan listas temporales propias. El trabajo `package` de CI empaqueta con una lista ficticia para probar el proceso, marca el resultado como no calificado y el trabajo de firma lo rechaza. La compilación pública en CI sigue bloqueada para una entrega hasta definir una verificación privada separada que vincule el resultado al artefacto exacto. La firma de Windows y la aprobación de publicación se gestionan aparte.
