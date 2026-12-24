// 口述簡報的保留原音：旁白直接用使用者的錄音，不合成。
// transcribe.mjs --keep-voice 把錄音切成一句一句、編號，存成 <out>/recording.json；分鏡表寫 "tts": "recording"，每一頁用 clips 寫要用哪幾句；
// narrate.mjs 照編號從錄音剪出每一頁的音檔。之後的字幕、聲波、算圖跟合成的旁白走同一條路。
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

/** 分鏡表最上層的 tts 寫這個就是保留原音（不是合成的供應商，所以不在 tts.mjs 的 PROVIDERS）。 */
export const ORIGINAL = "recording";
export const isOriginal = (board) => board?.tts === ORIGINAL;

const FRAME = 0.01; // 量音量時一格幾秒
const PUNCT_GAP = 0.12; // 有標點的地方，停頓至少這麼長才下刀（聲母前的閉氣約 0.05–0.08 秒，不能切）
const PLAIN_GAP = 0.35; // 沒有標點的地方，要停這麼久才算換一句
const EDGE = 0.2; // 每句前後多留幾秒原本的環境聲，字尾才不會被切掉
const KEEP_GAP = 0.8; // 相連的兩句中間停頓不超過這麼久就照原樣留著，更久的縮短成前後的 EDGE
const MIN_PAUSE = 0.25; // 不相連的兩句接在一起時，中間至少停這麼久
const FADE = 0.01; // 每段開頭結尾淡入淡出幾秒，接點才沒有爆音
const PUNCT = /^[，。、！？；：,!?;:]+$/u;
const r3 = (x) => Math.round(x * 1000) / 1000;

/** 每一格的音量，與「安靜」的門檻：照這段錄音自己的底噪與說話音量算，有冷氣聲的錄音才找得到停頓。 */
function loudness(samples, rate) {
  const size = Math.round(rate * FRAME);
  const levels = new Float32Array(Math.ceil(samples.length / size));
  for (let f = 0; f < levels.length; f++) {
    const end = Math.min(samples.length, (f + 1) * size);
    let sum = 0;
    for (let i = f * size; i < end; i++) sum += samples[i] * samples[i];
    levels[f] = Math.sqrt(sum / (end - f * size));
  }
  const sorted = Float32Array.from(levels).sort();
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  const floor = pick(0.1), loud = pick(0.9);
  return { levels, quiet: Math.min(loud * 0.3, Math.max(floor * 2, loud * 0.08)), loud };
}

/** from～to 秒之間最長的一段安靜，[開始, 結束] 秒；沒有時回傳 null。 */
function longestQuiet({ levels, quiet }, from, to) {
  let best = null;
  const last = Math.min(levels.length, Math.round(to / FRAME));
  for (let f = Math.max(0, Math.round(from / FRAME)); f < last; f++) {
    if (levels[f] > quiet) continue;
    let g = f;
    while (g < last && levels[g] <= quiet) g++;
    if (!best || g - f > best[1] - best[0]) best = [f, g];
    f = g;
  }
  return best && [best[0] * FRAME, best[1] * FRAME];
}

/**
 * 認出來的字（tokens：[{ text, at }]，at 是在錄音裡的第幾秒，含標點）切成一句一句。
 * 只在真的有停頓的地方切：有標點時停 PUNCT_GAP 秒以上，沒標點時停 PLAIN_GAP 秒以上。標點後面沒停就連著，硬切會切到字。
 * 回傳 [{ n, at, end, text }]：n 從 1 開始，at、end 是有聲音的起訖（剪的時候前後再多留一點，見 rangesOf）。
 */
export function splitClips(tokens, samples, rate) {
  const words = []; // 標點併進前一個字，記下有標點
  for (const t of tokens) {
    if (!t.text.trim()) continue;
    if (!PUNCT.test(t.text.trim())) words.push({ text: t.text, at: t.at, punct: false });
    else if (words.length) Object.assign(words.at(-1), { text: words.at(-1).text + t.text, punct: true });
  }
  if (!words.length) return [];
  const loud = loudness(samples, rate);
  const total = samples.length / rate;
  const clips = [];
  let open = { at: Math.max(0, words[0].at - 0.03), text: "" };
  words.forEach((w, i) => {
    open.text += w.text;
    const next = words[i + 1];
    // SenseVoice 的時間比開口早約 0.07 秒，往後多看一點
    const gap = longestQuiet(loud, w.at + 0.04, next ? next.at + 0.12 : total);
    if (!next) clips.push({ ...open, end: gap && gap[1] - gap[0] >= PUNCT_GAP ? gap[0] : total });
    else if (gap && gap[1] - gap[0] >= (w.punct ? PUNCT_GAP : PLAIN_GAP)) {
      clips.push({ ...open, end: gap[0] });
      open = { at: gap[1], text: "" };
    }
  });
  return clips.map((c, i) => ({ n: i + 1, at: r3(c.at), end: r3(c.end), text: c.text.trim() }));
}

