export const LLM_PROVIDERS = {
  ollama: ["Ollama", "http://localhost:11434/v1", "qwen2.5:1.5b"],
  lmstudio: ["LM Studio", "http://localhost:1234/v1", "local-model"],
  groq: ["Groq", "https://api.groq.com/openai/v1", ""],
  gemini: ["Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", ""],
  openrouter: ["OpenRouter", "https://openrouter.ai/api/v1", ""],
  openai: ["OpenAI", "https://api.openai.com/v1", ""],
  xai: ["xAI · Grok", "https://api.x.ai/v1", ""],
  custom: ["Personalizado", "", ""],
};

export function providerOptions(llm) {
  const options = { ...LLM_PROVIDERS };
  // Keep the original generic configuration reachable even after switching.
  const legacy = llm.provider === "openai_compatible" ? llm : llm.profiles?.openai_compatible;
  if (legacy) {
    const known = Object.values(options).find(([, url]) => url && url === legacy.baseUrl);
    options.openai_compatible = [known ? "Inicial · " + known[0] : "Configuración inicial", "", ""];
  }
  return options;
}

export function providerProfile(llm, id) {
  if (id === llm.provider) return llm;
  const [, baseUrl, model] = providerOptions(llm)[id] || ["", "", ""];
  return llm.profiles?.[id] ?? { baseUrl, model, hasApiKey: false };
}

const field = name => document.getElementById("companionLlm" + name);
export function readEndpoint() {
  return {
    provider: field("Provider").value,
    baseUrl: field("BaseUrl").value.trim(),
    model: field("Model").value.trim(),
    apiKey: field("ApiKey").value.trim(),
    clearApiKey: field("ApiKey").dataset.clear === "1",
  };
}

export function resetCatalog() {
  const select = field("Catalog");
  select.replaceChildren();
  select.hidden = true;
  field("Status").textContent = "";
  field("Refresh").disabled = false;
  field("Refresh").dataset.request = "";
}

export function syncKeyHint(llm) {
  const profile = providerProfile(llm, field("Provider").value);
  const clean = value => String(value || "").trim().replace(/\/+$/, "");
  const saved = profile.hasApiKey && clean(profile.baseUrl) === clean(field("BaseUrl").value);
  const key = field("ApiKey");
  key.placeholder = saved ? "Guardada · vacío conserva" : "Clave del proveedor";
  field("Clear").hidden = !saved;
  key.dataset.clear = "";
}

export function selectProvider(llm, id) {
  if (id === field("Provider").value) return;
  const profile = providerProfile(llm, id);
  field("Provider").value = id;
  field("BaseUrl").value = profile.baseUrl;
  field("Model").value = profile.model;
  field("ApiKey").value = "";
  syncKeyHint(llm);
  resetCatalog();
  document.querySelectorAll("[data-llm-preset]").forEach(btn => {
    const active = btn.dataset.llmPreset === id;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

let requestId = 0;
export async function fetchCatalog(api) {
  const llm = readEndpoint();
  resetCatalog();
  const button = field("Refresh");
  const status = field("Status");
  if (!llm.baseUrl) {
    status.textContent = "Escribe la URL base del servidor.";
    return;
  }
  const token = String(++requestId);
  button.dataset.request = token;
  button.disabled = true;
  status.textContent = "Consultando modelos…";
  try {
    const result = await api.post("/api/companion/assistant/models", { llm });
    if (!button.isConnected || button.dataset.request !== token) return;
    const models = result?.models || [];
    const select = field("Catalog");
    select.add(new Option("Selecciona un modelo", ""));
    for (const { id, vision } of models) {
      select.add(new Option(id + (vision ? " · Visión" : ""), id));
    }
    select.hidden = !models.length;
    status.textContent = models.length
      ? models.length + " modelos. Comprueba que admitan chat. Se indica visión si el catálogo la declara."
      : "Sin modelos disponibles. Escribe el identificador manualmente.";
  } catch (error) {
    if (button.dataset.request === token) {
      status.textContent = (error?.message || "No se pudo consultar el catálogo.") + " Puedes escribir el modelo.";
    }
  } finally {
    if (button.dataset.request === token) button.disabled = false;
  }
}
