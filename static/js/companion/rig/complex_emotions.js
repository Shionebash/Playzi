// Layered complex emotions inspired by molroo-io/molroo-hyori (VAD affect + layered exp3 blending)
// and Open-LLM-VTuber / Project AIRI semantic decoupling from pack-specific filenames.
// Pure ESM, zero DOM dependencies.

export const COMPLEX_EMOTION_RECIPES = Object.freeze({
  awkward: Object.freeze({
    id: "awkward",
    label: "Apuro / Sin palabras",
    slots: Object.freeze([
      Object.freeze({ traits: ["gloom"], weight: 0.32, delayMs: 0, attackMs: 180, releaseTailMs: 260 }),
      Object.freeze({ traits: ["sweat"], weight: 1.0, delayMs: 140, attackMs: 120, releaseTailMs: 420 }),
    ]),
    vadImpulse: Object.freeze({ valence: -0.25, arousal: 0.35, dominance: -0.45 }),
  }),
  scared: Object.freeze({
    id: "scared",
    label: "Susto / Miedo",
    slots: Object.freeze([
      Object.freeze({ traits: ["gloom"], weight: 0.58, delayMs: 0, attackMs: 110, releaseTailMs: 320 }),
      Object.freeze({ traits: ["wide_mouth", "dead_eyes"], weight: 0.5, durationRatio: 0.46, delayMs: 60, attackMs: 120, releaseTailMs: 180 }),
      Object.freeze({ traits: ["sweat"], weight: 1.0, delayMs: 160, attackMs: 110, releaseTailMs: 450 }),
    ]),
    vadImpulse: Object.freeze({ valence: -0.65, arousal: 0.85, dominance: -0.75 }),
  }),
  flustered: Object.freeze({
    id: "flustered",
    label: "Avergonzada / Nerviosa",
    slots: Object.freeze([
      Object.freeze({ traits: ["blush"], weight: 0.85, delayMs: 0, attackMs: 160, releaseTailMs: 480 }),
      Object.freeze({ traits: ["sweat"], weight: 0.8, delayMs: 150, attackMs: 120, releaseTailMs: 280 }),
    ]),
    vadImpulse: Object.freeze({ valence: 0.15, arousal: 0.62, dominance: -0.4 }),
  }),
  nervous_hype: Object.freeze({
    id: "nervous_hype",
    label: "Nervios + Emoción",
    slots: Object.freeze([
      Object.freeze({ traits: ["star_eyes"], weight: 1.0, delayMs: 0, attackMs: 140, releaseTailMs: 220 }),
      Object.freeze({ traits: ["gloom"], weight: 0.22, delayMs: 90, attackMs: 160, releaseTailMs: 300 }),
      Object.freeze({ traits: ["sweat"], weight: 0.85, delayMs: 180, attackMs: 120, releaseTailMs: 420 }),
    ]),
    vadImpulse: Object.freeze({ valence: 0.2, arousal: 0.78, dominance: -0.25 }),
  }),
  deadpan: Object.freeze({
    id: "deadpan",
    label: "Cara de póker",
    slots: Object.freeze([
      Object.freeze({ traits: ["dead_eyes"], weight: 0.9, delayMs: 0, attackMs: 150, releaseTailMs: 260 }),
      Object.freeze({ traits: ["gloom"], weight: 0.45, delayMs: 80, attackMs: 180, releaseTailMs: 340 }),
    ]),
    vadImpulse: Object.freeze({ valence: -0.2, arousal: 0.12, dominance: 0.25 }),
  }),
  starstruck: Object.freeze({
    id: "starstruck",
    label: "Fascinada",
    slots: Object.freeze([
      Object.freeze({ traits: ["star_eyes"], weight: 1.0, delayMs: 0, attackMs: 130, releaseTailMs: 320 }),
      Object.freeze({ traits: ["blush"], weight: 0.45, delayMs: 100, attackMs: 160, releaseTailMs: 460 }),
      Object.freeze({ traits: ["wide_mouth", "fang"], weight: 0.65, durationRatio: 0.64, delayMs: 80, attackMs: 130, releaseTailMs: 200 }),
    ]),
    vadImpulse: Object.freeze({ valence: 0.85, arousal: 0.82, dominance: 0.2 }),
  }),
  melancholic: Object.freeze({
    id: "melancholic",
    label: "Conmovida / Nostálgica",
    slots: Object.freeze([
      Object.freeze({ traits: ["tears"], weight: 0.75, delayMs: 120, attackMs: 240, releaseTailMs: 460 }),
      Object.freeze({ traits: ["gloom"], weight: 0.35, delayMs: 0, attackMs: 220, releaseTailMs: 320 }),
    ]),
    vadImpulse: Object.freeze({ valence: -0.4, arousal: 0.22, dominance: -0.3 }),
  }),
  smug: Object.freeze({
    id: "smug",
    label: "Pícara / Confiada",
    slots: Object.freeze([
      Object.freeze({ traits: ["fang", "happy_eyes"], weight: 0.85, delayMs: 0, attackMs: 140, releaseTailMs: 260 }),
      Object.freeze({ traits: ["blush"], weight: 0.3, delayMs: 100, attackMs: 160, releaseTailMs: 380 }),
    ]),
    vadImpulse: Object.freeze({ valence: 0.55, arousal: 0.45, dominance: 0.7 }),
  }),
});

