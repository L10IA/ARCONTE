# ADR 0016 · Actualización desde la aplicación

**Estado** — Aceptada (29 de diciembre de 2026). Pendiente de revisión independiente al integrar.

## Contexto

La 1.0.0 no se conecta a ningún sitio para saber si hay otra versión. Quien la instaló no se entera de una corrección de seguridad. El proyecto promete no usar la red sin que la persona lo pida, y el instalador todavía no lleva firma de Windows.

## Decisión

1. **La persona responde una vez.** Mientras no responda, ARCONTE no hace ninguna petición. Con permiso busca una vez al día. Descargar e instalar exige pulsar un botón cada vez.
2. **Un aviso firmado en la propia versión de GitHub.** `latest.json` lleva versión, tamaño, huella SHA-256 y caducidad de un año, con firma Ed25519. No hace falta servidor propio.
3. **Dos claves públicas fijadas en el código**, principal y de reserva. Con una sola, perderla dejaría a todos sin actualizaciones. Las privadas están cifradas, fuera del repositorio y de la CI, y la persona responsable firma en su equipo.
4. **La dirección del instalador se construye con la versión firmada.** Nunca se lee del aviso. Solo se admiten este repositorio y los dos servidores de archivos de GitHub, también al seguir redirecciones.
5. **El instalador se comprueba al descargarlo y justo antes de abrirlo**, y debe estar solo en su carpeta, porque un instalador NSIS busca allí sus bibliotecas primero.
6. **Instala el mismo instalador visible de siempre.** Ya sabe volver a la versión anterior si se interrumpe. ARCONTE guarda antes una copia de seguridad, se cierra en orden y lo abre al final.
7. **Con trabajo en curso no se cierra.** Tampoco ofrece cerrar de todos modos.
8. **Si no se pudo comprobar, lo dice.** «Estás al día» exige un aviso firmado y vigente.

## Alternativas descartadas

- **`electron-updater`:** su comprobación en Windows se apoya en la firma Authenticode, que todavía no existe, y no fija claves propias.
- **Instalación silenciosa:** la persona pierde el control del momento, y Windows podría bloquearla sin que se vea.
- **Consultar la API de GitHub:** tiene límite por IP y su respuesta no está firmada por el proyecto.

## Consecuencias

- `latest.json` forma parte obligatoria de cada versión. Sin él, la búsqueda falla para todos.
- El aviso caduca al año. Si no hay versión nueva, hay que volver a firmar el de la vigente.
- ARCONTE recuerda la versión más alta que vio firmada y no acepta un aviso anterior. Una versión retirada se corrige publicando otra con número mayor, no volviendo a la previa.
- La 1.0.0 no recibe avisos. Se pasa a la 1.0.1 a mano.
- Quien controle la cuenta de GitHub puede retirar versiones, pero no puede hacer que ARCONTE instale algo sin una de las claves.
- Quien controle el equipo de la persona queda fuera de lo que esto protege.
- Las compilaciones de prueba sustituyen `update-channel.ts` al empaquetar. La aplicación publicada no acepta otro canal por entorno, perfil ni argumentos.
