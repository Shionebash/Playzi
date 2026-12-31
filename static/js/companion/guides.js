import { UI_ICONS } from "../icons.js";
import { toast } from "../utils.js";

function _cmdBlock(cmd, label = "Copiar") {
  const safeCmd = cmd.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return `
    <div class="companion-guide-cmd">
      <code>${safeCmd}</code>
      <button type="button" class="btn btn-subtle btn-sm" data-guide-copy="${safeCmd}">${label}</button>
    </div>
  `;
}

export function companionGuidesHtml() {
  return `
    <details class="config-sub-details companion-guides-panel" id="companionGuidesPanel">
      <summary class="config-sub-summary">
        <span>Guías y tutoriales (Inicio, Modelos, Sin LLM, IA y Voces)</span>
        <span class="config-collapsible-meta">
          <span class="party-pill">Tutorial</span>
          <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
        </span>
      </summary>
      <div class="companion-guides-body">
        <div class="companion-guides-tabs" role="tablist" aria-label="Guías de Playzi y la compañera">
          <button type="button" role="tab" class="companion-preset-btn is-active" data-guide-tab="quickstart" aria-selected="true">Inicio rápido</button>
          <button type="button" role="tab" class="companion-preset-btn" data-guide-tab="companions" aria-selected="false">Compañeras y modelos</button>
          <button type="button" role="tab" class="companion-preset-btn" data-guide-tab="local" aria-selected="false">Sin LLM</button>
          <button type="button" role="tab" class="companion-preset-btn" data-guide-tab="llm" aria-selected="false">LLM (IA)</button>
          <button type="button" role="tab" class="companion-preset-btn" data-guide-tab="tts" aria-selected="false">Voces y TTS</button>
        </div>

        <div class="companion-guide-pane is-active" data-guide-pane="quickstart" role="tabpanel">
          <h4>1. Conecta tu biblioteca de música y vídeo</h4>
          <ol class="companion-guide-list">
            <li>Ve a <strong>Configuración → Reproducción</strong> y elige tu navegador en <em>Sesión y cookies de YouTube</em> (o inicia sesión con Google desde Música).</li>
            <li>Abre la vista <strong>Música</strong> y pulsa <strong>Sincronizar playlists</strong> para traer tus playlists y mixes de YouTube Music.</li>
            <li>Usa <strong>Radio local</strong> y <strong>Redescubrimiento</strong> para mezclar tus pistas más escuchadas y rescatar favoritos olvidados sin gastar datos en búsquedas.</li>
          </ol>
          <h4>2. Usa la Compañera integrada o flotante</h4>
          <ul class="companion-guide-list">
            <li><strong>Pestaña Compañera</strong>: escenario amplio con chat, zoom/rueda y panel redimensionable. Configura cuánto tiempo queda cargado el avatar al cambiar de pestaña en <em>Configuración → Compañera → Permanencia del avatar</em>.</li>
            <li><strong>Ventana flotante</strong>: pulsa <em>Sacar flotante</em> para llevar tu avatar sobre otras ventanas; el escenario integrado se pausa automáticamente para ahorrar GPU.</li>
            <li><strong>Controles rápidos</strong>: pulsa <code>Ctrl+K</code> para abrir la paleta de comandos y usa <code>Ctrl+Alt+Espacio / ← / →</code> como atajos globales.</li>
          </ul>
          <h4>3. Salas Party, Control Remoto y OBS</h4>
          <ul class="companion-guide-list">
            <li><strong>Party</strong>: sincroniza reproducción y cola con amigos (con invitaciones y reacciones en vivo).</li>
            <li><strong>Control Remoto &amp; OBS</strong>: activa el servidor local en <em>Configuración → Integraciones</em> para usar <code>/obs/overlay</code>, <code>/obs/mascot</code> y controlar Playzi desde el móvil con PIN.</li>
          </ul>
        </div>

        <div class="companion-guide-pane" data-guide-pane="companions" role="tabpanel" hidden>
          <h4>1. Cómo instalar modelos Live2D (.moc3)</h4>
          <ol class="companion-guide-list">
            <li>Descarga <strong>Cubism SDK for Web</strong> oficial y extrae <code>live2dcubismcore.min.js</code>.</li>
            <li>En la tarjeta <strong>Motor Live2D</strong> de arriba, pulsa <em>Cargar live2dcubismcore.min.js</em> (solo se hace una vez).</li>
            <li>Importa tu modelo con <strong>Importar carpeta</strong> (carpeta con <code>.model3.json</code>) o <strong>Importar .zip</strong>, y pulsa <strong>Ajustar</strong> para afinar zoom y encuadre.</li>
          </ol>
          <h4>2. Dónde descargar modelos compatibles</h4>
          <ul class="companion-guide-list">
            <li><strong>Booth.pm</strong>: busca <em>Live2D free</em> o <em>VTube Studio model</em>.</li>
            <li><strong>Nizima</strong>: tienda oficial de Live2D (filtra por gratuitos o comerciales).</li>
            <li><strong>Live2D Cubism Samples</strong>: modelos oficiales de prueba gratis para validar tu configuración.</li>
            <li><strong>Rigs 2D propios</strong>: exporta un paquete desde Playzi y úsalo como plantilla de capas.</li>
          </ul>
          <h4>3. Persistencia y controles del escenario</h4>
          <ul class="companion-guide-list">
            <li><strong>Permanencia en memoria</strong>: elige <em>Al salir</em> o entre <em>3 y 30 min</em>. Al salir de la pestaña el modelo se pausa (0% de dibujo) y se descarga automáticamente al cumplirse el plazo.</li>
            <li><strong>Pestaña Compañera</strong>: arrastra para mover, usa la rueda para zoom, clic central para restablecer y arrastra el separador vertical para ajustar el ancho del chat.</li>
            <li><strong>Ventana flotante</strong>: <em>Shift + arrastrar</em> (o clic derecho) para mover el modelo, rueda para zoom, clic central para restablecer y <em>Click-through</em> para dejar pasar los clics (desactívalo desde la bandeja).</li>
            <li><strong>OBS</strong>: usa <code>/obs/mascot</code> desde el servidor local para mostrar el avatar en tu directo con emociones complejas incluidas.</li>
          </ul>
        </div>

        <div class="companion-guide-pane" data-guide-pane="local" role="tabpanel" hidden>
          <h4>Asistente completo sin configurar un modelo de IA</h4>
          <p>Deja desactivada la IA conversacional. Abre el chat y escribe «ayuda» o usa los botones contextuales (máximo 4 según lo que esté sonando).</p>
          <h4>Playlists y mixes desde tus datos</h4>
          <ul class="companion-guide-list">
            <li>«pon una playlist que suelo escuchar», «pon una de las playlists que más escucho» o «recomiéndame una playlist» — prioriza tus hábitos locales (<code>play_events</code>), historial y playlists sincronizadas, rotando entre tus favoritas.</li>
            <li>«pon uno de mis mixes», «pon un mix que suelo escuchar» o «recomiéndame un mix» — elige entre tus mixes sincronizados de YouTube Music.</li>
            <li>«pon mi lista habitual», «pon la lista de siempre» o «pon mis favoritos».</li>
          </ul>
          <h4>Música, radio y búsquedas</h4>
          <ul class="companion-guide-list">
            <li>«pon música» / «radio local», «más como esta», «sorpréndeme» / «redescubrir» o «pon [canción]».</li>
            <li>«esa no es» o «pon la 2» para cambiar entre alternativas recientes.</li>
          </ul>
          <h4>Control de reproducción y cola</h4>
          <ul class="companion-guide-list">
            <li>«pausa», «continúa», «siguiente», «repite esta», «adelanta 10 segundos», «retrocede 10 segundos».</li>
            <li>«más bajito», «sube el volumen», «silencia», «solo audio», «ver vídeo», «para en media hora».</li>
            <li>«qué suena» y «qué sigue» para consultar la pista actual y la cola.</li>
          </ul>
          <h4>Vídeos, organización y DJ personal</h4>
          <ul class="companion-guide-list">
            <li>«guarda esta» (Favoritos), «ver más tarde», «ver canal», «continúa el vídeo pendiente».</li>
            <li>«prepara una sesión de media hora», «¿qué has aprendido de mí?» o «¿qué sabes de mí?».</li>
          </ul>
          <h4>Gestos y expresiones</h4>
          <ul class="companion-guide-list">
            <li>«baila», «guíñame un ojo», «sonrójate», «pon cara de susto», «cara de póker», «pon cara de fascinación», «pon cara triste» o «cuéntame un chiste».</li>
          </ul>
          <p class="companion-guide-note"><strong>Privacidad:</strong> las reglas, notas y hábitos son 100% locales en SQLite. Las búsquedas, el streaming y el TTS externo solo se conectan cuando los solicitas.</p>
        </div>
        <div class="companion-guide-pane" data-guide-pane="llm" role="tabpanel" hidden>
          <h4>Qué aporta activar un LLM</h4>
          <p>Añade conversación libre, Watch-Along con contexto de vídeo/subtítulos, resolución de openings/OST y desambiguación estricta de canales. Cuando pides una recomendación de playlist o una de las que sueles escuchar, también recibe tus <strong>playlists y mixes más escuchados</strong> para priorizar tus datos reales.</p>
          <h4>Opción local recomendada: Ollama (gratis, sin API key)</h4>
          <ol class="companion-guide-list">
            <li>Instala Ollama desde su web oficial y abre una terminal.</li>
            <li>Descarga un modelo ligero ideal para <strong>8 GB VRAM</strong>:</li>
          </ol>
          ${_cmdBlock("ollama pull qwen2.5:1.5b")}
          <ol class="companion-guide-list" start="3">
            <li>En <strong>LLM personalizado</strong> pulsa el preset <strong>Ollama</strong> (<code>http://localhost:11434/v1</code>, modelo <code>qwen2.5:1.5b</code>).</li>
            <li>Activa <em>Activar IA conversacional y Watch-Along</em>, pulsa <strong>Probar LLM</strong> y luego <strong>Guardar IA y Voz</strong>.</li>
          </ol>
          <h4>Perfiles de presencia y modelos con razonamiento</h4>
          <ul class="companion-guide-list">
            <li><strong>Bajo consumo</strong>: solo responde cuando le hablas (no envía hábitos ni contexto multimedia extra).</li>
            <li><strong>Equilibrado</strong>: contexto musical, memoria, hábitos y reacciones puntuales sin interrumpir.</li>
            <li><strong>Mayor presencia</strong>: contexto completo de vídeo, sugerencias rápidas y visión multimodal opcional.</li>
            <li><strong>Modelos thinking</strong> (como <code>qwen3.5:2b</code>): Playzi envía <code>reasoning_effort: "none"</code> y extrae el JSON con reintento automático si hace falta.</li>
          </ul>
          <h4>Proveedores locales y en la nube</h4>
          <p>Selecciona un proveedor, introduce tu clave si hace falta y pulsa <strong>Consultar modelos</strong>. Soporta Ollama, LM Studio (<code>http://localhost:1234/v1</code>), OpenAI, OpenRouter, Groq, Google Gemini, xAI (Grok) y <strong>Personalizado</strong> (URL base compatible con OpenAI sin añadir <code>/chat/completions</code>). Cada proveedor conserva su modelo y su clave.</p>
        </div>

        <div class="companion-guide-pane" data-guide-pane="tts" role="tabpanel" hidden>
          <h4>Cómo cambiar de voz rápido</h4>
          <p class="companion-guide-note">Pulsa <strong>Cambiar voz</strong> junto al campo <em>Voz / Voice ID</em> para abrir la tarjeta flotante con las voces instaladas en el modo o servidor actual, filtrarlas y probarlas con un clic.</p>
          <h4>Servidores locales recomendados</h4>
          <ul class="companion-guide-list">
            <li><strong>Kokoro-FastAPI (<code>:8880</code>)</strong>: muy rápido y bajo uso de VRAM. Voces en español como <code>ef_dora</code> y <code>em_alex</code>.</li>
            <li><strong>Qwen3-TTS 0.6B (<code>:8881</code>)</strong>: voces muy expresivas y multilingües (<code>serena</code>, <code>vivian</code>, <code>ryan</code>, <code>aiden</code>). Usa más VRAM (~2.3 GB) y es más lento sin FlashAttention.</li>
            <li><strong>openedai-speech / Piper / Chatterbox</strong>: servidores locales compatibles con <code>/v1/audio/speech</code> (puerto típico <code>:8000</code>).</li>
            <li><strong>Voz del sistema</strong>: 0 MB extra; instala paquetes de voz en Windows → Configuración → Hora e idioma → Voz.</li>
            <li><strong>OpenAI TTS / ElevenLabs</strong>: voces cloud de alta calidad (requieren API key y Voice ID).</li>
          </ul>
          <h4>Lanzadores locales (PowerShell)</h4>
          ${_cmdBlock("powershell -ExecutionPolicy Bypass -File <ruta-kokoro>\\start-playzi-tts.ps1")}
          ${_cmdBlock("powershell -ExecutionPolicy Bypass -File <ruta-qwen3-tts>\\start-playzi-qwen3-tts.ps1")}
        </div>
      </div>
    </details>
  `;
}