const _TRAIT_PATTERNS = Object.freeze([
  ["gloom", /gloom|shadow|dark|黑脸|kuro|depress|shock_shadow|sombra/i],
  ["sweat", /sweat|drop|慌张|\base\b|nervous|sudor/i],
  ["blush", /blush|tere|cheek|shy|害羞|sonroj/i],
  ["star_eyes", /\bstar\b|sparkle|kira|magic\s*eyes|estrell/i],
  ["dead_eyes", /dead\s*eyes|\bblank\b|white\s*eyes|白眼|empty|void/i],
  ["tears", /tear|\bcry|crying|哭|\bsad\b|lagrim|llor/i],
  ["happy_eyes", /squinny|smile|happy|wink|\bjoy\b|feliz|guiñ/i],
  ["fang", /fang|smug|mischief|colmill|pícar/i],
  ["wide_mouth", /wide\s*mouth|shock|gasp|open\s*mouth|boca\s*abierta/i],
  ["angry", /angry|anger|\bmad\b|enoj|enfad/i],
]);

function _clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : (v > hi ? hi : v);
}

function _smoothstep(u) {
  const c = u < 0 ? 0 : (u > 1 ? 1 : u);
  return c * c * (3 - 2 * c);
}

export function inferTraitsFromEntry(entry) {
  if (!entry || typeof entry !== "object") return [];
  if (Array.isArray(entry.traits) && entry.traits.length > 0) {
    return entry.traits.map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  }
  const paramText = Array.isArray(entry.params)
    ? entry.params.map((p) => String(p?.id || "")).join(" ")
    : "";
  const haystack = [entry.name, entry.label, entry.hotkeyName, paramText]
    .filter(Boolean)
    .join(" ");
  const out = [];
  for (const [trait, re] of _TRAIT_PATTERNS) {
    if (re.test(haystack)) out.push(trait);
  }
  return out;
}

/**
 * Resolves a semantic complex emotion recipe against an active pack's PlayziCatalog.
 * Guarantees usagePolicy === "auto" and zero overlapping param.id collisions.
 */
