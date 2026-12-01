// 口述簡報的時間：一頁的長度跟著旁白走；條列與字幕什麼時候出現，先照字數比例估。
// 整段合成的音檔沒有句界，精確的時間要等語音轉文字（之後的 PR）。
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { cacheKey, estimate, readWav } from "./tts.mjs";

/** 旁白前後的留白（秒）：前面讓標題先進場，後面讓最後一句念完停一下再換頁。 */
export const PAD = { before: 0.4, after: 0.8 };

const SKIP = /[\s\p{P}\p{S}]/u;
const units = (text) => [...text].filter((c) => !SKIP.test(c)).length;
/**
 * 念這段字大約花多少「拍」：中文一字一拍，英文一個詞照母音組數算（Dashboard 2、Stripe 2），不照字母算。
 * 照字母算時英文多的句子，後面的字幕、條列會晚將近 1 秒（2026-12-01 用 Gemini 實測）。
 */
const spoken = (text) => {
  const words = text.match(/[A-Za-z]+/g) || [];
  const syllables = words.reduce((n, w) => n + Math.max(1, (w.match(/[aeiouy]+/gi) || []).length), 0);
  return syllables + units(text.replace(/[A-Za-z]+/g, ""));
};
const r3 = (x) => Math.round(x * 1000) / 1000;
const MAX_SUB = 22; // 一段字幕最多幾個字，超過就在逗號切開
const CHARS_PER_SECOND = 6; // 還沒合成時估長度用：試聽時量到每秒約 6 個中文字

/** from、to 是念到這裡的拍數（spoken），跟念的時間成比例。 */
export function splitSubs(text) {
  const pieces = [];
  for (const sentence of text.match(/[^。！？；!?;]+[。！？；!?;]*/g) || []) {
    if (units(sentence) <= MAX_SUB) { pieces.push(sentence); continue; }
    let buf = "";
    for (const part of sentence.match(/[^，、：,:]+[，、：,:]*/g)) {
      if (buf && units(buf + part) > MAX_SUB) { pieces.push(buf); buf = ""; }
      buf += part;
    }
    if (buf) pieces.push(buf);
  }
  let at = 0;
  return pieces.map((p) => p.trim()).filter(Boolean).map((p) => {
    const from = at;
    at += spoken(p);
    return { text: p, from, to: at };
  });
}

const norm = (text) => [...text].filter((c) => !SKIP.test(c)).join("").toLowerCase();

/** 條列這一項在旁白裡的位置（字數）；整句找不到就用前 4 個字找，再找不到回傳 null。 */
function locate(said, item, after) {
  const needle = norm(item);
  for (const n of [needle, needle.slice(0, 4)]) {
    if (n.length < 1) continue;
    const i = said.indexOf(n, after);
    if (i >= 0) return i;
  }
  return null;
}

/** audioSeconds 是旁白音檔的長度；回傳的時間都是這一頁裡的秒數。 */
export function planSlide({ narration, items = [], audioSeconds }) {
  const said = norm(narration);
  const total = Math.max(1, spoken(said));
  const timeOf = (offset) => PAD.before + (audioSeconds * offset) / total;

  // 找得到的照念到的位置；找不到的先留空，等一下平均插在前後兩項之間
  let after = 0;
  const found = items.map((item) => {
    const i = locate(said, item, after);
    if (i == null) return null;
    after = i + 1;
    return timeOf(spoken(said.slice(0, i))) - 0.15;
  });
  const end = PAD.before + audioSeconds * 0.9;
  const itemsAt = [];
  for (let i = 0; i < found.length; i++) {
    if (found[i] != null) { itemsAt.push(found[i]); continue; }
    const prev = itemsAt.at(-1) ?? PAD.before;
    let j = i;
    while (j < found.length && found[j] == null) j++;
    const next = found[j] ?? end;
    itemsAt.push(prev + (next - prev) / (j - i + 1));
  }
  let last = 0.3;
  const ordered = itemsAt.map((t) => (last = Math.max(last, r3(t))));

  const subs = splitSubs(narration).map((s) => ({ at: r3(timeOf(s.from)), end: r3(timeOf(s.to)), text: s.text }));
  return { seconds: r3(PAD.before + audioSeconds + PAD.after), audioAt: PAD.before, itemsAt: ordered, subs };
}

/**
 * 旁白頁的 seconds、itemsAt、subs 照音檔算；音檔用 narration/index.json 記的聲音找。
 * 對不到音檔的頁照字數估長度、列在 missing：縮圖與檢查照樣能跑，只有算圖擋下。
 */
