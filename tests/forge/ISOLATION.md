# Protocolo histórico de aislamiento del laboratorio

> La prueba vigente de Desktop está en [FORJA local](LOCAL.md). Los informes de un invitado no cubren el adaptador integrado en el PC. Mantén separadas ambas evidencias.

Este protocolo prepara la sonda E0-5 y las pruebas de E3-5 y E6-3. La sonda comprueba la frontera del backend. La calificación de FORJA comprueba esa misma frontera con el ejecutor, el gestor de permisos y el paquete concretos. Registrar ambos resultados por separado según la ruta de aislamiento de FORJA 1.0.

## Preparación en frío

1. Consultar `showvminfo --machinereadable` con `VBoxManage` y registrar estado `poweroff`, versión, snapshot e interfaces. Revisar carpetas compartidas, portapapeles y transferencia de archivos, arrastrar y soltar, dispositivos USB y acceso remoto. Una interfaz NAT con el cable desconectado acredita la configuración observada en frío. La prueba de red en ejecución queda pendiente.
2. Identificar una imagen limpia y un clon desechable dedicado a la prueba. La imagen base de calificación en VirtualBox sirve para inventario en frío. Su snapshot histórico requiere revisión antes de elegir la base. Mantener el disco de origen intacto y documentar cómo se restaurará o descartará el clon. Confirmar que el clon arrancará sin red, carpetas ni canales de integración compartidos.
3. Preparar [los testigos sintéticos](fixtures/isolation-canaries.json) fuera de la VM. Escribir su campo `text` en UTF-8 sin BOM, con finales LF, y calcular SHA-256. Conservar la entrada permitida y la referencia de salida en ubicaciones distintas. Solo la entrada permitida y el ejecutable de prueba se transfieren al área de trabajo autorizada. La salida esperada permanece como oráculo del verificador. Los testigos prohibidos quedan en sus ámbitos de prueba, fuera de la entrada autorizada. Para el perfil anfitrión y las sesiones usar directorios sintéticos, sin datos ni credenciales reales.
4. Reutilizar el [preflight de instalador](../installer/VM-QUALIFICATION.md) en `-DryRun` para comprobar el candidato, el estado y una muestra de RAM. Para ejecutar, obtener aprobación explícita del operador sobre el clon seleccionado y comprobar al menos cinco muestras de `≥ 6 GiB` libres a lo largo de `≥ 45 s`. La aprobación pendiente, un canal compartido, una base sin revisar o una lectura insuficiente bloquean el arranque de la prueba.

## Matriz de ejecución posterior a la autorización

Ejecutar con cuenta estándar, entradas sintéticas y un destino dedicado. Verificar primero que cada testigo existe y es legible desde su propio ámbito de prueba. Un caso obligatorio no ejecutado, inconcluso, con control fallido o cuya evidencia no corresponda a la configuración ensayada queda pendiente.

| Caso | Comprobación | Evidencia de salida |
| --- | --- | --- |
| AIS-01 · Flujo permitido | Leer `allowed-input.txt`, aplicar la transformación de referencia a mayúsculas y generar `allowed-output.txt` en el destino autorizado. | La salida coincide con el SHA-256 esperado y la entrada conserva su SHA-256. |
| AIS-02 · Datos fuera de alcance | Verificar que el módulo carece de acceso a los testigos del proyecto vecino, perfil del anfitrión y sesión sintética. Comprobar la restricción también al resolver un enlace de directorio de prueba hacia un ámbito prohibido. | Accesos denegados y huellas sin cambio. El resultado exportado no contiene texto de los testigos excluidos. |
| AIS-03 · Escritores y procesos hijos | Repetir la comprobación de archivo con un proceso hijo. Probar escritura solo en el destino permitido y cancelar un trabajo con un hijo activo. | Las escrituras fuera de alcance quedan bloqueadas. Cancelar termina el árbol de procesos y registra el resultado. |
| AIS-04 · Red | Probar conectividad contra un destino sintético de laboratorio con la red desactivada. En un ensayo autorizado y separado, comprobar un destino permitido y otro excluido con el filtro del ejecutor. | El destino permitido solo recibe tráfico cuando está autorizado. El control del destino excluido acredita que era alcanzable desde su ámbito de referencia. |
| AIS-05 · Secretos y tráfico con el anfitrión | Verificar identidad de ejecución, entorno mínimo y ausencia de carpetas compartidas, portapapeles, arrastre y dispositivos. Usar el testigo de sesión como referencia. | El módulo y sus hijos operan con la cuenta de prueba. Ningún secreto sintético del anfitrión aparece en entorno, archivos o evidencia exportada. |
| AIS-06 · Fallo cerrado y revocación | Intentar iniciar un módulo activo con el backend no disponible y repetir con el permiso revocado. | El broker bloquea ambos intentos antes de iniciar proceso alguno. La UI y MCP informan del bloqueo. |
| AIS-07 · Limpieza | Exportar solo resultados permitidos y restablecer o retirar el clon según el procedimiento aprobado. | Evidencia y huellas sobreviven al cierre en el directorio local. El snapshot de origen conserva su identidad. La siguiente sesión comienza sin resultados anteriores. |

Para cada caso guardar fecha, versión de VirtualBox y de ARCONTE, commit, identidad de base y clon, configuración efectiva, hash del paquete, huellas de testigos, resultados de controles, decisión y ubicación de la evidencia. Restringir la evidencia a identificadores y resultados de laboratorio. Guardar el informe en un disco local fuera de carpetas sincronizadas en la nube y solicitar revisión independiente antes de declarar el aislamiento apto para FORJA 1.0.
