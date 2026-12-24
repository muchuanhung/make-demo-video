// 本機語音轉文字（SenseVoice）：逐字時間對一頁旁白的音檔拿每個字的時間；錄音輸入把使用者的錄音轉成逐字稿。
// sherpa-onnx-node 不是外掛的依賴，第一次用時才裝到快取資料夾（assets.mjs），所以用 createRequire 從那裡載入。
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { readWav } from "../tts.mjs";
import { parseVariants, variantsFor } from "./align.mjs";
import { MODEL, VAD, VARIANTS, installHint, runtimeDir, wordTimingDir, wordTimingStatus } from "./assets.mjs";

export const RATE = 16000;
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

// 從快取資料夾載入 sherpa-onnx-node 與 SenseVoice。
// itn 是「反正規化」：開了會加標點、數字寫成阿拉伯數字（錄音逐字稿要）；逐字時間不開，數字照念的寫成國字、不加標點，對齊時比較單純
function open(env, { itn, vad }) {
  const status = wordTimingStatus(env, { vad });
  if (!status.ready) throw new Error(installHint(status));
  const dir = wordTimingDir(env);
  const sherpa = createRequire(path.join(runtimeDir(dir), "package.json"))("sherpa-onnx-node");
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: path.join(dir, "model.int8.onnx"), language: "zh", useInverseTextNormalization: itn ? 1 : 0 },
      tokens: path.join(dir, "tokens.txt"),
      numThreads: 2,
      debug: 0,
    },
  });
  const decode = (samples) => {
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples });
    recognizer.decode(stream);
    return recognizer.getResult(stream);
  };
  return { sherpa, dir, decode };
}

/**
 * 載入模型，回傳 recognize(wavBuffer) → { model, tokens, timestamps, variants }（存進旁白的 .json，見 narration.mjs 的 timingFile）。
 * 還沒裝時丟錯。一次載入、整份旁白共用（載入約 1 秒，一頁約 0.1 秒）。
 */
export async function loadRecognizer(env = process.env) {
  const { dir, decode } = open(env, { itn: false, vad: false });
  const table = parseVariants(await readFile(path.join(dir, VARIANTS.name), "utf8"));
  return (wavBuffer) => {
    const audio = readWav(wavBuffer);
    const { tokens, timestamps } = decode(to16k(audio.samples, audio.rate));
    return { model: MODEL, tokens, timestamps: timestamps.map((t) => Math.round(t * 1000) / 1000), variants: variantsFor(tokens, table) };
  };
}

const WINDOW = 512; // Silero VAD 一次吃 512 個取樣（16 kHz 時 0.032 秒）

/**
 * 錄音輸入在本機轉文字：回傳 transcribe(samples) → [{ at, end, text, tokens }]（秒；tokens 是每個字與標點 [{ text, at }]，at 也是在整段錄音裡的秒數；samples 是 16 kHz 單聲道的 Float32Array）。
 * 先用 VAD 照有沒有人在講話切段（一段最長 20 秒，SenseVoice 一次處理約 30 秒內的音檔最準），每段各轉一次。
 * 認出來的是簡體字，整理成旁白時再轉繁體（cuts/narrated-slides/cut.md 的「錄音輸入」）。
 */
export function loadTranscriber(env = process.env) {
  const { sherpa, dir, decode } = open(env, { itn: true, vad: true });
  return (samples) => {
    const vad = new sherpa.Vad(
      {
        sileroVad: { model: path.join(dir, VAD.name), threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, maxSpeechDuration: 20, windowSize: WINDOW },
        sampleRate: RATE,
        numThreads: 1,
        debug: 0,
      },
      60,
    );
    const out = [];
    const drain = () => {
      while (!vad.isEmpty()) {
        const seg = vad.front(false);
        vad.pop();
        const { text, tokens, timestamps } = decode(seg.samples);
        const at = seg.start / RATE;
        if (text.trim()) out.push({ at, end: at + seg.samples.length / RATE, text: text.trim(), tokens: tokens.map((t, i) => ({ text: t, at: at + timestamps[i] })) });
      }
    };
    for (let i = 0; i < samples.length; i += WINDOW) {
      vad.acceptWaveform(samples.subarray(i, i + WINDOW));
      drain();
    }
    vad.flush();
    drain();
    return out;
  };
}
