// 口述簡報的旁白合成：組 Gemini／Azure／Fish Audio 的請求、把回應變成 WAV、估費用；本機語音見 local-tts/。
// 金鑰只從環境變數讀，只放在請求標頭，不寫進任何檔案。
import { createHash } from "node:crypto";
import { installHint, localTtsStatus } from "./local-tts/assets.mjs";

const GEMINI_STYLE = "natural and conversational, like giving a weekly progress update to colleagues";

/**
 * 旁白的供應商與面板上給使用者選的聲音（分鏡表最上層的 tts 與 voice）；第一個是預設。
 * Fish Audio 沒有內建聲音：用環境變數 FISH_VOICE 指定聲音模型 id（例如自己複製的聲音）。
 * bySentence：一句一句合成（每句一個音檔），聲音每次都一樣的才這樣做；其他整份一次合成再切頁（narration.mjs 的 deckTodo）。
 * 面板（hooks/register.tsx）有一份一樣的清單，改這裡要一起改；panel-lists.test.mjs 會對照兩份。
 */
export const PROVIDERS = {
  gemini: {
    label: "Gemini",
    sendTo: "Google 的 Gemini API",
    voices: [
      { id: "Kore", label: "Kore 女聲" },
      { id: "Achird", label: "Achird 男聲" },
    ],
  },
  azure: {
    label: "Azure",
    sendTo: "Microsoft 的 Azure 語音服務",
    bySentence: true,
    voices: [
      { id: "zh-TW-HsiaoChenNeural", label: "HsiaoChen 女聲" },
      { id: "zh-TW-YunJheNeural", label: "YunJhe 男聲" },
    ],
  },
  fish: { label: "Fish Audio", sendTo: "Fish Audio", voices: [] },
  // 在這台電腦上合成（PrimeTTS），文字不送出去；第一次用要下載模型（local-tts.mjs）
  local: { label: "本機", sendTo: null, bySentence: true, voices: [{ id: "xinran", label: "心然 女聲" }] },
};
export const VOICES = PROVIDERS.gemini.voices;

/**
 * 這份分鏡表用哪一家、哪個聲音（不檢查金鑰，面板與 attachNarration 也用）。
 * 供應商：分鏡表的 tts 優先；沒寫時見 defaultProvider。
 * 聲音：分鏡表的 voice（面板上選的）優先，其次各家的環境變數，都沒有用那一家的預設。
 * Gemini 的語氣說明照官方文件放 speech_metadata.style；口音靠選聲音決定，不寫在 style 裡。
 */
export function resolveVoice(env, board = {}) {
  const provider = board.tts || defaultProvider(env);
  // 本機目前只有一個聲音，分鏡表的 voice 由 voiceProblems 擋下別家的名字
  if (provider === "local") return { provider, model: "primetts-v2", voice: PROVIDERS.local.voices[0].id, style: "" };
  if (provider === "azure") {
    return { provider, model: "azure-neural", voice: board.voice || env.AZURE_VOICE || PROVIDERS.azure.voices[0].id, style: "" };
  }
  if (provider === "fish") {
    return { provider, model: env.FISH_MODEL || "s2-pro", voice: board.voice || env.FISH_VOICE || "", style: "" };
  }
  return {
    provider: "gemini",
    model: env.GEMINI_TTS_MODEL || "gemini-3.8-flash-tts",
    voice: board.voice || env.GEMINI_VOICE || VOICES[0].id,
    style: env.GEMINI_STYLE ?? GEMINI_STYLE,
  };
}

/** 分鏡表沒寫 tts 時用哪一家：有 GEMINI_API_KEY 用 Gemini，否則用本機語音（不看 Azure、Fish Audio 的金鑰，那兩家要寫 tts 才用）。 */
export const defaultProvider = (env) => (env.GEMINI_API_KEY ? "gemini" : "local");

