#!/usr/bin/env node
// 口述簡報（#11）選語音供應商用：請 Azure、Gemini、Fish Audio 念同樣幾句週報，產生一頁試聽比較。
// 只給開發者用，不屬於 skill，不會跟著 plugin 發出去。
//
// 用法（金鑰放在 repo 外面，例如 ~/.tts-trial.env，再 source）：
//   AZURE_SPEECH_KEY=… AZURE_SPEECH_REGION=eastasia \
//   GEMINI_API_KEY=… \
//   FISH_API_KEY=… FISH_VOICE=<聲音模型 id> \
//   node tools/tts-trial.mjs [--out docs/worklog/tts-trial] [--lines 自己的句子.txt] [--dry-run]
//
// 沒設定金鑰的供應商會跳過。句子會送到各家的雲端服務：預設句子是虛構的，自己的句子不要放公司內部的內容。

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

// 預設句子：虛構的週報內容，刻意放人名、英文產品名、數字，這些最容易念錯
export const DEFAULT_LINES = [
  "本週完成三件事：首頁改版上線、付款流程修正，還有 iOS 版的推播通知。",
  "小美和 David 一起把 Dashboard 的載入時間，從四秒降到一點二秒。",
  "下週開始串接 Stripe 和 LINE Pay，預計週五前交付測試版。",
];

export function plan(env) {
  const voices = [];
  if (env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION) {
    for (const voice of (env.AZURE_VOICES || "zh-TW-HsiaoChenNeural,zh-TW-YunJheNeural").split(",")) {
      voices.push({ provider: "azure", voice: voice.trim(), label: `Azure ${voice.trim()}` });
    }
  }
  if (env.GEMINI_API_KEY) {
    const model = env.GEMINI_TTS_MODEL || "gemini-3.8-flash-tts";
    for (const voice of (env.GEMINI_VOICES || "Kore,Puck").split(",")) {
      voices.push({ provider: "gemini", voice: voice.trim(), label: `Gemini ${voice.trim()}（${model}）`, model });
    }
  }
  if (env.FISH_API_KEY) {
    const model = env.FISH_MODEL || "s2-pro";
    if (env.FISH_VOICE) voices.push({ provider: "fish", voice: env.FISH_VOICE, label: `Fish Audio（${model}）`, model });
    if (env.FISH_CLONE_VOICE) voices.push({ provider: "fish", voice: env.FISH_CLONE_VOICE, label: `Fish Audio 複製聲音（${model}）`, model });
  }
  return voices;
}

export function missing(env) {
  const notes = [];
  if (!env.AZURE_SPEECH_KEY || !env.AZURE_SPEECH_REGION) notes.push("Azure：要 AZURE_SPEECH_KEY 與 AZURE_SPEECH_REGION");
  if (!env.GEMINI_API_KEY) notes.push("Gemini：沒有 GEMINI_API_KEY（到 Google AI Studio 申請）");
  if (!env.FISH_API_KEY) notes.push("Fish Audio：沒有 FISH_API_KEY");
  else if (!env.FISH_VOICE && !env.FISH_CLONE_VOICE) notes.push("Fish Audio：有金鑰但沒有 FISH_VOICE（或 FISH_CLONE_VOICE），不知道用哪個聲音");
  return notes;
}

const escapeXml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// text 會被一字不漏念出來，語氣說明只能放 speech_metadata.style。
// 口音不寫在這裡，靠選聲音決定（官方文件的建議）。環境變數 GEMINI_STYLE 設成空字串就不帶。
const GEMINI_STYLE = "natural and conversational, like giving a weekly progress update to colleagues";