export function resolveComplexEmotionRecipe(
  kind,
  expressionCatalog = [],
  { intensity = 0.85, durationSecs = 3.0 } = {},
) {
  const key = String(kind || "").trim().toLowerCase();
  const recipe = COMPLEX_EMOTION_RECIPES[key];
  if (!recipe) return null;

  const safeIntensity = _clamp(Number(intensity), 0.3, 1.0);
  const safeDurationSecs = _clamp(Number(durationSecs), 1.0, 6.5);
  const totalMs = Math.round(safeDurationSecs * 1000);

  const safeEntries = Array.isArray(expressionCatalog)
    ? expressionCatalog.filter(
        (e) =>
          e
          && typeof e === "object"
          && (e.usagePolicy === "auto" || e.usagePolicy === undefined)
          && Array.isArray(e.params)
          && e.params.length > 0,
      )
    : [];

  const enriched = safeEntries.map((entry) => ({
    entry,
    traits: inferTraitsFromEntry(entry),
    paramIds: entry.params.map((p) => String(p?.id || "")).filter(Boolean),
  }));

  const claimedParamIds = new Set();
  const usedNames = new Set();
  const layers = [];

  for (const slot of recipe.slots) {
    let matched = null;
    for (const wantedTrait of slot.traits) {
      // Prefer tear overlays to face replacements that hide the default eyes.
      const pool = wantedTrait === "tears"
        ? [...enriched].sort((a, b) => a.paramIds.length - b.paramIds.length)
        : enriched;
      const candidate = pool.find((item) => {
        if (usedNames.has(item.entry.name)) return false;
        if (!item.traits.includes(wantedTrait)) return false;
        return item.paramIds.every((pid) => !claimedParamIds.has(pid));
      });
      if (candidate) {
        matched = { candidate, trait: wantedTrait };
        break;
      }
    }
    if (!matched) continue;

    const { entry, paramIds } = matched.candidate;
    usedNames.add(entry.name);
    for (const pid of paramIds) claimedParamIds.add(pid);

    const delayMs = Math.min(slot.delayMs || 0, Math.floor(totalMs * 0.25));
    const attackMs = Math.min(slot.attackMs || 150, Math.floor(totalMs * 0.25));
    const releaseMs = Math.min(slot.releaseTailMs || 280, Math.floor(totalMs * 0.35));
    const holdMs = Math.max(0, Math.round(totalMs * (slot.durationRatio ?? 1)) - delayMs - attackMs - releaseMs);

    layers.push({
      name: entry.name,
      label: entry.label || entry.name,
      trait: matched.trait,
      params: entry.params,
      targetWeight: _clamp(slot.weight * safeIntensity, 0.15, 1.0),
      delayMs,
      attackMs,
      holdMs,
      releaseMs,
    });
  }

  return {
    kind: recipe.id,
    label: recipe.label,
    layers,
    vadImpulse: {
      valence: recipe.vadImpulse.valence * safeIntensity,
      arousal: recipe.vadImpulse.arousal * safeIntensity,
      dominance: recipe.vadImpulse.dominance * safeIntensity,
    },
    durationSecs: safeDurationSecs,
    intensity: safeIntensity,
    microActing: recipe.id,
  };
}

// Retire from the current weight, even during attack. Pending layers never start.
export function fadeOutLayer(layer, nowMs) {
  const elapsed = nowMs - layer.startedAt;
  const weight = evaluateLayerEnvelope(layer, elapsed) * layer.targetWeight;
  if (weight <= 0.001) return false;
  const remaining = layer.delayMs + layer.attackMs + layer.holdMs + layer.releaseMs - elapsed;
  if (remaining > 220 || elapsed < layer.delayMs + layer.attackMs + layer.holdMs) {
    Object.assign(layer, { startedAt: nowMs, targetWeight: weight,
      delayMs: 0, attackMs: 0, holdMs: 0, releaseMs: Math.min(220, remaining) });
  }
  return true;
}

/**
 * Evaluates a staggered smoothstep ADSR envelope in [0, 1].
 */
export function evaluateLayerEnvelope(layer, elapsedMs) {
  if (!layer || !Number.isFinite(elapsedMs)) return 0;
  const delay = Math.max(0, Number(layer.delayMs) || 0);
  const attack = Math.max(0, Number(layer.attackMs) || 0);
  const hold = Math.max(0, Number(layer.holdMs) || 0);
  const release = Math.max(1, Number(layer.releaseMs) || 1);

  if (elapsedMs < delay) return 0;
  const t = elapsedMs - delay;
  if (t < attack) return _smoothstep(t / attack);
  if (t < attack + hold) return 1;
  const relT = t - attack - hold;
  if (relT < release) return 1 - _smoothstep(relT / release);
  return 0;
}

export function listSupportedComplexEmotions(expressionCatalog = []) {
  return Object.keys(COMPLEX_EMOTION_RECIPES).map((id) => {
    const resolved = resolveComplexEmotionRecipe(id, expressionCatalog, { intensity: 1.0, durationSecs: 3.0 });
    const matchedLayers = resolved ? resolved.layers.map((l) => l.name) : [];
    return {
      id,
      label: COMPLEX_EMOTION_RECIPES[id].label,
      matchedLayers,
      hasVisualLayers: matchedLayers.length > 0,
    };
  });
}
