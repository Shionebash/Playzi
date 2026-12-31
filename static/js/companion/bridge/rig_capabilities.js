/**
 * Live2D parameter alias resolution, range scaling, multi-language animation
 * classification, and rig capability profiling.
 * Pure ESM, zero DOM dependencies.
 */

import { CANONICAL_GESTURES, CANONICAL_MOODS } from "./contract.js";
import { listSupportedComplexEmotions } from "../rig/complex_emotions.js";

export const LIVE2D_PARAM_ALIASES = Object.freeze({
  angleX: Object.freeze({
    aliases: ["ParamAngleX", "PARAM_ANGLE_X", "ParamAngle_X", "ParamHeadAngleX", "AngleX"],
    min: -30,
    max: 30,
    default: 0,
  }),
  angleY: Object.freeze({
    aliases: ["ParamAngleY", "PARAM_ANGLE_Y", "ParamAngle_Y", "ParamHeadAngleY", "AngleY"],
    min: -30,
    max: 30,
    default: 0,
  }),
  angleZ: Object.freeze({
    aliases: ["ParamAngleZ", "PARAM_ANGLE_Z", "ParamAngle_Z", "ParamHeadAngleZ", "AngleZ"],
    min: -30,
    max: 30,
    default: 0,
  }),
  bodyX: Object.freeze({
    aliases: ["ParamBodyAngleX", "PARAM_BODY_ANGLE_X", "ParamBodyAngle_X", "ParamBodyX", "PARAM_BODY_X", "BodyAngleX"],
    min: -10,
    max: 10,
    default: 0,
  }),
  bodyY: Object.freeze({
    aliases: ["ParamBodyAngleY", "PARAM_BODY_ANGLE_Y", "ParamBodyAngle_Y", "ParamBodyY", "PARAM_BODY_Y", "BodyAngleY"],
    min: -10,
    max: 10,
    default: 0,
  }),
  bodyZ: Object.freeze({
    aliases: ["ParamBodyAngleZ", "PARAM_BODY_ANGLE_Z", "ParamBodyAngle_Z", "ParamBodyZ", "PARAM_BODY_Z", "BodyAngleZ"],
    min: -10,
    max: 10,
    default: 0,
  }),
  eyeLOpen: Object.freeze({
    aliases: ["ParamEyeLOpen", "PARAM_EYE_L_OPEN", "ParamEyeL_Open", "ParamEyeOpenL", "EyeLOpen"],
    min: 0,
    max: 1,
    default: 1,
  }),
  eyeROpen: Object.freeze({
    aliases: ["ParamEyeROpen", "PARAM_EYE_R_OPEN", "ParamEyeR_Open", "ParamEyeOpenR", "EyeROpen"],
    min: 0,
    max: 1,
    default: 1,
  }),
  eyeLSmile: Object.freeze({
    aliases: ["ParamEyeLSmile", "PARAM_EYE_L_SMILE", "ParamEyeL_Smile", "ParamSmileEyeL", "ParamSmile", "EyeLSmile"],
    min: 0,
    max: 1,
    default: 0,
  }),
  eyeRSmile: Object.freeze({
    aliases: ["ParamEyeRSmile", "PARAM_EYE_R_SMILE", "ParamEyeR_Smile", "ParamSmileEyeR", "ParamSmile", "EyeRSmile"],
    min: 0,
    max: 1,
    default: 0,
  }),
  eyeBallX: Object.freeze({
    aliases: ["ParamEyeBallX", "PARAM_EYE_BALL_X", "ParamEyeBall_X", "ParamEyeballX", "PARAM_EYEBALL_X", "EyeBallX"],
    min: -1,
    max: 1,
    default: 0,
  }),
  eyeBallY: Object.freeze({
    aliases: ["ParamEyeBallY", "PARAM_EYE_BALL_Y", "ParamEyeBall_Y", "ParamEyeballY", "PARAM_EYEBALL_Y", "EyeBallY"],
    min: -1,
    max: 1,
    default: 0,
  }),
  eyeBallForm: Object.freeze({
    aliases: ["ParamEyeBallForm", "PARAM_EYE_BALL_FORM", "ParamEyeBall_Form", "ParamEyeballForm", "EyeBallForm"],
    min: -1,
    max: 1,
    default: 0,
  }),
  browLY: Object.freeze({
    aliases: ["ParamBrowLY", "PARAM_BROW_L_Y", "ParamBrowL_Y", "BrowLY"],
    min: -1,
    max: 1,
    default: 0,
  }),
  browRY: Object.freeze({
    aliases: ["ParamBrowRY", "PARAM_BROW_R_Y", "ParamBrowR_Y", "BrowRY"],
    min: -1,
    max: 1,
    default: 0,
  }),
  browLAngle: Object.freeze({
    aliases: ["ParamBrowLAngle", "PARAM_BROW_L_ANGLE", "ParamBrowL_Angle", "BrowLAngle"],
    min: -1,
    max: 1,
    default: 0,
  }),
  browRAngle: Object.freeze({
    aliases: ["ParamBrowRAngle", "PARAM_BROW_R_ANGLE", "ParamBrowR_Angle", "BrowRAngle"],
    min: -1,
    max: 1,
    default: 0,
  }),
  mouthOpenY: Object.freeze({
    aliases: ["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y", "ParamMouthOpen_Y", "ParamMouthOpen", "PARAM_MOUTH_OPEN", "MouthOpenY"],
    min: 0,
    max: 1,
    default: 0,
  }),
  mouthForm: Object.freeze({
    aliases: ["ParamMouthForm", "PARAM_MOUTH_FORM", "ParamMouth_Form", "ParamMouthSmile", "MouthForm"],
    min: -1,
    max: 1,
    default: 0,
  }),
  cheek: Object.freeze({
    aliases: ["ParamCheek", "PARAM_CHEEK", "ParamTere", "PARAM_TERE", "ParamBlush", "PARAM_BLUSH", "ParamCheekBlush", "Blush", "sideBlush", "ParamCheek2", "Cheek"],
    min: 0,
    max: 1,
    default: 0,
  }),
  breath: Object.freeze({
    aliases: ["ParamBreath", "PARAM_BREATH", "Param_Breath", "Breath"],
    min: 0,
    max: 1,
    default: 0,
  }),
  hairFront: Object.freeze({
    aliases: ["ParamHairFront", "PARAM_HAIR_FRONT", "ParamHair_Front", "ParamHairFrontSwing", "ParamFrontHair", "HairFront"],
    min: -1,
    max: 1,
    default: 0,
  }),
});

