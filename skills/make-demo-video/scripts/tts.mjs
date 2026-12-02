// 口述簡報的旁白合成：組 Gemini 請求、把回應變成 WAV、估費用。
// 金鑰只從環境變數讀，只放在請求標頭，不寫進任何檔案。
import { createHash } from "node:crypto";

const GEMINI_STYLE = "natural and conversational, like giving a weekly progress update to colleagues";

/**
 * 目前只接 Gemini，本機語音之後另外做。
 * 語氣說明照 Gemini 文件放 speech_metadata.style；口音靠選聲音決定，不寫在 style 裡。
 */
export function pickVoice(env) {
  if (!env.GEMINI_API_KEY) {
    throw new Error("沒有 GEMINI_API_KEY：到 Google AI Studio（aistudio.google.com）的 API keys 頁申請，設成環境變數再重跑。費用由金鑰的帳號付");
  }
  return {
    provider: "gemini",
    model: env.GEMINI_TTS_MODEL || "gemini-3.8-flash-tts",
    voice: env.GEMINI_VOICE || "Kore",
    style: env.GEMINI_STYLE ?? GEMINI_STYLE,
  };
}

/** 音檔的檔名：同一段字、同一個聲音永遠同一個名字，改了任何一項才重新合成。 */
export function cacheKey(v, text) {
  return createHash("sha256").update(JSON.stringify([v.provider, v.model, v.voice, v.style, text])).digest("hex").slice(0, 16);
}

export function geminiRequest(v, text, key) {
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(v.model)}:generateContent`,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [v.style ? { text, speech_metadata: { style: v.style } } : { text }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: v.voice } } },
        },
      }),
    },
  };
}

export function wav(pcm, rate = 24000, channels = 1) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVE", 8);
  head.write("fmt ", 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/** -1…1 的取樣轉回 16-bit PCM（readWav 的反向）。 */
export function toPcm(samples) {
  const buf = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  return buf;
}

/** 讀 16-bit PCM 的 WAV（混音用）：照區塊找 fmt 與 data，其他區塊略過；多聲道取第一聲道。 */
export function readWav(buf) {
  let rate = 0, channels = 1, data = null;
  for (let i = 12; i + 8 <= buf.length; ) {
    const id = buf.toString("ascii", i, i + 4);
    const size = buf.readUInt32LE(i + 4);
    if (id === "fmt ") {
      channels = buf.readUInt16LE(i + 10);
      rate = buf.readUInt32LE(i + 12);
      if (buf.readUInt16LE(i + 22) !== 16) throw new Error("旁白音檔要是 16-bit PCM 的 WAV");
    } else if (id === "data") data = buf.subarray(i + 8, Math.min(buf.length, i + 8 + size));
    i += 8 + size + (size % 2);
  }
  if (!rate || !data) throw new Error("看不懂的 WAV：找不到 fmt 或 data 區塊");
  const n = Math.floor(data.length / 2 / channels);
  const samples = new Float32Array(n);
  for (let k = 0; k < n; k++) samples[k] = data.readInt16LE(k * channels * 2) / 32768;
  return { rate, channels, samples, seconds: n / rate };
}

/**
 * Gemini 的 PCM 結尾附了 C2PA 內容憑證，不切掉會在結尾播出約 0.16 秒雜音。
 * 格式是「"C2PA" + 小端序長度」的區塊，裡面是大端序長度的 jumb box。
 * 取第一個延伸到檔尾的 jumb：巢狀的 jumb 排在外層後面。PCM 裡碰巧出現的 "jumb" 長度對不上，不切。
 */
export function stripProvenance(pcm) {
  for (let j = pcm.indexOf("jumb"); j >= 0; j = pcm.indexOf("jumb", j + 1)) {
    let start = j - 4;
    if (start < 0 || pcm.readUInt32BE(start) !== pcm.length - start) continue;
    const size = pcm.length - start;
    if (start >= 8 && pcm.toString("ascii", start - 8, start - 4) === "C2PA" && pcm.readUInt32LE(start - 4) === size) start -= 8;
    return pcm.subarray(0, start);
  }
  return pcm;
}

export function geminiAudio(json) {
  const part = json?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part) {
    const why = json?.promptFeedback?.blockReason ?? json?.candidates?.[0]?.finishReason;
    throw new Error(`回應裡沒有音訊${why ? `（${why}）` : ""}`);
  }
  const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType ?? "")?.[1]) || 24000;
  return wav(stripProvenance(Buffer.from(part.inlineData.data, "base64")), rate);
}

const BACKOFF = [10, 20, 40];
const MAX_WAIT = 60; // 秒：要等更久就不重試，直接說明
/**
 * 第 attempt 次失敗後要等幾秒再試；不該重試時回傳 null。
 * 429（免費額度每分鐘只能呼叫幾次）與 5xx 才重試；回應有 RetryInfo 的 retryDelay 就照它。
 */
export function retryAfter(status, body, attempt) {
  if (attempt >= BACKOFF.length || !(status === 429 || status >= 500)) return null;
  const delay = body?.error?.details?.find((d) => d?.retryDelay)?.retryDelay;
  const seconds = Number.parseFloat(delay);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : BACKOFF[attempt];
}

/** 合成一段旁白，回傳 WAV。fetch、sleep 可以換成假的（測試用）。 */
export async function synthesize(v, text, { env = process.env, fetch = globalThis.fetch, sleep = (s) => new Promise((r) => setTimeout(r, s * 1000)), log = () => {} } = {}) {
  const { url, init } = geminiRequest(v, text, env.GEMINI_API_KEY);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
    if (res.ok) return geminiAudio(await res.json());
    const raw = await res.text();
    let body = null;
    try { body = JSON.parse(raw); } catch {}
    const wait = retryAfter(res.status, body, attempt);
    if (wait == null) throw new Error(`Gemini 語音合成失敗：HTTP ${res.status}：${(body?.error?.message ?? raw).slice(0, 300)}`);
    // 要等超過一分鐘通常是今天的額度用完了（免費額度太平洋時間午夜重置），不要讓人對著終端機乾等
    if (wait > MAX_WAIT) {
      throw new Error(`Gemini 的額度用完了（HTTP ${res.status}），要等約 ${Math.ceil(wait / 60)} 分鐘才會恢復。可以晚點再跑，或到 Google AI Studio 綁帳單改用付費額度。`);
    }
    log(`Gemini 回 HTTP ${res.status}，${wait} 秒後重試（第 ${attempt + 1} 次）`);
    await sleep(wait);
  }
}

// Gemini TTS 照輸出的音訊計費：每秒 25 個 token，gemini-3.8-flash-tts 每百萬 token 9 美元（2026 年底前的價格，2027 起 18 美元）。
// 輸入的文字費用小到可以忽略。秒數照試聽時量到的每秒約 6 個中文字估。
const CHARS_PER_SECOND = 6;
const USD_PER_SECOND = { gemini: (25 * 9) / 1e6 };

/** 合成這些字大約要多少錢（美元，只當參考）。 */
export function estimate(v, texts) {
  const chars = texts.reduce((n, t) => n + [...t.replace(/\s/g, "")].length, 0);
  const seconds = Math.round((chars / CHARS_PER_SECOND) * 10) / 10;
  return { chars, seconds, usd: seconds * USD_PER_SECOND[v.provider] };
}
