// 口述簡報音軌的測試：node --test scripts/
import { test } from "node:test";
import assert from "node:assert/strict";

import { toWav, mixNarration, VOICE_GAIN } from "./mixdown.mjs";

const rms = (s, sr, from, to) => {
  let sum = 0;
  const a = Math.round(from * sr), b = Math.round(to * sr);
  for (let i = a; i < b; i++) sum += s[i] * s[i];
  return Math.sqrt(sum / (b - a));
};

test("toWav：16 位元雙聲道 WAV，檔頭寫對", () => {
  const buf = toWav(new Float32Array([0, 0.5, -0.5, 1]), 8000);
  assert.equal(buf.length, 44 + 4 * 4);
  assert.equal(buf.toString("ascii", 0, 4), "RIFF");
  assert.equal(buf.toString("ascii", 8, 12), "WAVE");
  assert.equal(buf.readUInt16LE(22), 2);
  assert.equal(buf.readUInt32LE(24), 8000);
  assert.equal(buf.readInt16LE(44 + 4 * 3), 32767);
});

test("mixNarration：旁白放在它的起點、換成同樣的取樣率，其他地方無聲", () => {
  const sr = 1000;
  const clip = { at: 0.5, rate: 500, samples: Float32Array.from({ length: 250 }, () => 0.5) }; // 0.5 秒
  const out = mixNarration({ duration: 2, clips: [clip], sampleRate: sr });
  assert.equal(out.length, 2000);
  assert.equal(rms(out, sr, 0, 0.45), 0);
  assert.ok(Math.abs(rms(out, sr, 0.55, 0.95) - 0.5 * VOICE_GAIN) < 1e-6, "0.5 秒開始、念 0.5 秒；旁白乘上 VOICE_GAIN");
  assert.equal(VOICE_GAIN, 0.8, "沿用拿掉配樂前的音量，重算的片聲音大小不變");
  assert.equal(rms(out, sr, 1.05, 2), 0);
});

test("mixNarration：疊加後不超過 ±1", () => {
  const sr = 100;
  const loud = { at: 0, rate: sr, samples: new Float32Array(100).fill(0.99) };
  const out = mixNarration({ duration: 1, clips: [loud, loud, loud], sampleRate: sr });
  assert.ok(out.every((v) => Math.abs(v) <= 1));
});
