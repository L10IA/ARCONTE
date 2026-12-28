# FORJA 1.0 · Ejecución local y calificación

Desktop ejecuta dos operaciones con [adaptadores de ARCONTE](../../packages/core/forge-local/README.md). La ficha, el origen y el paquete identifican la operación. El código PowerShell del JSON nunca se interpreta en el PC. No se cargan módulos aportados por el usuario. Cada alta requiere revisar e incorporar un adaptador, sus vectores y sus huellas.

| Operación | Paquete | Entrada | Resultado de control |
| --- | --- | --- | --- |
| Convertir una tabla | csv-json 1.0.0 | archivo .csv UTF-8 de hasta 64 KiB, dentro del proyecto | Para `a\nb`, se obtiene `[{"a":"b"}]` |
| Calcular el CRC-32 | sheetjs-crc32 1.2.0 | texto de hasta 8192 bytes UTF-8 | Para `123456789`, se obtiene `CBF43926` |

## Qué comprobar antes de firmar

1. Coteja los bytes originales, licencia, procedencia, identificador, versión, huellas y ausencia de descargas. Comprueba que el módulo se reproduce desde las fuentes C mediante `node packages/core/forge-local/build.mjs --check` con la misma cadena de compilación. Comprueba que no tiene importaciones y que solo exporta memoria acotada y la función de transformación. Revisa el código del anfitrión que valida la entrada, los resultados y los límites.
2. Verifica en un perfil desechable el rechazo por proyecto, carpeta y remitente cambiados, falta de ficha, ausencia de permisos o firma, firma anterior, cambio de paquete o entrada y rechazo explícito. Prueba la cancelación, la revocación, la caducidad, los extremos de tamaño, entradas mal formadas y la reversión. No debe haber salida parcial ni ejecución de scripts, conexiones, acceso a otras carpetas o procesos de terceros por parte del módulo. Anota cuáles son controles de diseño, cuáles usan dobles y cuáles se observaron directamente.
3. En Desktop, prueba el caso correcto con una clave efímera en un paquete de pruebas separado. Comprueba los bytes y permisos de nuevo en la versión empaquetada. La firma de una solicitud confirma una revisión independiente. El usuario sigue aprobando el uso en cada proyecto. Una ejecución del catálogo requiere una prueba y activación válidas. La reversión invalida la activación. El permiso histórico de procesos sigue siendo un requisito de la política de FORJA y el de lectura limita la selección de archivos.
4. Cada revisión independiente identifica el paquete y la imagen con su SHA-256. La solicitud pública v1 incluye `local-wasm-v1:<destino>:<id>`, las huellas de `package.json` y `adapter.wasm`, y cero accesos directos del módulo. El verificador separado exige un recibo v2 ligado al informe real y a ambas huellas. La clave privada queda fuera de Desktop. La verificación de versiones anteriores no habilita este motor. Una revisión incompleta debe quedar pendiente.
5. Tras importar cada atestación pública vigente, repite los controles con la versión distribuible, registra su huella y compara los resultados. Nunca uses una clave de ensayo en la versión comercial.

## Repetición sin máquinas virtuales ni proveedores

Desde la raíz de una zona de desarrollo, con dependencias instaladas y sin seleccionar un ejecutable externo ni una atestación real, ejecuta en serie.

```powershell
node --test --test-concurrency=1 packages/core/forge-local/adapters.test.mjs tests/integration/forge-local.test.mjs tests/integration/forge-approval.test.mjs tests/integration/forge-package-review.test.ts tests/integration/forge-external-service.test.mjs tests/integration/forge-isolated-executor.test.ts
node build/build.mjs
node node_modules/@playwright/test/cli.js test forja-e34-integrado.spec.ts forge-package-review.spec.ts forge-project-scope.spec.ts --workers=1 --retries=0
```

El recorrido de fuente construye una copia temporal de Electron con una clave pública efímera, sustituye los diálogos de selección y consentimiento y ejecuta los dos módulos reales. La copia no cambia el ancla de confianza de producción. El recorrido con ejecutable externo exige la atestación CSV vigente y cubre la conversión, sin probar automáticamente la activación comercial de CRC-32.

## Alcance del aislamiento

El trabajador de Node ejecuta exclusivamente el código fijo del anfitrión. La frontera para las transformaciones es WebAssembly con memoria nueva de 512 KiB y sin importaciones. El trabajador se termina al cancelar, al cerrar, al fallar o al concluir. El plazo de la transformación es de cinco segundos. La salida se limita a 64 KiB y vuelve a validarse. El proceso de Desktop continúa siendo de confianza. Este diseño no constituye una frontera de sistema operativo para ejecutables nativos.

El perfil no selecciona el motor. Los controladores históricos solo se inyectan en ensayos separados. El ejecutor local no lee la configuración del laboratorio, no restaura instantáneas ni gestiona los directorios temporales `vm-job-*` de versiones previas. Su propietario debe revisar por separado cualquier residuo anterior.