/** 整段錄音共用一個音量倍數（每頁各自調會忽大忽小）：說話的部分拉到固定音量，最大聲的地方不破音，最多放大 8 倍。 */
export function gainFor(samples, rate) {
  const { levels, quiet } = loudness(samples, rate);
  let sum = 0, n = 0, peak = 0;
  for (const v of levels) if (v > quiet) { sum += v * v; n++; }
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  if (!n || !peak) return 1;
  return r3(Math.min(0.1 / Math.sqrt(sum / n), 0.95 / peak, 8));
}

/** recording.json 的內容；id 是錄音與切法的指紋，任何一個變了，剪好的音檔都要重剪。 */
export function recordingData({ file, audio, seconds, gain, clips }) {
  const id = createHash("sha256").update(JSON.stringify([audio, gain, clips.map((c) => [c.at, c.end])])).digest("hex").slice(0, 16);
  return { id, file, audio, seconds: r3(seconds), gain, clips };
}

/** 讀分鏡表旁邊的 recording.json；還沒切過時 problem 說要先跑什麼。 */
export async function loadRecording(dir) {
  const file = path.join(dir, "recording.json");
  if (!existsSync(file)) return { problem: '分鏡表寫了 "tts": "recording"（保留原音），但旁邊沒有 recording.json：先跑 transcribe.mjs --keep-voice 把錄音切成一句一句' };
  return { recording: JSON.parse(await readFile(file, "utf8")) };
}

/** 給 cacheKey 用的「聲音」：voice 放錄音的指紋，換錄音、重切後舊的音檔不會被拿來用。 */
export const originalVoice = (recording) => ({ provider: ORIGINAL, model: "original", voice: recording.id, style: "" });

/** 這一頁的 clips 寫錯時要說的話；沒錯回傳 null。 */
export function clipsProblem(clips, recording) {
  if (!Array.isArray(clips) || !clips.length) return "少了 clips（這一頁用錄音的哪幾句，例如 [1, 2, 4]，編號看 transcript.md）";
  const bad = clips.filter((n) => !recording.clips.some((c) => c.n === n));
  if (bad.length) return `clips 的 ${bad.join("、")} 不在錄音裡（編號是 1–${recording.clips.length}，看 transcript.md）`;
  return new Set(clips).size < clips.length ? "clips 有重複的編號，同一句會播兩次" : null;
}

/**
 * 這幾句要從錄音剪哪幾段（[{ from, to, pause }]，秒；pause 是這一段前面要補多少靜音）。
 * 編號相連、中間停得不久的兩句連著剪，不留接點；其他的前後各留一點原本的環境聲，但不會剪到隔壁那一句。
 */
export function rangesOf(clips, recording) {
  const all = recording.clips;
  const out = [];
  let prev = null;
  for (const n of clips) {
    const i = all.findIndex((c) => c.n === n), c = all[i];
    const before = Math.min(EDGE, (c.at - (all[i - 1]?.end ?? 0)) / 2);
    const after = Math.min(EDGE, ((all[i + 1]?.at ?? recording.seconds) - c.end) / 2);
    if (prev && prev.i === i - 1 && c.at - all[prev.i].end <= KEEP_GAP) out.at(-1).to = c.end + after;
    else out.push({ from: c.at - before, to: c.end + after, pause: prev ? Math.max(0, MIN_PAUSE - prev.after - before) : 0 });
    prev = { i, after };
  }
  return out.map((r) => ({ from: r3(Math.max(0, r.from)), to: r3(r.to), pause: r3(r.pause) }));
}

/** 剪出來多長（秒）：還沒剪之前就能算，縮圖與檢查用。 */
export const secondsOf = (ranges) => r3(ranges.reduce((n, r) => n + r.pause + r.to - r.from, 0));

/** 剪好的各段（parts，跟 ranges 一一對應）接成一頁：調音量、每段前後淡入淡出、補停頓。 */
export function joinParts(parts, ranges, rate, gain) {
  const pauses = ranges.map((r) => Math.round(r.pause * rate));
  const out = new Float32Array(parts.reduce((n, p, k) => n + p.length + pauses[k], 0));
  const fade = Math.round(FADE * rate);
  let at = 0;
  parts.forEach((p, k) => {
    at += pauses[k];
    for (let i = 0; i < p.length; i++) out[at + i] = p[i] * gain * Math.min(1, (i + 1) / fade, (p.length - i) / fade);
    at += p.length;
  });
  return out;
}