const TOTAL_BASE_CHANNELS = Object.keys(LIVE2D_PARAM_ALIASES).length;

const ALL_BUCKETS = Object.freeze([
  ...new Set([...CANONICAL_MOODS, ...CANONICAL_GESTURES, "default"]),
]);

const PROP_EXPRESSION_BLOCKLIST_RE = /(?:\b(?:axe|baseball\s*bat|baton|stun\s*baton|crowbar|hammer|hoe|knife|utility\s*knife|pliers|saw|scissors|shovel|wrench|watermark|staff|behind\s*back|pink\s*paint|school\s*uniform|yandere|hand\s*on\s*chest|open\s*arms?)\b|伞)/i;
const OUTFIT_EXPR_RE = /\b(?:school\s*uniform|uniform|outfit|costume|cloth|dress|coat|jacket|glasses|hat)\b/i;
const POSE_EXPR_RE = /\b(?:hand\s*on\s*chest|open\s*arms?|hold\s*staff|overhead\s*staff|pose)\b/i;
const UTILITY_EXPR_RE = /\b(?:watermark|copyright|credit|debug)\b/i;

function inferHeuristicCategory(name) {
  const s = String(name ?? "").trim();
  if (!s) return "face";
  if (UTILITY_EXPR_RE.test(s)) return "utility";
  if (POSE_EXPR_RE.test(s)) return "pose";
  if (OUTFIT_EXPR_RE.test(s) && !/magic\s*eyes/i.test(s)) return "outfit";
  if (PROP_EXPRESSION_BLOCKLIST_RE.test(s) && !/yandere/i.test(s)) return "prop";
  return "face";
}

