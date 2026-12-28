# Adaptadores locales de FORJA

FORJA puede convertir una tabla CSV a JSON y calcular CRC-32 de texto UTF-8 mediante dos adaptadores propios. Ambos módulos WebAssembly pertenecen al producto. Se eligieron operaciones concretas de los paquetes de referencia. La equivalencia se comprueba con vectores de prueba y los límites de este documento. Cada incorporación de otra operación requiere revisar e integrar su adaptador.

El ejecutor debe validar la identidad y la huella de cada paquete, los permisos y la atestación aplicable antes de seleccionar una imagen. El script, la ubicación del archivo, los argumentos del proceso y las credenciales quedan fuera del módulo. Cada ejecución utiliza una instancia nueva. El anfitrión fija el presupuesto de tiempo, cancela el trabajo cuando corresponde y descarta cualquier salida parcial.

## Contrato

El módulo exporta únicamente `memory` y `run(length: i32): i32`. No declara importaciones, funciones de sistema ni WASI. La memoria queda limitada a ocho páginas de 65.536 bytes. El enlazador reserva 32 KiB para la pila al principio de la memoria y sitúa los datos estáticos a continuación. El anfitrión escribe hasta 65.536 bytes a partir del desplazamiento 131.072. Solo si la respuesta es positiva y de hasta 65.536 bytes, puede leer esa cantidad de bytes a partir del desplazamiento 196.608.

| Resultado | Significado |
| --- | --- |
| -1 | Longitud fuera de rango |
| -2 | Entrada UTF-8 no válida |
| -3 | Fila incompatible, comillas incorrectas o falta de registros |
| -4 | Cabecera vacía, con controles o repetida |
| -5 | Límite de filas, columnas o nombre de columna |
| -6 | Salida demasiado grande |

CRC-32 usa el polinomio reflejado de CRC-32/ISO-HDLC y devuelve ocho dígitos hexadecimales en mayúsculas, sin salto de línea. Incluye todos los bytes de la entrada, incluso un posible marcador de orden de bytes.

CSV acepta coma como separador, comillas dobles y escape de comillas mediante repetición. Admite saltos de línea en campos entrecomillados y un marcador UTF-8 inicial opcional. Sus límites son 128 columnas, 4.096 filas y 256 bytes por nombre de columna antes de desdoblar comillas. Conserva el espacio de los nombres, rechaza los nombres compuestos solo por espacios y detecta duplicados sin distinguir mayúsculas ASCII. Los caracteres no ASCII se comparan byte a byte. Requiere al menos una fila y el mismo número de campos en todas las filas. Devuelve un arreglo JSON compacto con los valores como cadenas. No evalúa fórmulas ni infiere tipos.

## Generación y pruebas

Desde `packages/core/forge-local`, el equipo de desarrollo puede usar los siguientes comandos con Node, Clang y wasm-ld. Los compiladores se necesitan únicamente para generar o cotejar las imágenes. La aplicación distribuye las imágenes incorporadas en `../src/forge-local-images.ts`.

```powershell
node build.mjs --write
node build.mjs --check
node --test --test-isolation=none adapters.test.mjs
```

El modo de comprobación vuelve a compilar y compara los bytes. Un cambio de versión de LLVM puede alterar la salida. En tal caso hay que revisar la diferencia y todas las huellas vinculadas antes de integrar otra versión.
