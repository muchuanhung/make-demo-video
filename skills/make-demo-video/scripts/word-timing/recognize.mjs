// 逐字時間：從快取資料夾載入 sherpa-onnx-node 與 SenseVoice 模型，對一頁旁白的音檔做語音轉文字，拿到每個字的時間。
// sherpa-onnx-node 不是外掛的依賴，第一次用時才裝到快取資料夾（assets.mjs），所以用 createRequire 從那裡載入。
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { readWav } from "../tts.mjs";
import { parseVariants, variantsFor } from "./align.mjs";
import { MODEL, VARIANTS, installHint, runtimeDir, wordTimingDir, wordTimingStatus } from "./assets.mjs";

const RATE = 16000;
// 模型吃 16 kHz；自己先轉（線性內插），sherpa-onnx 自己轉時每一頁都會在 stderr 印一段訊息
function to16k(samples, rate) {
  if (rate === RATE) return samples;
  const out = new Float32Array(Math.floor((samples.length * RATE) / rate));
  for (let i = 0; i < out.length; i++) {
    const x = (i * rate) / RATE, k = Math.floor(x), f = x - k;
    out[i] = samples[k] * (1 - f) + (samples[k + 1] ?? samples[k]) * f;
  }
  return out;
}

/**
 * 載入模型，回傳 recognize(wavBuffer) → { model, tokens, timestamps, variants }（存進旁白的 .json，見 narration.mjs 的 timingFile）。
 * 還沒裝時丟錯。一次載入、整份旁白共用（載入約 1 秒，一頁約 0.1 秒）。
 */
export async function loadRecognizer(env = process.env) {
  const status = wordTimingStatus(env);
  if (!status.ready) throw new Error(installHint(status));
  const dir = wordTimingDir(env);
  const sherpa = createRequire(path.join(runtimeDir(dir), "package.json"))("sherpa-onnx-node");
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      // 不做反正規化：數字照念的寫成國字，標點也不加，對齊時比較單純
      senseVoice: { model: path.join(dir, "model.int8.onnx"), language: "zh", useInverseTextNormalization: 0 },
      tokens: path.join(dir, "tokens.txt"),
      numThreads: 2,
      debug: 0,
    },
  });
  const table = parseVariants(await readFile(path.join(dir, VARIANTS.name), "utf8"));
  return (wavBuffer) => {
    const audio = readWav(wavBuffer);
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples: to16k(audio.samples, audio.rate) });
    recognizer.decode(stream);
    const { tokens, timestamps } = recognizer.getResult(stream);
    return { model: MODEL, tokens, timestamps: timestamps.map((t) => Math.round(t * 1000) / 1000), variants: variantsFor(tokens, table) };
  };
}