function inferHeuristicPolicy(name, category, sideEffects = []) {
  if (category === "utility") return "hidden";
  if (category === "pose" || category === "prop" || category === "outfit") return "on_request";
  if (Array.isArray(sideEffects) && sideEffects.includes("outfit")) return "on_request";
  if (/\byandere\b/i.test(String(name ?? ""))) return "on_request";
  return "auto";
}

function inferHeuristicLabel(name) {
  const raw = String(name ?? "").trim();
  const t = raw.toLowerCase();
  if (t.includes("side blush") || t.includes("sideblush")) return "sonrojo suave";
  if (t.includes("blush") || raw.includes("害羞") || raw.includes("脸红")) return "sonrojo";
  if (t.includes("squinny") || t.includes("squint") || raw.includes("><")) return "ojos felices ><";
  if (t.includes("fanged smile")) return "sonrisa traviesa";
  if (t.includes("wide mouth")) return "sorpresa";
  if (t.includes("star") || raw.includes("星")) return "ojos con estrellas";
  if (t.includes("sweat")) return "nerviosa / sudor";
  if (t.includes("gloom")) return "desánimo / sombra";
  if (t.includes("tears")) return "ojos llorosos";
  if (t.includes("crying") || t === "cry" || raw.includes("哭")) return "llorando";
  if (t.includes("dead eye")) return "ojos apagados";
  if (t.includes("white eye") || raw.includes("白眼")) return "ojos en blanco";
  if (raw.includes("黑脸")) return "cara sombría";
  if (raw.includes("慌张")) return "sorprendida / nerviosa";
  if (t.includes("hand on chest")) return "mano en el pecho";
  if (t.includes("open arm")) return "brazos abiertos";
  if (t.includes("school uniform")) return "uniforme escolar";
  if (t.includes("uniform magic eyes")) return "ojos mágicos (uniforme)";
  if (t.includes("watermark")) return "marca de agua";
  if (t.includes("angry")) return "enojada";
  if (t.includes("happy") || t.includes("smile")) return "feliz";
  if (t.includes("wink")) return "guiño";
  return raw.replace(/[_-]+/g, " ").trim();
}

export function filterSafeAvatarExpressions(allExpressions, limit = 16, expressionCatalog = null) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 16;
  const out = [];
  if (Array.isArray(expressionCatalog) && expressionCatalog.length > 0) {
    for (const entry of expressionCatalog) {
      if (!entry || entry.usagePolicy !== "auto") continue;
      const name = String(entry.name ?? "").trim();
      if (!name) continue;
      out.push(name);
      if (out.length >= cap) break;
    }
    return out;
  }
  if (!Array.isArray(allExpressions)) return [];
  for (const raw of allExpressions) {
    const name = String(raw ?? "").trim();
    if (!name || PROP_EXPRESSION_BLOCKLIST_RE.test(name)) continue;
    if (OUTFIT_EXPR_RE.test(name)) continue;
    out.push(name);
    if (out.length >= cap) break;
  }
  return out;
}