export async function attachNarration(board, dir) {
  const slides = (board.scenes || []).map((s, row) => ({ s, row })).filter(({ s }) => String(s.shot || "").startsWith("slide-"));
  const out = { problems: [], missing: [], clips: [] };
  if (!slides.length) return out;
  const index = path.join(dir, "narration", "index.json");
  const voice = existsSync(index) ? JSON.parse(await readFile(index, "utf8")).voice : null;
  for (const { s, row } of slides) {
    const where = `第 ${row + 1} 幕（${s.shot}）`;
    if (!s.narration) { out.problems.push(`${where}：少了 narration（這一頁要念的話）`); continue; }
    const file = voice && path.join(dir, "narration", cacheKey(voice, s.narration) + ".wav");
    const ready = file && existsSync(file);
    if (!ready) out.missing.push({ row, message: `${where}：旁白還沒合成或改過字，長度先照字數估；算圖前要跑 narrate.mjs（費用照 --dry-run 估的問過使用者再跑）` });
    const audio = ready ? readWav(await readFile(file)) : null;
    const audioSeconds = audio ? audio.seconds : Math.max(1, spoken(s.narration) / CHARS_PER_SECOND);
    const plan = planSlide({ narration: s.narration, items: s.items, audioSeconds });
    Object.assign(s, { seconds: plan.seconds, itemsAt: plan.itemsAt, subs: plan.subs });
    if (audio) s.wave = { at: plan.audioAt, step: WAVE_STEP, levels: waveLevels(audio.samples, audio.rate, WAVE_STEP) };
    if (ready) out.clips.push({ row, at: plan.audioAt, file });
  }
  return out;
}

const WAVE_STEP = 0.05; // 聲波每格幾秒

/**
 * 聲波：每 step 秒一格的音量（RMS），照這段旁白最大聲的那格正規化成 0–1、存兩位小數。
 * 先在 Node 算好放進分鏡表，播放器照時間取值，不在瀏覽器裡即時分析聲音，每一格畫面才只由時間決定。
 */
export function waveLevels(samples, rate, step) {
  const size = Math.max(1, Math.round(rate * step));
  const raw = [];
  for (let i = 0; i < samples.length; i += size) {
    let sum = 0;
    const end = Math.min(samples.length, i + size);
    for (let j = i; j < end; j++) sum += samples[j] * samples[j];
    raw.push(Math.sqrt(sum / (end - i)));
  }
  const top = Math.max(...raw, 1e-9);
  return raw.map((v) => Math.round((v / top) * 100) / 100);
}

/** 要合成哪些旁白：同一段字只合成一次（rows 是用到它的幾幕），已經有音檔的標成 cached。 */
export function narrationJobs(board, dir, voice) {
  const jobs = new Map();
  (board.scenes || []).forEach((s, row) => {
    if (!String(s.shot || "").startsWith("slide-") || !s.narration) return;
    const key = cacheKey(voice, s.narration);
    if (jobs.has(key)) { jobs.get(key).rows.push(row); return; }
    const file = path.join(dir, "narration", key + ".wav");
    jobs.set(key, { rows: [row], text: s.narration, key, file, cached: existsSync(file) });
  });
  return [...jobs.values()];
}

/** --dry-run 的說明：給 Claude 轉述、問使用者要不要合成。 */
export function dryRunReport(jobs, voice) {
  const todo = jobs.filter((j) => !j.cached);
  const head = `語音：Gemini（${voice.model}，聲音 ${voice.voice}）`;
  if (!todo.length) return `${head}\n${jobs.length} 段旁白都已經合成過，不用再付費。`;
  const e = estimate(voice, todo.map((j) => j.text));
  const done = jobs.length - todo.length;
  return [
    head,
    `要合成 ${todo.length} 段${done ? `（另外 ${done} 段已經合成過）` : ""}：${e.chars} 個字，約 ${e.seconds} 秒的語音，預估${e.usd < 0.01 ? "不到 US$0.01" : ` US$${e.usd.toFixed(2)}`}（照 Gemini 的公開價格估，只當參考；費用由金鑰的帳號付）。`,
    "旁白的文字會送到 Google 的 Gemini API。用免費額度的金鑰時，送出的內容可能被用來改進 Google 的產品；念公司內部的內容要用有綁帳單的金鑰。",
  ].join("\n");
}
