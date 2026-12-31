import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateLayerEnvelope,
  listSupportedComplexEmotions,
  resolveComplexEmotionRecipe,
} from "../static/js/companion/rig/complex_emotions.js";
import { normalizeComplexEmotion } from "../static/js/companion/bridge/contract.js";
import { MascotEmotionEngine } from "../static/js/companion/rig/mascot_emotion.js";

const RETRYNOWMIKU_CATALOG = [
  {
    name: "Gloom",
    label: "desánimo / sombra",
    usagePolicy: "auto",
    traits: ["gloom"],
    params: [{ id: "ParamGloom", value: 1, blend: "Add" }],
  },
  {
    name: "Sweat Drop",
    label: "nerviosa / sudor",
    usagePolicy: "auto",
    traits: ["sweat"],
    params: [{ id: "ParamSweat", value: 1, blend: "Add" }],
  },
  {
    name: "Star",
    label: "ojos con estrellas",
    usagePolicy: "auto",
    traits: ["star_eyes"],
    params: [{ id: "ParamStarEye", value: 1, blend: "Add" }],
  },
  {
    name: "Dead Eyes",
    label: "ojos apagados",
    usagePolicy: "auto",
    traits: ["dead_eyes"],
    params: [{ id: "ParamStarEye", value: 1, blend: "Add" }], // collides intentionally with Star
  },
  {
    name: "Blush",
    label: "sonrojo",
    usagePolicy: "auto",
    traits: ["blush"],
    params: [{ id: "ParamBlush", value: 1, blend: "Add" }],
  },
  {
    name: "axe",
    label: "hacha",
    usagePolicy: "on_request",
    traits: ["gloom", "sweat"], // must NEVER be auto-picked
    params: [{ id: "ParamAxe", value: 1, blend: "Add" }],
  },
];

test("resolveComplexEmotionRecipe layers orthogonal traits and skips on_request props", () => {
  const nervous = resolveComplexEmotionRecipe("nervous_hype", RETRYNOWMIKU_CATALOG, {
    intensity: 0.9,
    durationSecs: 3.0,
  });
  assert.ok(nervous);
  assert.deepEqual(
    nervous.layers.map((l) => l.name),
    ["Star", "Gloom", "Sweat Drop"],
  );
  assert.ok(nervous.layers[0].delayMs < nervous.layers[1].delayMs);
  assert.ok(nervous.layers[1].delayMs < nervous.layers[2].delayMs);
  assert.ok(nervous.layers.every((l) => l.name !== "axe"));
});

test("resolveComplexEmotionRecipe drops colliding param.id layers", () => {
  const collidingCatalog = [
    {
      name: "EyeStar",
      usagePolicy: "auto",
      traits: ["star_eyes"],
      params: [{ id: "ParamEyeStyle", value: 1, blend: "Add" }],
    },
    {
      name: "ShadowSameParam",
      usagePolicy: "auto",
      traits: ["gloom"],
      params: [{ id: "ParamEyeStyle", value: 0.5, blend: "Add" }],
    },
    {
      name: "Sweat",
      usagePolicy: "auto",
      traits: ["sweat"],
      params: [{ id: "ParamSweat", value: 1, blend: "Add" }],
    },
  ];
  const resolved = resolveComplexEmotionRecipe("nervous_hype", collidingCatalog);
  assert.deepEqual(
    resolved.layers.map((l) => l.name),
    ["EyeStar", "Sweat"],
  );
});

test("evaluateLayerEnvelope produces smooth staggered ADSR in [0, 1]", () => {
  const layer = { delayMs: 100, attackMs: 200, holdMs: 500, releaseMs: 200 };
  assert.equal(evaluateLayerEnvelope(layer, 50), 0);
  assert.equal(evaluateLayerEnvelope(layer, 100), 0);
  const midAttack = evaluateLayerEnvelope(layer, 200);
  assert.ok(midAttack > 0.4 && midAttack < 0.6);
  assert.equal(evaluateLayerEnvelope(layer, 450), 1);
  const midRelease = evaluateLayerEnvelope(layer, 900);
  assert.ok(midRelease > 0.4 && midRelease < 0.6);
  assert.equal(evaluateLayerEnvelope(layer, 1050), 0);
});

