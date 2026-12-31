import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  callWithTimeout,
  fetchCompanionHabits,
  formatGreetingChipsForChat,
  greetingChipToCommand,
  shouldShowSessionGreeting,
} from "../static/js/companion/habits_client.js";

test("callWithTimeout resolves fast calls and rejects slow calls cleanly", async () => {
  const fast = await callWithTimeout(Promise.resolve({ ok: true }), 200);
  assert.deepEqual(fast, { ok: true });
  await assert.rejects(
    () => callWithTimeout(new Promise(() => {}), 30),
    /habits_timeout/,
  );
});

test("fetchCompanionHabits falls back to null on timeout or API error", async () => {
  const res = await fetchCompanionHabits(
    { get: () => Promise.reject(new Error("offline")) },
    { timeoutMs: 100 },
  );
  assert.equal(res, null);
});

test("shouldShowSessionGreeting respects 4-hour cooldown", () => {
  const now = 10_000_000_000;
  assert.equal(shouldShowSessionGreeting(0, now), true);
  assert.equal(shouldShowSessionGreeting(now - 60_000, now), false);
  assert.equal(shouldShowSessionGreeting(now - 5 * 60 * 60 * 1000, now), true);
});

test("formatGreetingChipsForChat and greetingChipToCommand map resume_video and play_playlist", () => {
  const chips = formatGreetingChipsForChat({
    chips: [
      {
        label: "Retomar en 3:20",
        action: "resume_video",
        args: {
          videoId: "abc",
          url: "https://www.youtube.com/watch?v=abc",
          title: "Mi Video",
          channel: "CanalX",
          positionSecs: 200,
        },
      },
      {
        label: "Poner «Lo-Fi»",
        action: "play_playlist",
        args: { name: "Lo-Fi" },
      },
    ],
  });
  assert.equal(chips.length, 2);
  const resume = greetingChipToCommand(chips[0]);
  assert.equal(resume.type, "resume_video");
  assert.equal(resume.positionSecs, 200);
  const pl = greetingChipToCommand(chips[1]);
  assert.equal(pl.intent, "play_playlist");
  assert.equal(pl.args.name, "Lo-Fi");
});

test("mascot.js wires personalized idle greeting into resolveMascotState", () => {
  const src = fs.readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");
  assert.match(src, /export function setPersonalizedIdleGreeting\(/);
  assert.match(src, /export function getPersonalizedIdleGreeting\(/);
  assert.match(src, /_personalizedIdleGreeting\?\.text/);
});
