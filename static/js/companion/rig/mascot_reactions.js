// Pure session reaction scheduler and audio level normalizer for Companion v2.
// Kept DOM-free so it can be unit-tested directly with Node.

export const SESSION_REACTION_DEFAULTS = {
  play: { mood: "hype", emoji: "▶", caption: "¡Reproduciendo!", durationSecs: 1.5, priority: 1 },
  pause: { mood: "confused", emoji: "⏸", caption: "En pausa.", durationSecs: 1.3, priority: 1 },
  favorite: { mood: "hype", emoji: "★", caption: "¡Guardado en tus favoritos!", durationSecs: 2.0, priority: 3 },
  track_change: { mood: "loading", emoji: "♪", caption: "Nueva pista en marcha.", durationSecs: 1.6, priority: 2 },
  queue_end: { mood: "sleep", emoji: "✓", caption: "Cola finalizada.", durationSecs: 2.2, priority: 2 },
  party_reaction: { mood: "party", emoji: "🎉", caption: "¡Reacción en Party!", durationSecs: 2.2, priority: 4 },
  click: { mood: "hype", emoji: "✦", caption: "¡Hola!", durationSecs: 1.7, priority: 3 },
  skip_streak: { mood: "confused", emoji: "⏭", caption: "¿Buscamos otra vibra?", durationSecs: 1.9, priority: 2 },
  replay: { mood: "hype", emoji: "↺", caption: "¡De nuevo esta!", durationSecs: 1.8, priority: 2 },
  mode_switch: { mood: "dj", emoji: "⇄", caption: "Modo actualizado.", durationSecs: 1.4, priority: 2 },
  radio_start: { mood: "dj", emoji: "◉", caption: "Radio en marcha.", durationSecs: 1.9, priority: 2 },
  assistant_reply: { mood: "hype", emoji: "💬", caption: "Listo.", durationSecs: 2.1, priority: 4 },
};

export const DEFAULT_REACTION_COOLDOWN_MS = 1500;
const MIN_INTERRUPT_FLOOR_MS = 250;

function _clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

/**
 * Deduplicates and rate-limits mascot reactions triggered by session events
 * so rapid seeks, pauses, or track skips never cause flickering.
 */
export class MascotReactionScheduler {
  constructor(options = {}) {
    this._now = typeof options.now === "function" ? options.now : () => Date.now();
    this._enabled = options.enabled !== false;
    this._cooldownMs = this._sanitizeCooldown(options.cooldownMs);
    this._expressions = options.expressions && typeof options.expressions === "object"
      ? { ...options.expressions }
      : {};
    this._active = null;
    this._lastTriggeredAt = 0;
    this._lastEventAt = new Map();
  }