test("normalizeComplexEmotion handles Spanish and English synonyms", () => {
  assert.equal(normalizeComplexEmotion("sin palabras"), "awkward");
  assert.equal(normalizeComplexEmotion("Susto"), "scared");
  assert.equal(normalizeComplexEmotion("cara de poker"), "deadpan");
  assert.equal(normalizeComplexEmotion("avergonzada"), "flustered");
  assert.equal(normalizeComplexEmotion("none"), null);
  assert.equal(normalizeComplexEmotion("unknown_xyz"), null);
});

test("listSupportedComplexEmotions reflects pack capability and MascotEmotionEngine applies VAD impulse", () => {
  const list = listSupportedComplexEmotions(RETRYNOWMIKU_CATALOG);
  const scared = list.find((e) => e.id === "scared");
  assert.ok(scared?.hasVisualLayers);
  assert.ok(scared.matchedLayers.includes("Gloom"));

  const engine = new MascotEmotionEngine();
  const base = engine.step(0.1, { mood: "idle", isPlaying: false });
  const baseDom = base.dominance;
  const baseBreath = base.breathRate;
  engine.applyAffectImpulse({ valence: -0.7, arousal: 0.9, dominance: -0.8, durationSecs: 2.0 });
  let after = null;
  for (let i = 0; i < 10; i++) {
    after = engine.step(0.1, { mood: "idle", isPlaying: false });
  }
  assert.ok(after.dominance < baseDom, "dominance should drop during scared impulse");
  assert.ok(after.breathRate > baseBreath, "breathRate should rise under high arousal + low dominance");
});

test("interrupting nervous hype cancels pending layers and fades from the current weight", async () => {
  const { fadeOutLayer } = await import("../static/js/companion/rig/complex_emotions.js");
  const { layers } = resolveComplexEmotionRecipe("nervous_hype", RETRYNOWMIKU_CATALOG);
  for (const layer of layers) layer.startedAt = 0;
  const star = layers[0];
  const weight = evaluateLayerEnvelope(star, 70) * star.targetWeight;
  assert.deepEqual(layers.filter(layer => fadeOutLayer(layer, 70)), [star]);
  assert.equal(evaluateLayerEnvelope(star, 0) * star.targetWeight, weight);
  assert.ok(evaluateLayerEnvelope(star, 110) * star.targetWeight < weight);
  assert.equal(evaluateLayerEnvelope(star, 220), 0);
});

test("short reactions finish all layers within their duration", () => {
  for (const { id } of listSupportedComplexEmotions(RETRYNOWMIKU_CATALOG)) {
    const { layers } = resolveComplexEmotionRecipe(id, RETRYNOWMIKU_CATALOG, { durationSecs: 1 });
    for (const layer of layers) assert.equal(evaluateLayerEnvelope(layer, 1000), 0, id);
  }
});

test("melancholy prefers independent tears over a replacement face", () => {
  const { layers } = resolveComplexEmotionRecipe("melancholic", [
    { name: "Crying", traits: ["tears"], params: [{ id: "HideDefault" }, { id: "Crying" }] },
    { name: "Tears", traits: ["tears"], params: [{ id: "Tears" }] },
  ]);
  assert.equal(layers[0].name, "Tears");
});

test("startled and fascinated mouths relax before the rest of the face", () => {
  const catalog = [...RETRYNOWMIKU_CATALOG, {
    name: "Wide Mouth", traits: ["wide_mouth"], params: [{ id: "WideMouth" }],
  }];
  for (const kind of ["scared", "starstruck"]) {
    const { layers } = resolveComplexEmotionRecipe(kind, catalog, { durationSecs: 3 });
    const mouth = layers.find(layer => layer.name === "Wide Mouth");
    assert.ok(evaluateLayerEnvelope(mouth, 500) > 0);
    assert.equal(evaluateLayerEnvelope(mouth, 2100), 0);
    assert.ok(layers.some(layer => evaluateLayerEnvelope(layer, 2100) > 0));
  }
});
