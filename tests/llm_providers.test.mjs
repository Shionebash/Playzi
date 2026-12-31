import test from "node:test";
import assert from "node:assert/strict";
import {
  providerOptions, providerProfile, selectProvider, fetchCatalog, readEndpoint,
} from "../static/js/companion/llm_providers.js";

const legacy = { provider: "openai_compatible", baseUrl: "http://localhost:11434/v1", model: "local-user", hasApiKey: true };
const saved = { baseUrl: "https://api.groq.com/openai/v1", model: "my-model", hasApiKey: true };

test("existing profiles stay reachable and cloud models require an explicit choice", () => {
  const options = providerOptions(legacy);
  for (const id of ["groq", "gemini", "openai", "openrouter", "xai"]) {
    assert.match(options[id][1], /^https:/);
    assert.equal(providerProfile(legacy, id).model, "");
  }
  assert.equal(providerProfile(legacy, "openai_compatible"), legacy);
  const next = { ...saved, provider: "groq", profiles: { openai_compatible: legacy } };
  assert.ok(providerOptions(next).openai_compatible);
  assert.equal(providerProfile(next, "openai_compatible"), legacy);
});

test("switching providers clears typed secrets and invalidates a pending catalog", async t => {
  const fields = {};
  for (const key of ["Provider","ApiKey","Model","BaseUrl","Refresh","Status","Catalog","Clear"]) {
    fields["companionLlm" + key] = {
      dataset: {}, value: "", isConnected: true, options: [],
      replaceChildren() { this.options = []; },
      add(option) { this.options.push(option); },
    };
  }
  globalThis.document = { getElementById: id => fields[id], querySelectorAll: () => [] };
  globalThis.Option = class { constructor(label, id) { this.label = label; this.value = id; } };
  t.after(() => { delete globalThis.document; delete globalThis.Option; });
  const cfg = { ...legacy, profiles: { groq: saved } };
  selectProvider(cfg, "openai_compatible");
  fields.companionLlmApiKey.value = "typed";
  let finish;
  const pending = fetchCatalog({ post: () => new Promise(resolve => { finish = resolve; }) });
  selectProvider(cfg, "groq");
  finish({ models: [{ id: "old" }] });
  await pending;
  assert.equal(readEndpoint().apiKey, "");
  assert.equal(readEndpoint().model, "my-model");
  assert.equal(fields.companionLlmCatalog.options.length, 0);
  await fetchCatalog({ post: async (path, { llm }) => {
    assert.equal(path, "/api/companion/assistant/models");
    assert.equal(llm.provider, "groq");
    return { models: [{ id: "new", vision: true }] };
  }});
  assert.equal(fields.companionLlmCatalog.options[1].value, "new");
  assert.match(fields.companionLlmCatalog.options[1].label, /Visión/);
  assert.equal(readEndpoint().model, "my-model");
});