/** 只組請求、不送出，測試才不用打 API。 */
export function request(v, text, env) {
  if (v.provider === "azure") {
    const lang = v.voice.split("-").slice(0, 2).join("-");
    const ssml = `<speak version="1.0" xml:lang="${lang}"><voice name="${escapeXml(v.voice)}">${escapeXml(text)}</voice></speak>`;
    return {
      url: `https://${env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`,
      init: {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY,
          "Content-Type": "application/ssml+xml",
          "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
          "User-Agent": "tts-trial",
        },
        body: ssml,
      },
    };
  }
  if (v.provider === "gemini") {
    const style = env.GEMINI_STYLE ?? GEMINI_STYLE;
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(v.model)}:generateContent`,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [style ? { text, speech_metadata: { style } } : { text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: v.voice } } },
          },
        }),
      },
    };
  }
  if (v.provider === "fish") {
    return {
      url: "https://api.fish.audio/v1/tts",
      init: {
        method: "POST",
        headers: { Authorization: `Bearer ${env.FISH_API_KEY}`, "Content-Type": "application/json", model: v.model },
        body: JSON.stringify({ text, reference_id: v.voice, format: "mp3" }),
      },
    };
  }
  throw new Error(`不認得的供應商：${v.provider}`);
}

/** 16-bit PCM 包成 WAV：Gemini 回的是沒有檔頭的 PCM，瀏覽器不能直接播。 */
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

/** 音訊在 inlineData：base64 PCM，取樣率寫在 mimeType（例如 audio/L16;codec=pcm;rate=24000）。 */
export function geminiAudio(json) {
  const part = json?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part) {
    const why = json?.promptFeedback?.blockReason ?? json?.candidates?.[0]?.finishReason;
    throw new Error(`回應裡沒有音訊${why ? `（${why}）` : ""}`);
  }
  const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType ?? "")?.[1]) || 24000;
  return wav(stripProvenance(Buffer.from(part.inlineData.data, "base64")), rate);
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

async function audioOf(v, res) {
  if (v.provider === "gemini") return { bytes: geminiAudio(await res.json()), ext: "wav" };
  return { bytes: Buffer.from(await res.arrayBuffer()), ext: "mp3" };
}

export function passages(lines) {
  const each = lines.map((text, i) => ({ id: String(i + 1), title: `第 ${i + 1} 句`, text }));
  return lines.length > 1 ? [...each, { id: "all", title: "整段（幾句接在一起念）", text: lines.join("") }] : each;
}

/** Fish Audio 照 UTF-8 bytes 計費：中文一字 3 bytes。費率會變，只當參考。 */
export function fishCost(lines, usdPerMillionBytes = 15) {
  const bytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line, "utf8"), 0);
  return { bytes, usd: (bytes / 1e6) * usdPerMillionBytes };
}

const slug = (s) => s.replace(/[^\w.-]+/g, "_");

export function page(items, results) {
  const rows = items
    .map((item) => {
      const cells = results
        .filter((r) => r.id === item.id)
        .map((r) =>
          r.file
            ? `<div class="cell"><div class="who">${escapeXml(r.label)}</div><audio controls preload="none" src="${escapeXml(r.file)}"></audio><div class="ms">${r.ms} ms</div></div>`
            : `<div class="cell bad"><div class="who">${escapeXml(r.label)}</div><div>失敗：${escapeXml(r.error)}</div></div>`,
        )
        .join("");
      return `<section><h2>${escapeXml(item.title)}</h2><p class="line">${escapeXml(item.text)}</p><div class="grid">${cells}</div></section>`;
    })
    .join("");
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>TTS 試聽比較</title><style>
body{font-family:"PingFang TC","Noto Sans TC",sans-serif;margin:32px;background:#f6f6f4;color:#222}
h1{font-size:22px}h2{font-size:16px;margin:28px 0 6px}.line{font-size:18px;margin:0 0 12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
.cell{background:#fff;border-radius:10px;padding:12px}.who{font-weight:600;margin-bottom:8px}.ms{color:#888;font-size:12px;margin-top:4px}
.bad{color:#b42318}audio{width:100%}
</style></head><body><h1>TTS 試聽比較</h1><p>同一句的各家版本排在一起。聽口音（台灣華語）、人名與英文產品名、數字、斷句；最後的「整段」比較幾句接在一起時語氣連不連貫。</p>${rows}</body></html>\n`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string", default: "docs/worklog/tts-trial" },
      lines: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const lines = values.lines
    ? (await readFile(values.lines, "utf8")).split("\n").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_LINES;
  const voices = plan(process.env);
  const items = passages(lines);
  for (const note of missing(process.env)) console.log(`略過 ${note}`);
  const cost = fishCost(items.map((item) => item.text));
  console.log(`${lines.length} 句（加整段共 ${items.length} 段）、${voices.length} 個聲音；Fish Audio 每個聲音約 ${cost.bytes} bytes ≈ US$${cost.usd.toFixed(4)}`);
  if (voices.length === 0) {
    console.log("沒有可以試的供應商，請先設定金鑰（見檔案開頭的用法）。");
    process.exitCode = 1;
    return;
  }
  if (values["dry-run"]) {
    for (const v of voices) console.log(`會試：${v.label}`);
    return;
  }

  await mkdir(values.out, { recursive: true });
  const results = [];
  for (const v of voices) {
    for (const item of items) {
      const { url, init } = request(v, item.text, process.env);
      const started = Date.now();
      try {
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}：${(await res.text()).slice(0, 200)}`);
        const { bytes, ext } = await audioOf(v, res);
        const file = `${slug(v.provider)}-${slug(v.voice)}-${item.id}.${ext}`;
        await writeFile(path.join(values.out, file), bytes);
        results.push({ id: item.id, label: v.label, file, ms: Date.now() - started });
        console.log(`✔ ${v.label} ${item.title} → ${file}`);
      } catch (err) {
        results.push({ id: item.id, label: v.label, error: err.message });
        console.log(`✘ ${v.label} ${item.title}：${err.message}`);
      }
    }
  }
  const html = path.join(values.out, "index.html");
  await writeFile(html, page(items, results));
  console.log(`試聽頁：${html}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