// Multi-language weighted keyword rules (EN + JP kanji/kana/romaji + ZH + ES).
const BUCKET_RULES = Object.freeze({
  hype: [
    [/(happy|smile|joy|laugh|cheer|excited|fun|genki|feliz|alegre|sonrisa|squinny|squint|fanged\s*smile|笑顔|えがお|笑い|开心|微笑|高兴|笑)/i, 3],
    [/(hype|dance|jump|baila|celebrat)/i, 2],
  ],
  party: [
    [/(party|star|sparkle|celebrate|fiesta|星|キラキラ|きらきら|庆祝|派对|星星)/i, 3],
    [/(rave|disco|festival)/i, 2],
  ],
  shy: [
    [/(shy|blush|terete|embarrass|timido|sonrojo|照れ|てれ|赤面|頬染め|害羞|脸红)/i, 4],
    [/(love|heart|cute|amor|corazon|ハート|好き|爱心|心动)/i, 3],
  ],
  pet: [
    [/(headpat|cuddle|caricia|acarici|なで|撫で|摸头|亲昵)/i, 4],
    [/(\bpat\b|\bpet\b|rub|squinny|squint)/i, 3],
    [/(love|heart|ハート|好き|爱心)/i, 2],
  ],
  sleep: [
    [/(sleep|tired|drowsy|yawn|night|dormir|sueno|cansado|keshui|眠|ねむ|疲れ|睡|休息)/i, 4],
    [/(close|困)/i, 2],
    [/(calm|relax|soft)/i, 1],
  ],
  thinking: [
    [/(think|wonder|question|curious|ponder|pensar|duda|haoqi|考え|かんがえ|はてな|疑問|思考|疑问)/i, 4],
  ],
  loading: [
    [/(load|search|buscand|sintoniz|加载|搜索)/i, 4],
    [/(question|wait|はてな|疑問|疑问)/i, 1],
  ],
  confused: [
    [/(confus|pout|frown|sweat|yaotou|duda|ぷん|ジト目|疑问|委屈)/i, 4],
  ],
  surprised: [
    [/(surpris|shock|gasp|wow|amazed|sorpres|wide\s*mouth|慌张|紧张|驚|びっくり|惊讶|吃惊|震惊)/i, 4],
  ],
  wink: [
    [/(wink|guino|ウィンク|ウインク|眨眼)/i, 4],
    [/(blink)/i, 2],
  ],
  dj: [
    [/(cool|smug|confident|glasses|sunglass|mic|\bdj\b|ドヤ|クール|酷|得意)/i, 4],
  ],
  chill: [
    [/(calm|relax|soft|gentle|peace|tranquil|穏やか|安心|平静|放松)/i, 3],
    [/(chill|cozy|mellow|suave)/i, 2],
  ],
  focus: [
    [/(serious|focus|determin|concentr|真剣|集中|认真|专注)/i, 4],
  ],
  idle: [
    [/(idle|breath|wait|stand|loop|待機|待机)/i, 3],
    [/(default|normal|neutral|通常|默认|正常)/i, 2],
  ],
  default: [
    [/(default|normal|neutral|通常|默认|正常)/i, 3],
    [/(idle|待機|待机)/i, 1],
  ],
  nod: [
    [/(nod|agree|affirm|asentir|うなず|頷|点头)/i, 4],
  ],
  tap: [
    [/(tap|wave|greet|hello|saludo|saludar|touch|poke|手振り|挨拶|招手|打招呼)/i, 4],
  ],
});

function isArrayLike(val) {
  return val != null && typeof val !== "string" && typeof val.length === "number";
}

function readModelArrays(coreModel) {
  let ids = null;
  if (isArrayLike(coreModel?._parameterIds)) {
    ids = Array.from(coreModel._parameterIds, (x) => String(x));
  } else if (isArrayLike(coreModel?._model?.parameters?.ids)) {
    ids = Array.from(coreModel._model.parameters.ids, (x) => String(x));
  } else if (
    typeof coreModel?.getParameterCount === "function"
    && typeof coreModel?.getParameterId === "function"
  ) {
    const count = Number(coreModel.getParameterCount());
    if (Number.isInteger(count) && count > 0) {
      ids = [];
      for (let i = 0; i < count; i += 1) {
        ids.push(String(coreModel.getParameterId(i)));
      }
    }
  }

  const mins = coreModel?._parameterMinimumValues ?? coreModel?._model?.parameters?.minimumValues ?? null;
  const maxs = coreModel?._parameterMaximumValues ?? coreModel?._model?.parameters?.maximumValues ?? null;
  const defs = coreModel?._parameterDefaultValues ?? coreModel?._model?.parameters?.defaultValues ?? null;

  return {
    ids: ids ?? [],
    mins: isArrayLike(mins) ? mins : null,
    maxs: isArrayLike(maxs) ? maxs : null,
    defs: isArrayLike(defs) ? defs : null,
  };
}

