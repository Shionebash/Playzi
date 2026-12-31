import assert from "node:assert/strict";
import test from "node:test";

import {
  LIVE2D_PARAM_ALIASES,
  buildCapabilityProfile,
  classifyLive2DAnimations,
  resolveLive2DParamMap,
  scaleCanonicalParam,
} from "../static/js/companion/bridge/rig_capabilities.js";

const EXPECTED_CHANNELS = [
  "angleX", "angleY", "angleZ",
  "bodyX", "bodyY", "bodyZ",
  "eyeLOpen", "eyeROpen", "eyeLSmile", "eyeRSmile",
  "eyeBallX", "eyeBallY", "eyeBallForm",
  "browLY", "browRY", "browLAngle", "browRAngle",
  "mouthOpenY", "mouthForm", "cheek", "breath", "hairFront",
];

test("LIVE2D_PARAM_ALIASES defines all 22 base channels", () => {
  assert.deepEqual(Object.keys(LIVE2D_PARAM_ALIASES), EXPECTED_CHANNELS);
  assert.equal(Object.keys(LIVE2D_PARAM_ALIASES).length, 22);
});

test("resolveLive2DParamMap supports Cubism 4, Cubism 2/3, and custom aliases", () => {
  // Cubism 4 layout (_model.parameters.*)
  const cubism4 = {
    _model: {
      parameters: {
        ids: [
          "ParamAngleX", "ParamAngleY", "ParamAngleZ",
          "ParamBodyAngleX", "ParamEyeLOpen", "ParamEyeROpen",
          "ParamMouthOpenY", "ParamCheek", "ParamBreath",
        ],
        minimumValues: new Float32Array([-45, -30, -30, -15, 0, 0, 0, 0, 0]),
        maximumValues: new Float32Array([45, 30, 30, 15, 1.2, 1.2, 1, 1, 1]),
        defaultValues: new Float32Array([0, 0, 0, 0, 1, 1, 0, 0, 0]),
      },
    },
  };
  const map4 = resolveLive2DParamMap(cubism4);
  assert.equal(map4.totalBaseChannels, 22);
  assert.equal(map4.detectedCount, 9);
  assert.equal(map4.channels.get("angleX").min, -45);
  assert.equal(map4.channels.get("angleX").max, 45);
  assert.ok(Math.abs(map4.channels.get("eyeLOpen").max - 1.2) < 1e-6);
  assert.equal(map4.channels.get("eyeLOpen").matchType, "exact");
  assert.ok(map4.missingChannels.includes("hairFront"));

  // Cubism 2/3 layout (_parameterIds) + custom aliases + case-insensitive fallback
  const cubism2 = {
    _parameterIds: [
      "PARAM_ANGLE_X", "ParamAngle_Y", "PARAM_CHEEK", "ParamTere",
      "ParamMouthOpen", "ParamSmile", "paramhairfrontswing",
    ],
    _parameterMinimumValues: [-30, -25, 0, 0, 0, 0, -2],
    _parameterMaximumValues: [30, 25, 1, 1, 2, 1, 2],
    _parameterDefaultValues: [0, 0, 0, 0, 0, 0, 0],
  };
  const map2 = resolveLive2DParamMap(cubism2);
  assert.equal(map2.channels.get("angleX").id, "PARAM_ANGLE_X");
  assert.equal(map2.channels.get("angleY").id, "ParamAngle_Y");
  assert.equal(map2.channels.get("cheek").id, "PARAM_CHEEK");
  assert.equal(map2.channels.get("mouthOpenY").id, "ParamMouthOpen");
  assert.equal(map2.channels.get("mouthOpenY").max, 2);
  assert.equal(map2.channels.get("eyeLSmile").id, "ParamSmile");
  assert.equal(map2.channels.get("hairFront").id, "paramhairfrontswing");
  assert.equal(map2.channels.get("hairFront").matchType, "ci");

  // Custom community alias ParamBlush and getter fallback
  const getterOnly = {
    getParameterCount: () => 2,
    getParameterId: (i) => ["ParamBlush", "ParamMouthOpen_Y"][i],
  };
  const mapG = resolveLive2DParamMap(getterOnly);
  assert.equal(mapG.detectedCount, 2);
  assert.equal(mapG.channels.get("cheek").id, "ParamBlush");
  assert.equal(mapG.channels.get("mouthOpenY").id, "ParamMouthOpen_Y");
});

test("scaleCanonicalParam scales non-standard ranges and guards degenerate values", () => {
  assert.equal(scaleCanonicalParam({ min: -45, max: 45, default: 0 }, 0.5, [-1, 1]), 22.5);
  assert.equal(scaleCanonicalParam({ min: -45, max: 45, default: 0 }, 2.0, [-1, 1]), 45);
  assert.equal(scaleCanonicalParam({ min: -45, max: 45, default: 0 }, -2.0, [-1, 1]), -45);
  assert.equal(scaleCanonicalParam({ min: 0, max: 2, default: 0 }, 0.5, [0, 1]), 1);
  assert.equal(scaleCanonicalParam({ min: 0, max: 1, default: 0.25 }, NaN, [0, 1]), 0.25);
  assert.equal(scaleCanonicalParam({ min: 5, max: 5, default: 5 }, 0.5, [-1, 1]), 5);
  assert.equal(scaleCanonicalParam({ min: 10, max: 2, default: 2 }, 0.5, [-1, 1]), 10);
});