  _sanitizeCooldown(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n)) return DEFAULT_REACTION_COOLDOWN_MS;
    return Math.max(250, Math.min(10000, Math.round(n)));
  }

  configure({ enabled, cooldownMs, expressions } = {}) {
    if (typeof enabled === "boolean") this._enabled = enabled;
    if (cooldownMs !== undefined) this._cooldownMs = this._sanitizeCooldown(cooldownMs);
    if (expressions && typeof expressions === "object") {
      this._expressions = { ...expressions };
    }
  }

  trigger(eventType, detail = {}) {
    if (!this._enabled) return null;
    const key = String(eventType || "").trim().toLowerCase();
    const base = SESSION_REACTION_DEFAULTS[key];
    if (!base) return null;

    const nowMs = this._now();
    const active = this.getActive(nowMs);
    const priority = Number(detail.priority ?? base.priority) || 1;
    const directiveId = typeof detail.directiveId === "string" ? detail.directiveId.trim() : "";
    const gesture = typeof detail.gesture === "string" ? detail.gesture.trim().toLowerCase() : "";
    const canSupersedeDirective = Boolean(
      directiveId &&
      active &&
      directiveId !== active.directiveId &&
      priority >= active.priority,
    );
    const isExplicitAssistant = key === "assistant_reply" && Boolean(directiveId);

    const lastSame = this._lastEventAt.get(key) || 0;
    if (!isExplicitAssistant && !canSupersedeDirective && lastSame > 0 && nowMs - lastSame < this._cooldownMs) {
      return null;
    }

    if (active) {
      if (!isExplicitAssistant && !canSupersedeDirective) {
        if (nowMs - this._lastTriggeredAt < MIN_INTERRUPT_FLOOR_MS) {
          return null;
        }
        if (priority <= active.priority && nowMs - this._lastTriggeredAt < this._cooldownMs) {
          return null;
        }
      }
    } else if (!isExplicitAssistant && this._lastTriggeredAt > 0 && nowMs - this._lastTriggeredAt < Math.min(this._cooldownMs, 600)) {
      return null;
    }

    const override = this._expressions[key] || {};
    const durationRaw = Number(detail.durationSecs ?? override.durationSecs ?? base.durationSecs);
    const durationSecs = Number.isFinite(durationRaw) ? Math.max(0.3, Math.min(6.0, durationRaw)) : base.durationSecs;
    const emoji = String(detail.emoji ?? override.emoji ?? base.emoji).slice(0, 8);
    const mood = String(detail.mood ?? override.mood ?? base.mood);
    const caption = String(detail.caption ?? override.caption ?? base.caption).slice(0, 96);

    const reaction = {
      eventType: key,
      mood,
      emoji,
      caption,
      priority,
      durationSecs,
      startedAt: nowMs,
      until: nowMs + Math.round(durationSecs * 1000),
      fromName: detail.fromName ? String(detail.fromName).slice(0, 28) : "",
      gesture,
      directiveId,
    };

    this._active = reaction;
    this._lastTriggeredAt = nowMs;
    this._lastEventAt.set(key, nowMs);
    return reaction;
  }

  getActive(nowMs = this._now()) {
    if (!this._active) return null;
    if (nowMs >= this._active.until) {
      this._active = null;
      return null;
    }
    return this._active;
  }

  clear() {
    this._active = null;
    this._lastTriggeredAt = 0;
    this._lastEventAt.clear();
  }
}

/**
 * Normalizes audio telemetry from Web Audio, Rust PCM (`bands`), libmpv (`energy`),
 * or unavailable sources (`idle`) so the rig degrades gracefully without fake flicker.
 */
export function normalizeMascotAudioInput(raw, { isPlaying = false, demoBeat = false, time = 0 } = {}) {
  if (demoBeat) {
    const beat = Math.pow(0.5 + 0.5 * Math.sin(time * 6.8), 3);
    const voice = Math.max(0, Math.sin(time * 9.5) * 0.5 + 0.45) * (0.4 + 0.6 * Math.sin(time * 2.3) ** 2);
    return { bass: beat * 0.85, mid: voice * 0.8, high: beat * 0.5, energy: (beat + voice) * 0.5, active: true, mode: "bands" };
  }

  if (raw && raw.active) {
    const bass = _clamp01(raw.bass);
    const mid = _clamp01(raw.mid);
    const high = _clamp01(raw.high);
    const rawEnergy = _clamp01(raw.energy);
    const mode = raw.mode === "energy" || (bass === 0 && mid === 0 && high === 0 && rawEnergy > 0)
      ? "energy"
      : "bands";
    if (mode === "energy") {
      return { bass: 0, mid: 0, high: 0, energy: rawEnergy, active: true, mode: "energy" };
    }
    const energy = rawEnergy > 0 ? rawEnergy : _clamp01(bass * 0.45 + mid * 0.4 + high * 0.15);
    return { bass, mid, high, energy, active: true, mode: "bands" };
  }

  if (raw && raw.mode === "idle") {
    return { bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: "idle" };
  }

  if (isPlaying) {
    const pulse = 0.22 + 0.18 * Math.pow(0.5 + 0.5 * Math.sin(time * 5.6), 3);
    return { bass: 0, mid: 0, high: 0, energy: pulse, active: true, mode: "energy" };
  }

  return { bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: "idle" };
}