/** 選聲音並確認那一家的金鑰都設好了；缺什麼就說怎麼申請。 */
export function pickVoice(env, board = {}) {
  const v = resolveVoice(env, board);
  if (v.provider === "azure" && !(env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION)) {
    throw new Error("Azure 要 AZURE_SPEECH_KEY 與 AZURE_SPEECH_REGION：到 Azure 入口網站建立「語音服務」資源，金鑰與區域（例如 eastasia）設成環境變數再重跑。費用由那個 Azure 帳號付");
  }
  if (v.provider === "fish") {
    if (!env.FISH_API_KEY) throw new Error("Fish Audio 要 FISH_API_KEY：到 fish.audio 的 API 頁申請，設成環境變數再重跑。費用由那個帳號付");
    if (!v.voice) throw new Error("Fish Audio 要指定聲音：把聲音模型 id（例如自己複製的聲音）設成環境變數 FISH_VOICE，或寫在分鏡表的 voice");
  }
  if (v.provider === "local") {
    const status = localTtsStatus(env);
    if (!status.ready) throw new Error(installHint(status));
  }
  if (v.provider === "gemini" && !env.GEMINI_API_KEY) {
    throw new Error("沒有 GEMINI_API_KEY：到 Google AI Studio（aistudio.google.com）的 API keys 頁申請，設成環境變數再重跑。費用由金鑰的帳號付");
  }
  return v;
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

const escapeXml = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const SAMPLE_RATE = 24000;

/** 各家的請求（只組、不送出，測試才不用打 API）。金鑰只放在標頭。 */
export function ttsRequest(v, text, env) {
  if (v.provider === "azure") {
    const lang = v.voice.split("-").slice(0, 2).join("-");
    return {
      url: `https://${env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`,
      init: {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY,
          "Content-Type": "application/ssml+xml",
          "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm",
          "User-Agent": "make-demo-video",
        },
        body: `<speak version="1.0" xml:lang="${lang}"><voice name="${escapeXml(v.voice)}">${escapeXml(text)}</voice></speak>`,
      },
    };
  }
  if (v.provider === "fish") {
    return {
      url: "https://api.fish.audio/v1/tts",
      init: {
        method: "POST",
        headers: { Authorization: `Bearer ${env.FISH_API_KEY}`, "Content-Type": "application/json", model: v.model },
        body: JSON.stringify({ text, reference_id: v.voice, format: "pcm", sample_rate: SAMPLE_RATE }),
      },
    };
  }
  return geminiRequest(v, text, env.GEMINI_API_KEY);
}

/** 回應 → WAV：Gemini 是 JSON 裡的 base64 PCM，Azure 直接是 WAV，Fish Audio 是沒有檔頭的 PCM。 */
async function audioOf(v, res) {
  if (v.provider === "gemini") return geminiAudio(await res.json());
  const body = Buffer.from(await res.arrayBuffer());
  if (v.provider === "fish") return wav(body, SAMPLE_RATE);
  readWav(body); // 不是 16-bit PCM 的 WAV 就在這裡停下，不存一個之後讀不了的音檔
  return body;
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
  if (v.provider === "local") {
    const { speakLocal } = await import("./local-tts/engine.mjs");
    const { pcm, rate } = await speakLocal(text, { env });
    return wav(pcm, rate);
  }
  const { url, init } = ttsRequest(v, text, env);
  const name = PROVIDERS[v.provider]?.label ?? v.provider;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
    if (res.ok) return audioOf(v, res);
    const raw = await res.text();
    let body = null;
    try { body = JSON.parse(raw); } catch {}
    // Azure 的 429 把要等幾秒放在 Retry-After 標頭
    const header = Number.parseFloat(res.headers?.get?.("retry-after") ?? "");
    const wait = Number.isFinite(header) && header > 0 && attempt < BACKOFF.length ? Math.ceil(header) : retryAfter(res.status, body, attempt);
    if (wait == null) throw new Error(`${name} 語音合成失敗：HTTP ${res.status}：${String(body?.error?.message ?? body?.message ?? raw).slice(0, 300)}`);
    // 要等超過一分鐘通常是今天的額度用完了（Gemini 免費額度太平洋時間午夜重置），不要讓人對著終端機乾等
    if (wait > MAX_WAIT) {
      const fix = v.provider === "gemini" ? "到 Google AI Studio 綁帳單改用付費額度" : `到 ${name} 的後台看額度與方案`;
      throw new Error(`${name} 的額度用完了（HTTP ${res.status}），要等約 ${Math.ceil(wait / 60)} 分鐘才會恢復。可以晚點再跑，或${fix}。`);
    }
    log(`${name} 回 HTTP ${res.status}，${wait} 秒後重試（第 ${attempt + 1} 次）`);
    await sleep(wait);
  }
}

// Gemini TTS 照輸出的音訊計費：每秒 25 個 token，gemini-3.8-flash-tts 每百萬 token 9 美元（2026 年底前的價格，2027 起 18 美元）。
// 輸入的文字費用小到可以忽略。秒數照試聽時量到的每秒約 6 個中文字估。
const CHARS_PER_SECOND = 6;
const USD_PER_SECOND = (25 * 9) / 1e6;
// Azure 神經語音照送出的字數計費，每百萬字 15 美元；Fish Audio 照 UTF-8 bytes，每百萬 bytes 15 美元（中文一字 3 bytes）。費率會變，只當參考。
const USD_PER_MILLION = { azure: 15, fish: 15 };

/** 合成這些字大約要多少錢（美元，只當參考）。 */
export function estimate(v, texts) {
  const chars = texts.reduce((n, t) => n + [...t.replace(/\s/g, "")].length, 0);
  const seconds = Math.round((chars / CHARS_PER_SECOND) * 10) / 10;
  if (v.provider === "azure") return { chars, seconds, usd: (chars * USD_PER_MILLION.azure) / 1e6 };
  if (v.provider === "local") return { chars, seconds, usd: 0 };
  if (v.provider === "fish") {
    const bytes = texts.reduce((n, t) => n + Buffer.byteLength(t.replace(/\s/g, ""), "utf8"), 0);
    return { chars, seconds, usd: (bytes * USD_PER_MILLION.fish) / 1e6 };
  }
  return { chars, seconds, usd: seconds * USD_PER_SECOND };
}
