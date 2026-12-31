import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  estimateSpectralViseme,
  normalizeLipPulse,
  textToVisemeTimeline,
} from "../static/js/companion/assistant_voice.js";

test("normalizeLipPulse accepts numbers, objects, and nullish values", () => {
  assert.equal(normalizeLipPulse(null), null);
  const fromNum = normalizeLipPulse(0.75);
  assert.equal(fromNum.open, 0.75);
  assert.equal(fromNum.viseme, "a");

  const fromObj = normalizeLipPulse({ open: 0.42, form: -0.5, viseme: "o" });
  assert.deepEqual(fromObj, { open: 0.42, form: -0.5, viseme: "o" });
});

test("textToVisemeTimeline generates vowels, bilabials, and pauses", () => {
  const frames = textToVisemeTimeline("Hola, mi pan!", { wpm: 165 });
  assert.ok(frames.length > 0);
  const visemes = new Set(frames.map((f) => f.viseme));
  assert.ok(visemes.has("o"));
  assert.ok(visemes.has("a"));
  assert.ok(visemes.has("closed"));
  // Bilabial closure stays near 0.
  const bilabial = frames.find((f) => f.charIndex === 6); // 'm'
  assert.ok(bilabial && bilabial.open <= 0.1);
});

test("estimateSpectralViseme detects silence and distinguishes low vs mid formant tilt", () => {
  const silence = new Uint8Array(256).fill(128);
  const quiet = estimateSpectralViseme(silence, new Uint8Array(128).fill(0), 48000);
  assert.equal(quiet.open, 0);
  assert.equal(quiet.viseme, "closed");

  // Loud signal with strong low-band energy (open/round vowels).
  const loud = new Uint8Array(256);
  for (let i = 0; i < loud.length; i++) {
    loud[i] = Math.round(128 + Math.sin(i * 0.4) * 70);
  }
  const lowFreq = new Uint8Array(128).fill(10);
  for (let i = 2; i <= 5; i++) lowFreq[i] = 220;
  const openVowel = estimateSpectralViseme(loud, lowFreq, 48000, { open: 0.7, form: 0 });
  assert.ok(openVowel.open > 0.5);
  assert.equal(openVowel.viseme, "a");

  // Same loud signal tilted toward mid-high frequencies (spread E/I vowels).
  const midFreq = new Uint8Array(128).fill(10);
  for (let i = 8; i <= 16; i++) midFreq[i] = 220;
  const spreadVowel = estimateSpectralViseme(loud, midFreq, 48000, { open: 0.5, form: 0.3 });
  assert.ok(spreadVowel.form > 0.25);
  assert.ok(spreadVowel.viseme === "e" || spreadVowel.viseme === "i");
});

function walkJsModules(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "vendor") continue;
      out.push(...walkJsModules(full));
    } else if (entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

function checkModuleSyntax(filePath) {
  return new Promise((resolve, reject) => {
    const source = fs.readFileSync(filePath, "utf8");
    const child = spawn(process.execPath, ["--input-type=module", "--check"], {
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ filePath, code, stderr: stderr.trim() });
    });
    child.stdin.end(source);
  });
}

test("all static/js modules pass ESM syntax check", async () => {
  const files = walkJsModules(path.resolve("static/js"));
  assert.ok(files.length > 0, "expected JS modules under static/js");
  const failures = [];
  const batchSize = 8;
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize);
    const results = await Promise.all(batch.map(checkModuleSyntax));
    for (const res of results) {
      if (res.code !== 0) failures.push(`${res.filePath}: ${res.stderr}`);
    }
  }
  assert.deepEqual(failures, [], `ESM syntax errors found:\n${failures.join("\n")}`);
});