/**
 * Match canonical Live2D channels against a Cubism coreModel's actual parameter IDs and ranges.
 */
export function resolveLive2DParamMap(coreModel) {
  const { ids, mins, maxs, defs } = readModelArrays(coreModel);
  const rawIndex = new Map();
  const lowerIndex = new Map();

  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    if (!rawIndex.has(id)) rawIndex.set(id, i);
    const lower = id.toLowerCase();
    if (!lowerIndex.has(lower)) lowerIndex.set(lower, { id, index: i });
  }

  const channels = new Map();
  const missingChannels = [];

  for (const [channel, meta] of Object.entries(LIVE2D_PARAM_ALIASES)) {
    let matchedId = null;
    let matchedIndex = -1;
    let matchedAlias = null;
    let matchType = null;

    for (const alias of meta.aliases) {
      if (rawIndex.has(alias)) {
        matchedId = alias;
        matchedIndex = rawIndex.get(alias);
        matchedAlias = alias;
        matchType = "exact";
        break;
      }
    }

    if (matchedIndex < 0) {
      for (const alias of meta.aliases) {
        const hit = lowerIndex.get(alias.toLowerCase());
        if (hit) {
          matchedId = hit.id;
          matchedIndex = hit.index;
          matchedAlias = alias;
          matchType = "ci";
          break;
        }
      }
    }

    if (matchedIndex >= 0) {
      const rawMin = mins ? Number(mins[matchedIndex]) : NaN;
      const rawMax = maxs ? Number(maxs[matchedIndex]) : NaN;
      const rawDef = defs ? Number(defs[matchedIndex]) : NaN;
      channels.set(channel, {
        channel,
        id: matchedId,
        index: matchedIndex,
        min: Number.isFinite(rawMin) ? rawMin : meta.min,
        max: Number.isFinite(rawMax) ? rawMax : meta.max,
        default: Number.isFinite(rawDef) ? rawDef : meta.default,
        matchedAlias,
        matchType,
      });
    } else {
      missingChannels.push(channel);
    }
  }

  return {
    channels,
    rawIndex,
    allIds: ids,
    detectedCount: channels.size,
    totalBaseChannels: TOTAL_BASE_CHANNELS,
    missingChannels,
  };
}

/**
 * Clamp and linearly scale a canonical parameter value into a model's real [min, max] range.
 */
export function scaleCanonicalParam(spec, value, canonicalRange = [-1, 1]) {
  const sMin = Number.isFinite(spec?.min) ? spec.min : -1;
  const sMax = Number.isFinite(spec?.max) ? spec.max : 1;
  const sDef = Number.isFinite(spec?.default) ? spec.default : (sMin <= 0 && sMax >= 0 ? 0 : sMin);

  if (sMin >= sMax) return sMin;

  const num = Number(value);
  if (!Number.isFinite(num)) {
    return Math.min(sMax, Math.max(sMin, sDef));
  }

  const cMin = Array.isArray(canonicalRange) && Number.isFinite(canonicalRange[0]) ? canonicalRange[0] : -1;
  const cMax = Array.isArray(canonicalRange) && Number.isFinite(canonicalRange[1]) ? canonicalRange[1] : 1;

  if (cMin >= cMax) {
    return Math.min(sMax, Math.max(sMin, num));
  }

  const clamped = Math.min(cMax, Math.max(cMin, num));
  if (Math.abs(sMin - cMin) <= 1e-6 && Math.abs(sMax - cMax) <= 1e-6) {
    return clamped;
  }

  const t = (clamped - cMin) / (cMax - cMin);
  const mapped = sMin + t * (sMax - sMin);
  return Math.min(sMax, Math.max(sMin, mapped));
}

function fileStem(pathStr) {
  const base = String(pathStr ?? "").split(/[\\/]/).pop() ?? "";
  return base.replace(/\.(exp3|motion3)\.json$/i, "").replace(/\.json$/i, "");
}

