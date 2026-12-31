# Playzi 1.5.3 para Windows x64

## Cambios

- Mejoras de estabilidad del reproductor, recuperación de reproducción y sincronización del minirreproductor entre motores. [Detalle técnico](estabilidad-reproductor.md).
- Compañera Live2D, mascota flotante, reacciones y herramientas del [asistente](asistente.md). El motor Cubism Core se importa por separado desde el SDK oficial.
- Menos trabajo de animación en segundo plano y ajustes de memoria en libmpv. [Consumo combinado](benchmarks/uso-combinado.md) y [vídeo 4K](benchmarks/4k-pantalla-completa.md).
- Los dos scripts de versión incluyen ahora playzi-native en la actualización y comprobación de Cargo.lock. Se ejecutó una sola subida de 1.5.2 a 1.5.3. Cargo sincronizó la entrada que faltaba sin cambiar versiones de terceros.

## Validación

Pasaron las 271 pruebas de JavaScript y las 246 pruebas normales de Rust. La primera ejecución restringida falló en la pausa por IPC de mpv. La prueba completa pasó dos veces con acceso al escritorio. Se ejecutaron aparte las dos integraciones opcionales. El actualizador detectó la 1.5.2 desde la 1.5.1 y comprobó el instalador oficial. Ollama con qwen3.5:2b devolvió inicialmente un asentimiento en vez del guiño solicitado. Se dio prioridad a órdenes directas de guiño y asentimiento conservando el gesto original en la auditoría. La prueba original pasó con el modelo precargado en CPU en 48,37 segundos. En GPU hubo esperas superiores al límite de 90 segundos durante carga e inferencia. Este límite sigue vigente.

Los resultados del instalador definitivo quedan en [GitHub Actions](https://github.com/Shionebash/Playzi/actions/workflows/release.yml) y la suma de verificación se adjunta al [release](https://github.com/Shionebash/Playzi/releases/tag/v1.5.3).

La referencia es el commit 65672fe de la 1.5.2. El [flujo Windows](../.github/workflows/release.yml) comprueba los manifiestos, ejecuta las pruebas de JavaScript y Rust, instala las dependencias de producción del worker y genera el instalador NSIS y su SHA-256.

La [prueba de instalación](../scripts/windows/test-release.ps1) requiere una máquina Windows desechable de GitHub. Comprueba la huella del instalador oficial 1.5.2, lo instala en silencio y aplica el candidato con los argumentos del actualizador de Playzi. Verifica la versión instalada, un archivo testigo, los recursos del worker y la respuesta de la ventana tras 20 segundos. No modifica la instalación del desarrollador. La ruta automatizada no prueba el asistente interactivo, los proveedores de IA externos ni la conservación de una biblioteca real.

Al arrancar, Playzi consulta la última versión estable tras cinco segundos. Presenta el aviso al usuario antes de instalar. El [ensayo de red](../crates/playzi-core/tests/release_update.rs) consulta GitHub con el cliente real, descarga el ejecutable compatible, verifica tamaño y SHA-256 y comprueba que la versión actual no recibe una oferta repetida. Se ejecuta explícitamente en un proceso con LOCALAPPDATA aislado. El instalador descargado no se ejecuta en el equipo local.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/bump-version.ps1 -Check
node --test "tests/*.test.mjs"
cargo test --workspace --locked
# En una consola de prueba independiente, después de publicar
$env:PLAYZI_TEST_RELEASE = '1.5.3'
$env:PLAYZI_TEST_PREVIOUS = '1.5.2'
$env:LOCALAPPDATA = "$PWD\target\release-update-test"
cargo test --locked -p playzi-core --test release_update -- --ignored
```

## Seguimiento

El ensayo 4K en monitor 1440p registró una reducción de 24 MiB de VRAM media y un aumento de 0,54 puntos de CPU. Observar la RAM de WebView2 en sesiones de varias horas. Los ensayos disponibles no descartan fugas lentas.