test("classifyLive2DAnimations classifies EN/JP/ZH/ES, honors overrides, and detects unmapped items", () => {
  const result = classifyLive2DAnimations({
    expressionDefs: [
      { Name: "笑顔", File: "exp_smile.exp3.json" },
      { Name: "照れ", File: "terete.exp3.json" },
      { Name: "害羞", File: "haixiu.exp3.json" },
      { Name: "sorpresa", File: "exp_wow.exp3.json" },
      { Name: "ウィンク", File: "wink.exp3.json" },
      { Name: "ドヤ", File: "cool.exp3.json" },
      { Name: "exp_01", File: "exp_01.exp3.json" },
      { Name: "exp_02", File: "exp_02.exp3.json" },
      { Name: "眠い", File: "sleep.exp3.json" },
      { Name: "キラキラ", File: "star.exp3.json" },
      { Name: "真剣", File: "focus.exp3.json" },
      { Name: "通常", File: "normal.exp3.json" },
    ],
    motionDefs: {
      Idle: [{ File: "motions/idle_01.motion3.json" }],
      TapBody: [{ File: "motions/wave.motion3.json" }],
      Think: [{ File: "motions/疑問.motion3.json" }],
      CustomUnmapped: [{ File: "motions/m_99.motion3.json" }],
    },
    overrides: {
      expressionMap: {
        shy: "exp_02",
        confused: ["exp_pout_missing"],
      },
      motionMap: {
        party: "m_99",
      },
    },
  });

  assert.equal(result.hasExpressions, true);
  assert.equal(result.hasMotions, true);
  assert.ok(result.expressionBuckets.hype.includes("笑顔"));
  assert.ok(result.expressionBuckets.shy.includes("照れ"));
  assert.ok(result.expressionBuckets.shy.includes("害羞"));
  assert.ok(result.expressionBuckets.shy.includes("exp_02"));
  assert.ok(result.expressionBuckets.surprised.includes("sorpresa"));
  assert.ok(result.expressionBuckets.wink.includes("ウィンク"));
  assert.ok(result.expressionBuckets.dj.includes("ドヤ"));
  assert.ok(result.expressionBuckets.sleep.includes("眠い"));
  assert.ok(result.expressionBuckets.party.includes("キラキラ"));
  assert.ok(result.expressionBuckets.focus.includes("真剣"));
  assert.ok(result.expressionBuckets.default.includes("通常"));

  assert.ok(result.motionBuckets.idle.includes("Idle"));
  assert.ok(result.motionBuckets.tap.includes("TapBody"));
  assert.ok(result.motionBuckets.thinking.includes("Think"));
  assert.ok(result.motionBuckets.party.includes("CustomUnmapped"));

  assert.deepEqual(result.unmappedExpressions, ["exp_01"]);
  assert.deepEqual(result.unmappedMotions, []);
  assert.equal(result.mappedExpressionCount, 11);
});

test("buildCapabilityProfile returns a JSON-serializable summary", () => {
  const paramMap = resolveLive2DParamMap({
    _parameterIds: ["ParamAngleX", "ParamCheek"],
  });
  const animations = classifyLive2DAnimations({
    expressionDefs: [{ Name: "happy" }, { Name: "exp_01" }],
    motionDefs: { Idle: [{ File: "idle.motion3.json" }] },
  });
  const profile = buildCapabilityProfile({
    engine: "live2d",
    packId: "miku_pack",
    paramMap,
    animations,
  });

  const roundTrip = JSON.parse(JSON.stringify(profile));
  assert.equal(roundTrip.engine, "live2d");
  assert.equal(roundTrip.packId, "miku_pack");
  assert.equal(roundTrip.paramsDetected, 2);
  assert.equal(roundTrip.paramsTotal, 22);
  assert.equal(roundTrip.missingParams.length, 20);
  assert.equal(roundTrip.hasMotions, true);
  assert.equal(roundTrip.hasExpressions, true);
  assert.deepEqual(roundTrip.unmappedExpressions, ["exp_01"]);
  assert.equal(roundTrip.mappedExpressionCount, 1);
  assert.equal(typeof roundTrip.updatedAt, "number");
});

test("classifyLive2DAnimations excludes Crying/Dead Eyes from confused and poses from tap", () => {
  const result = classifyLive2DAnimations({
    expressionDefs: [
      { Name: "Crying", File: "Crying.exp3.json" },
      { Name: "Dead Eyes", File: "Dead Eyes.exp3.json" },
      { Name: "Gloom", File: "Gloom.exp3.json" },
      { Name: "Open Arms", File: "Open Arms.exp3.json" },
      { Name: "Sweat Drop", File: "Sweat Drop.exp3.json" },
      { Name: "Blush", File: "Blush.exp3.json" },
    ],
    catalog: {
      expressions: [
        { name: "Crying", category: "face", usagePolicy: "auto", label: "llorando", sideEffects: [], params: [] },
        { name: "Dead Eyes", category: "face", usagePolicy: "auto", label: "ojos apagados", sideEffects: [], params: [] },
        { name: "Gloom", category: "face", usagePolicy: "auto", label: "desánimo / sombra", sideEffects: [], params: [] },
        { name: "Open Arms", category: "pose", usagePolicy: "on_request", label: "brazos abiertos", sideEffects: ["outfit"], params: [] },
        { name: "Sweat Drop", category: "face", usagePolicy: "auto", label: "nerviosa / sudor", sideEffects: [], params: [] },
        { name: "Blush", category: "face", usagePolicy: "auto", label: "sonrojo", sideEffects: [], params: [] },
      ],
    },
  });
  assert.ok(!result.expressionBuckets.confused.includes("Crying"));
  assert.ok(!result.expressionBuckets.confused.includes("Dead Eyes"));
  assert.ok(!result.expressionBuckets.confused.includes("Gloom"));
  assert.ok(result.expressionBuckets.confused.includes("Sweat Drop"));
  assert.ok(!result.expressionBuckets.tap.includes("Open Arms"));
  assert.ok(result.expressionBuckets.shy.includes("Blush"));
});