function normalizeSearchable(str) {
  return String(str ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeExpressionItems(expressionDefs) {
  if (!Array.isArray(expressionDefs)) return [];
  const items = [];
  const seen = new Set();
  for (const def of expressionDefs) {
    if (typeof def === "string") {
      const name = def.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      items.push({ name, file: name, search: normalizeSearchable(fileStem(name)) });
    } else if (def && typeof def === "object") {
      const file = String(def.File ?? def.file ?? "").trim();
      const name = String(def.Name ?? def.name ?? fileStem(file)).trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      items.push({
        name,
        file,
        search: normalizeSearchable(`${name} ${fileStem(file)}`),
      });
    }
  }
  return items;
}

function normalizeMotionItems(motionDefs) {
  if (!motionDefs) return [];
  const items = [];
  const seen = new Set();
  if (Array.isArray(motionDefs)) {
    for (const group of motionDefs) {
      const name = typeof group === "string" ? group.trim() : String(group?.Name ?? group?.name ?? "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      items.push({ name, files: [], search: normalizeSearchable(name) });
    }
    return items;
  }
  if (typeof motionDefs === "object") {
    for (const [groupName, defs] of Object.entries(motionDefs)) {
      const name = String(groupName).trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const list = Array.isArray(defs) ? defs : [];
      const files = [];
      const stemParts = [name];
      for (const entry of list) {
        const file = typeof entry === "string" ? entry.trim() : String(entry?.File ?? entry?.file ?? "").trim();
        if (file) {
          files.push(file);
          stemParts.push(fileStem(file));
        }
        const entryName = typeof entry === "object" ? String(entry?.Name ?? entry?.name ?? "").trim() : "";
        if (entryName) stemParts.push(entryName);
      }
      items.push({
        name,
        files,
        search: normalizeSearchable(stemParts.join(" ")),
      });
    }
  }
  return items;
}

function scoreBucketsForText(text) {
  const scores = [];
  for (const [bucket, rules] of Object.entries(BUCKET_RULES)) {
    let score = 0;
    for (const [regex, weight] of rules) {
      if (regex.test(text)) score += weight;
    }
    if (score > 0) scores.push([bucket, score]);
  }
  scores.sort((a, b) => b[1] - a[1]);
  return scores;
}

function toStringList(value) {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) {
    return value.map((v) => String(v ?? "").trim()).filter(Boolean);
  }
  return [];
}

function pushUnique(map, bucket, value) {
  if (!map[bucket]) map[bucket] = [];
  if (!map[bucket].includes(value)) map[bucket].push(value);
}

/**
 * Classify Live2D motion groups and expressions into canonical buckets using
 * weighted multi-language keyword rules with optional explicit overrides and
 * structural metadata from `PlayziCatalog` (.vtube.json + .cdi3.json + .exp3.json).
 */
export function classifyLive2DAnimations({ motionDefs = null, expressionDefs = null, overrides = null, catalog = null } = {}) {
  const expressions = normalizeExpressionItems(expressionDefs);
  const motions = normalizeMotionItems(motionDefs);

  const catalogExprIndex = new Map();
  if (Array.isArray(catalog?.expressions)) {
    for (const rawEntry of catalog.expressions) {
      if (!rawEntry || typeof rawEntry !== "object") continue;
      const key = String(rawEntry.name ?? "").trim().toLowerCase();
      if (key) catalogExprIndex.set(key, rawEntry);
    }
  }
  const catalogMotionIndex = new Map();
  if (Array.isArray(catalog?.motions)) {
    for (const rawEntry of catalog.motions) {
      if (!rawEntry || typeof rawEntry !== "object") continue;
      const nameKey = String(rawEntry.name ?? "").trim().toLowerCase();
      const groupKey = String(rawEntry.group ?? "").trim().toLowerCase();
      if (nameKey) catalogMotionIndex.set(nameKey, rawEntry);
      if (groupKey && !catalogMotionIndex.has(groupKey)) catalogMotionIndex.set(groupKey, rawEntry);
    }
  }

  const expressionCatalog = expressions.map((item) => {
    const meta = catalogExprIndex.get(item.name.toLowerCase()) || null;
    const sideEffects = Array.isArray(meta?.sideEffects)
      ? meta.sideEffects.map((s) => String(s)).filter(Boolean)
      : (OUTFIT_EXPR_RE.test(item.name) && /magic\s*eyes/i.test(item.name) ? ["outfit"] : []);
    const category = meta?.category ? String(meta.category) : inferHeuristicCategory(item.name);
    const usagePolicy = meta?.usagePolicy
      ? String(meta.usagePolicy)
      : inferHeuristicPolicy(item.name, category, sideEffects);
    const label = meta?.label ? String(meta.label) : inferHeuristicLabel(item.name);
    const traits = Array.isArray(meta?.traits)
      ? meta.traits.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
      : [];
    const hotkeyAction = meta?.hotkeyAction ? String(meta.hotkeyAction).trim() : null;
    const params = Array.isArray(meta?.params)
      ? meta.params
          .filter((p) => p && typeof p.id === "string" && p.id.trim())
          .map((p) => ({
            id: p.id.trim(),
            value: Number.isFinite(Number(p.value)) ? Number(p.value) : 0,
            blend: String(p.blend || "Add"),
          }))
      : [];
    const entry = {
      name: item.name,
      file: item.file || String(meta?.file || ""),
      category,
      usagePolicy,
      label,
      traits,
      sideEffects,
      params,
    };
    if (hotkeyAction) entry.hotkeyAction = hotkeyAction;
    return entry;
  });
  const exprMetaByName = new Map(expressionCatalog.map((e) => [e.name, e]));

  const motionCatalog = motions.map((item) => {
    const meta = catalogMotionIndex.get(item.name.toLowerCase()) || null;
    return {
      name: item.name,
      group: String(meta?.group || item.name),
      isIdle: Boolean(meta?.isIdle || /^idle$/i.test(item.name)),
      loop: Boolean(meta?.loop),
      label: String(meta?.label || inferHeuristicLabel(item.name)),
    };
  });

  const expressionBuckets = {};
  const motionBuckets = {};
  for (const bucket of ALL_BUCKETS) {
    expressionBuckets[bucket] = [];
    motionBuckets[bucket] = [];
  }

  const mappedExpressions = new Set();
  const mappedMotions = new Set();

  // 1. Apply explicit overrides first (highest priority).
  const exprOverride = overrides?.expressionMap && typeof overrides.expressionMap === "object"
    ? overrides.expressionMap
    : null;
  if (exprOverride) {
    for (const [bucket, rawTargets] of Object.entries(exprOverride)) {
      const targets = toStringList(rawTargets).map((t) => t.toLowerCase());
      for (const item of expressions) {
        const nameLower = item.name.toLowerCase();
        const fileLower = item.file.toLowerCase();
        const stemLower = fileStem(item.file).toLowerCase();
        if (targets.some((t) => t === nameLower || t === fileLower || t === stemLower)) {
          pushUnique(expressionBuckets, bucket, item.name);
          mappedExpressions.add(item.name);
        }
      }
    }
  }

  const motionOverride = overrides?.motionMap && typeof overrides.motionMap === "object"
    ? overrides.motionMap
    : null;
  if (motionOverride) {
    for (const [bucket, rawTargets] of Object.entries(motionOverride)) {
      const targets = toStringList(rawTargets).map((t) => t.toLowerCase());
      for (const item of motions) {
        const nameLower = item.name.toLowerCase();
        const fileMatches = item.files.some((f) => {
          const fl = f.toLowerCase();
          const sl = fileStem(f).toLowerCase();
          return targets.includes(fl) || targets.includes(sl);
        });
        if (targets.includes(nameLower) || fileMatches) {
          pushUnique(motionBuckets, bucket, item.name);
          mappedMotions.add(item.name);
        }
      }
    }
  }

  // 2. Score-based multi-language classification for non-overridden auto-safe items.
  for (const item of expressions) {
    if (mappedExpressions.has(item.name)) continue;
    const catMeta = exprMetaByName.get(item.name);
    if (catMeta && catMeta.usagePolicy !== "auto") continue;
    if (PROP_EXPRESSION_BLOCKLIST_RE.test(item.name)) continue;
    const ranked = scoreBucketsForText(`${item.search} ${catMeta?.label || ""}`);
    if (!ranked.length) continue;
    const topScore = ranked[0][1];
    for (const [bucket, score] of ranked) {
      if (score === topScore) {
        pushUnique(expressionBuckets, bucket, item.name);
        mappedExpressions.add(item.name);
      }
    }
  }

  for (const item of motions) {
    if (mappedMotions.has(item.name)) continue;
    const meta = catalogMotionIndex.get(item.name.toLowerCase());
    if (meta?.isIdle) {
      pushUnique(motionBuckets, "idle", item.name);
      mappedMotions.add(item.name);
      continue;
    }
    const ranked = scoreBucketsForText(item.search);
    if (!ranked.length) continue;
    const topScore = ranked[0][1];
    for (const [bucket, score] of ranked) {
      if (score === topScore) {
        pushUnique(motionBuckets, bucket, item.name);
        mappedMotions.add(item.name);
      }
    }
  }

  const allExpressions = expressions.map((e) => e.name);
  const allMotionGroups = motions.map((m) => m.name);

  return {
    expressionBuckets,
    motionBuckets,
    allExpressions,
    allMotionGroups,
    expressionCatalog,
    motionCatalog,
    unmappedExpressions: allExpressions.filter((name) => {
      const meta = exprMetaByName.get(name);
      return meta?.usagePolicy === "auto" && !mappedExpressions.has(name);
    }),
    unmappedMotions: allMotionGroups.filter((name) => !mappedMotions.has(name)),
    mappedExpressionCount: mappedExpressions.size,
    hasExpressions: allExpressions.length > 0,
    hasMotions: allMotionGroups.length > 0,
  };
}

/**
 * Build a JSON-serializable capability profile summary for the companion auditor.
 */
export function buildCapabilityProfile({ engine, packId = "default", paramMap = null, animations = null } = {}) {
  const exprCatalog = Array.isArray(animations?.expressionCatalog) ? animations.expressionCatalog : [];
  const motionCatalog = Array.isArray(animations?.motionCatalog) ? animations.motionCatalog : [];
  const onRequestAssets = exprCatalog
    .filter((e) => e && e.usagePolicy === "on_request")
    .map((e) => ({ name: e.name, label: e.label || e.name, category: e.category || "prop" }));
  return {
    engine: String(engine ?? "unknown"),
    packId: String(packId ?? "default"),
    paramsDetected: Number(paramMap?.detectedCount ?? 0),
    paramsTotal: Number(paramMap?.totalBaseChannels ?? TOTAL_BASE_CHANNELS),
    missingParams: Array.isArray(paramMap?.missingChannels) ? [...paramMap.missingChannels] : [],
    hasMotions: Boolean(animations?.hasMotions),
    hasExpressions: Boolean(animations?.hasExpressions),
    allExpressions: Array.isArray(animations?.allExpressions) ? [...animations.allExpressions] : [],
    safeExpressions: filterSafeAvatarExpressions(animations?.allExpressions || [], 16, exprCatalog),
    expressionCatalog: exprCatalog,
    complexEmotions: listSupportedComplexEmotions(exprCatalog),
    motionCatalog,
    onRequestAssets,
    allMotionGroups: Array.isArray(animations?.allMotionGroups) ? [...animations.allMotionGroups] : [],
    unmappedExpressions: Array.isArray(animations?.unmappedExpressions) ? [...animations.unmappedExpressions] : [],
    unmappedMotions: Array.isArray(animations?.unmappedMotions) ? [...animations.unmappedMotions] : [],
    mappedExpressionCount: Number(animations?.mappedExpressionCount ?? 0),
    expressionBuckets: animations?.expressionBuckets ? { ...animations.expressionBuckets } : {},
    motionBuckets: animations?.motionBuckets ? { ...animations.motionBuckets } : {},
    updatedAt: Date.now(),
  };
}
