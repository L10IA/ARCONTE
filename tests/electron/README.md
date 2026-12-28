# Ventana de error de arranque

Ejecutar desde la raíz del repositorio con una carpeta nueva de evidencia:

```powershell
& .\node_modules\electron\dist\electron.exe .\tests\electron\startup-error-window.mjs C:\ruta-privada\evidencia-nueva
```

Esta prueba abre ventanas interactivas. No iniciarla con `-WindowStyle Hidden`: las comprobaciones de visibilidad y entrada real requieren una ventana visible. Usa un perfil temporal y una función de copia controlada; no escribe en el portapapeles del anfitrión.

Comprueba ocho casos y 51 condiciones: maquetación de cada carácter de una ruta, ruta larga en tamaño mínimo, caracteres especiales, ratón y teclado, rechazo del portapapeles, fallo de carga, cancelación real de carga y cierre durante recarga. El informe y las capturas se guardan en la carpeta indicada. Un resultado correcto aquí no sustituye la prueba del ejecutable instalado.

`tests/installer/windows-startup-copy-pending.ps1` prueba ese ejecutable en la VM: bloqueo persistente y breve de una copia sintética, ruta visible y seleccionable, botón de copia con portapapeles real, cierre real y conservación de la base y del perfil originales. La lectura del portapapeles reintenta errores transitorios dentro de un plazo; exige igualdad exacta y falla si no la obtiene. También requiere revisión independiente de sus capturas.
