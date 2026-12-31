// Pure ESM helper for local SQLite companion habits & personalized greeting state.
// Wraps api.get/api.post calls with Promise.race timeouts (never AbortSignal).

const DEFAULT_TIMEOUT_MS = 4500;
const GREETING_COOLDOWN_MS = 4 * 60 * 60 * 1000;

export async function callWithTimeout(promise, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("habits_timeout")), timeoutMs);
        timer?.unref?.();
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function shouldShowSessionGreeting(lastGreetingTs, now = Date.now()) {
  const prev = Number(lastGreetingTs);
  if (!Number.isFinite(prev) || prev <= 0) return true;
  return (now - prev) >= GREETING_COOLDOWN_MS;
}

export function formatGreetingChipsForChat(greeting) {
  const raw = Array.isArray(greeting?.chips) ? greeting.chips : [];
  return raw
    .filter((c) => c && typeof c.label === "string" && c.label.trim() && c.action)
    .slice(0, 2)
    .map((c) => ({
      label: c.label.trim(),
      action: String(c.action),
      args: c.args && typeof c.args === "object" ? c.args : {},
    }));
}

export function greetingChipToCommand(chip) {
  if (!chip || typeof chip !== "object") return null;
  if (chip.action === "play_playlist" && chip.args?.name) {
    return {
      intent: "play_playlist",
      text: `Pon mi playlist ${chip.args.name}`,
      args: { name: String(chip.args.name) },
    };
  }
  if (chip.action === "resume_video" && chip.args?.url) {
    return {
      type: "resume_video",
      item: {
        id: String(chip.args.videoId || ""),
        videoId: String(chip.args.videoId || ""),
        url: String(chip.args.url),
        title: String(chip.args.title || "Vídeo pendiente"),
        channel: String(chip.args.channel || ""),
        thumbnail: String(chip.args.thumbUrl || ""),
      },
      positionSecs: Math.max(0, Number(chip.args.positionSecs) || 0),
    };
  }
  return null;
}

export async function fetchCompanionHabits(api, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!api || typeof api.get !== "function") return null;
  try {
    return await callWithTimeout(api.get("/api/companion/habits"), timeoutMs);
  } catch {
    return null;
  }
}

export async function saveCompanionHabitSettings(api, patch, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!api || typeof api.post !== "function") return null;
  return callWithTimeout(api.post("/api/companion/habits/settings", patch || {}), timeoutMs);
}

export async function resetCompanionHabitLearning(api, memoryId = null, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!api || typeof api.post !== "function") return null;
  const body = Number.isFinite(Number(memoryId)) && memoryId !== null ? { memoryId: Number(memoryId) } : {};
  return callWithTimeout(api.post("/api/companion/habits/reset", body), timeoutMs);
}
