// Small RGB thumbnails stay in memory only. Compare with the last submitted
// frame, so slow fades accumulate and a static talking head rarely triggers.
export function sceneDifference(a, b) {
  if (!a?.length || !b || a.length !== b.length) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]);
  }
  return sum / (a.length * 0.75 * 255);
}

// A natural response can land just after a cut. Keep only brief affective
// reactions there, never a delayed startle or a gaze at a vanished object.
export function sceneReactionTimely(delta, elapsed, result) {
  if (delta <= 0.26) return true;
  return elapsed <= 1200 && (["nod", "wink", "shy", "hype"].includes(result?.gesture) ||
    ["starstruck", "melancholic"].includes(result?.complexEmotion));
}

export function createSceneTracker() {
  let video, sample, previous = "", lastPose, lastPoseAt, next = 0, submittedAt = -Infinity, latency = 0;
  function ready(token, now) {
    if (video !== token) {
      video = token;
      sample = lastPose = undefined;
      previous = "";
      // Keep the global request limit across seeks and changes of video.
    }
    return now >= next;
  }
  function submit(token, pixels, now, local = false) {
    if (!ready(token, now)) return null;
    // Skip uniform fades before consuming a slot on a fast montage.
    let min = 765, max = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const light = pixels[i] + pixels[i+1] + pixels[i+2];
      min = Math.min(min, light);
      max = Math.max(max, light);
    }
    if (pixels.length >= 16 && max - min < 30) return null;
    const delta = sceneDifference(sample, pixels);
    // Compare against the last frame sent, not the last poll. Small changes
    // accumulate, while static frames and compression noise cost no tokens.
    const interval = delta >= 0.12 ? 2000 : delta >= 0.065 ? 4000 : 8000;
    const floor = local ? Math.max(2000, latency * 2) : 10000;
    if (delta < (local ? 0.03 : 0.105) || now - submittedAt < Math.max(interval, floor)) return null;
    submittedAt = now;
    sample = pixels;
    next = now + floor;
    return previous ? "Compara con la observación anterior (solo contexto): " + JSON.stringify(previous)
      : "Observa este fotograma. Reacciona solo si hay algo destacable.";
  }
  function accept(token, result, now) {
    if (video !== token) return false;
    latency = Math.min(5000, Math.max(0, now - submittedAt));
    const text = String(result?.reply || "").trim();
    if (!text || /^\[silencio\]/i.test(text) || result.action) {
      fail(token, now);
      return false;
    }
    previous = text.slice(0, 120);
    const pose = result.complexEmotion || result.gesture;
    // Qwen sometimes labels ordinary gaze changes as tension. Require a
    // visible cue before interrupting the current pose with a nervous gesture.
    if (pose === "nervous_hype" && !/amenaz|peligro|angust|preocup|miedo|pánico|asust|tens[oa]|alarman|nervios|perseg|acech|terror|atac|huye|grit|explosi|incend|arma\b/i.test(text)) return false;
    if (!pose || pose === "none" || (pose === lastPose && now - lastPoseAt < 12000)) return false;
    lastPose = pose;
    lastPoseAt = now;
    return true;
  }
  function fail(token, now) {
    if (token !== video) return;
    next = now + 45000;
    sample = undefined;
  }
  return { ready, submit, accept, fail };
}

export function sceneStillCurrent(at, current, elapsedMs) {
  return Number.isFinite(at) && Number.isFinite(current) && elapsedMs < 9000 &&
    current >= at - 0.5 && current - at <= Math.min(9, 1.5 + elapsedMs / 500);
}
