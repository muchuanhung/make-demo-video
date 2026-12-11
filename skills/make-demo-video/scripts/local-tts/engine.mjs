// 本機語音：從快取資料夾載入 onnxruntime-node、模型與字表，一段旁白合成成 WAV。
// onnxruntime-node 不是外掛的依賴，第一次用時才裝到快取資料夾（assets.mjs），所以用 createRequire 從那裡載入。
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { installHint, localTtsDir, localTtsStatus, runtimeDir } from "./assets.mjs";
import { createG2pEn } from "./g2p-en.mjs";
import { createG2pw } from "./g2pw.mjs";
import { createPrimeTts, SAMPLE_RATE } from "./primetts.mjs";
import { toReading } from "./reading.mjs";

const INNER_PAUSE = 0.25; // 一句之內照英文句點切開的段落之間停多久；句與句之間的停頓在 narration.mjs 的 joinSentences

// 照英文句點切開分段念：句子太長時模型容易念糊（narrate.mjs 送來的已經是一句，見 narration.mjs 的 sentencesOf）
export const sentences = (text) => text.match(/[^.?!]+[.?!]*/g)?.map((s) => s.trim()).filter((s) => /[\p{L}]/u.test(s)) ?? [];

async function load(env) {
  const status = localTtsStatus(env);
  if (!status.ready) throw new Error(installHint(status));
  const dir = localTtsDir(env);
  const ort = createRequire(path.join(runtimeDir(dir), "package.json"))("onnxruntime-node");
  const read = (f) => readFile(path.join(dir, f), "utf8");
  const runner = async (file) => {
    const session = await ort.InferenceSession.create(path.join(dir, file));
    return async (feeds) => {
      const tensors = Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, new ort.Tensor(v.data instanceof Float32Array ? "float32" : "int64", v.data, v.dims)]));
      return (await session.run(tensors))[session.outputNames[0]].data;
    };
  };
  const bin = await readFile(path.join(dir, "g2p-en.bin"));
  const all = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
  const weights = {}, shapes = {};
  for (const [k, m] of Object.entries(JSON.parse(await read("g2p-en.json")))) {
    weights[k] = all.subarray(m.offset, m.offset + m.shape.reduce((a, b) => a * b, 1));
    shapes[k] = m.shape;
  }
  const g2pEn = createG2pEn({ cmudict: await read("cmudict-first.txt"), homographs: JSON.parse(await read("homographs.json")), weights, shapes });
  const g2pw = createG2pw({ vocab: await read("vocab.txt"), polyphonic: await read("POLYPHONIC_CHARS.txt"), monophonic: await read("MONOPHONIC_CHARS.txt"), charDict: JSON.parse(await read("char_bopomofo_dict.json")) }, await runner("g2pw_int8.onnx"));
  return createPrimeTts({ g2pw, g2pEn, run: await runner("primetts_v2_xinran.onnx") });
}

let engine = null;

/** 一段旁白 → 16 kHz、16-bit 單聲道的 PCM（Buffer）與取樣率。 */
export async function speakLocal(text, { env = process.env } = {}) {
  // 載入失敗時不留著失敗的結果，下一次（例如裝好之後）重新載入
  engine ??= load(env).catch((err) => {
    engine = null;
    throw err;
  });
  const speak = await engine;
  const pause = new Float32Array(Math.round(INNER_PAUSE * SAMPLE_RATE));
  const parts = [];
  for (const s of sentences(toReading(text))) parts.push(await speak(s), pause);
  const samples = new Float32Array(parts.slice(0, -1).reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts.slice(0, -1)) { samples.set(p, at); at += p.length; }
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s * 32767))), i * 2));
  return { pcm, rate: SAMPLE_RATE };
}
