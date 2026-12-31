import { normalizeComplexEmotion, normalizeGesture } from "./contract.js";

// State sync and assistant replies carry the same directive through two paths.
export function floatingDirectives(report, now = Date.now) {
  let readyRig = null;
  let pending = null;
  const handled = new Set();

  function flush() {
    if (!readyRig || !pending) return;
    const dir = pending;
    pending = null;
    if (now() - dir.ts > 10000 || (dir.gesture === "none" && !dir.expression && !dir.complexEmotion)) return;
    const opts = {};
    if (dir.expression) opts.expression = dir.expression;
    if (dir.complexEmotion) {
      opts.complexEmotion = dir.complexEmotion;
      opts.intensity = dir.intensity;
    }
    const result = readyRig.triggerReaction(
      dir.durationSecs,
      dir.gesture,
      Object.keys(opts).length > 0 ? opts : undefined,
    );
    if (dir.id && result) report(dir.id, result);
  }

  return {
    loading() { readyRig = null; },
    ready(rig) { readyRig = rig; flush(); },
    receive(input) {
      const id = String(input.directiveId || input.id || "");
      if (id && handled.has(id)) return;
      if (id) {
        handled.add(id);
        if (handled.size > 64) handled.delete(handled.values().next().value);
      }
      const complexEmotion = normalizeComplexEmotion(input.complexEmotion);
      const intensityInput = input.intensity ?? input.emotionIntensity;
      const rawIntensity = (intensityInput === null || intensityInput === undefined || intensityInput === "")
        ? NaN
        : Number(intensityInput);
      pending = {
        id,
        ts: Number.isFinite(input.ts) ? input.ts : now(),
        gesture: normalizeGesture(input.gesture, "none"),
        expression: typeof input.expression === "string" && input.expression.trim()
          ? input.expression.trim().slice(0, 64)
          : null,
        complexEmotion,
        intensity: Number.isFinite(rawIntensity) ? Math.max(0.3, Math.min(1.0, rawIntensity)) : 0.85,
        durationSecs: Number(input.durationSecs) || (complexEmotion ? 3.2 : 2.4),
      };
      flush();
    },
  };
}