export function openCompanionGuideTab(tabId = "quickstart") {
  const panel = document.getElementById("companionGuidesPanel");
  if (!panel) return;
  panel.open = true;
  panel.querySelectorAll("[data-guide-tab]").forEach((btn) => {
    const active = btn.dataset.guideTab === tabId;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  panel.querySelectorAll("[data-guide-pane]").forEach((pane) => {
    const active = pane.dataset.guidePane === tabId;
    pane.classList.toggle("is-active", active);
    pane.hidden = !active;
  });
  panel.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
}

export function handleCompanionGuidesClick(ev) {
  const openBtn = ev.target.closest("[data-companion-open-guides]");
  if (openBtn) {
    openCompanionGuideTab(openBtn.dataset.companionOpenGuides || "companions");
    return true;
  }
  const tabBtn = ev.target.closest("[data-guide-tab]");
  if (tabBtn) {
    openCompanionGuideTab(tabBtn.dataset.guideTab || "companions");
    return true;
  }
  const copyBtn = ev.target.closest("[data-guide-copy]");
  if (copyBtn) {
    const text = copyBtn.dataset.guideCopy || "";
    if (text && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text)
        .then(() => toast("Comando copiado"))
        .catch(() => toast("No se pudo copiar el comando", "err"));
    }
    return true;
  }
  return false;
}
