// 口述簡報的時間：一頁的長度跟著旁白走；條列與字幕什麼時候出現，照念到那個字的時間。
// 裝了逐字時間（word-timing/）時每個字照語音轉文字認出來的時間；沒裝或對不上時照字數比例估：
// 逐句合成的供應商（本機、Azure）有每句的起訖，先照句界；整段合成的（Gemini、Fish Audio）沒有句界，整頁照字數比例。
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { SHOTS, timelineNode, parseProgress } from "./shots.mjs";
import { PROVIDERS, cacheKey, defaultProvider, estimate, readWav, resolveVoice } from "./tts.mjs";
import { CHARS_PER_SECOND, SKIP, norm } from "./said.mjs";
import { charTimes, compareSaid } from "./word-timing/align.mjs";
import { ORIGINAL, clipsProblem, isOriginal, loadRecording, originalVoice, rangesOf, secondsOf } from "./original-voice.mjs";

/** 旁白前後的留白（秒）：前面讓標題先進場，後面讓最後一句念完停一下再換頁。 */
export const PAD = { before: 0.4, after: 0.8 };

const units = (text) => [...text].filter((c) => !SKIP.test(c)).length;
/**
 * 念這段字大約花多少「拍」：中文一字一拍，英文一個詞照母音組數算（Dashboard 2、Stripe 2），不照字母算。
 * 照字母算時英文多的句子，後面的字幕、條列會晚將近 1 秒（2026-12-01 用 Gemini 實測）。
 */
export const spoken = (text) => {
  const words = text.match(/[A-Za-z]+/g) || [];
  const syllables = words.reduce((n, w) => n + Math.max(1, (w.match(/[aeiouy]+/gi) || []).length), 0);
  return syllables + units(text.replace(/[A-Za-z]+/g, ""));
};
const r3 = (x) => Math.round(x * 1000) / 1000;
const MAX_SUB = 22; // 一段字幕最多幾個字，超過就在逗號切開

/**
 * 一段旁白照句號、問號、驚嘆號、分號切成句子（英文的句點不切，小數點才不會被切開）；接起來就是原文。
 * 字幕與逐句合成都照這個切，句界才對得上。沒有字的片段（「……」、空白）併進前一句。
 * 本機語音的引擎（local-tts/engine.mjs）只會在這裡切出的一句之內，再照英文句點切開。
 */
export function sentencesOf(text) {
  const out = [];
  for (const piece of text.match(/[^。！？；!?;]+[。！？；!?;]*/g) || []) {
    if (out.length && units(piece) === 0) out[out.length - 1] += piece;
    else out.push(piece);
  }
  return out;
}

/** from、to 是念到這裡的拍數（spoken），跟念的時間成比例；start、end 是第幾個字（norm 之後）；sentence 是第幾句（sentencesOf）。 */
export function splitSubs(text) {
  const pieces = [];
  sentencesOf(text).forEach((sentence, k) => {
    if (units(sentence) <= MAX_SUB) { pieces.push([sentence, k]); return; }
    let buf = "";
    for (const part of sentence.match(/[^，、：,:]+[，、：,:]*/g)) {
      if (buf && units(buf + part) > MAX_SUB) { pieces.push([buf, k]); buf = ""; }
      buf += part;
    }
    if (buf) pieces.push([buf, k]);
  });
  let at = 0;
  let chars = 0;
  return pieces.map(([p, k]) => [p.trim(), k]).filter(([p]) => p).map(([p, sentence]) => {
    const from = at;
    const start = chars;
    at += spoken(p);
    chars += norm(p).length; // 跟 clockOf 的 said（norm）同一種算法，位置才對得上
    return { text: p, from, to: at, start, end: chars, sentence };
  });
}

const DIGIT = /\d/;
/** 在 said 的 after 之後找 n；n 頭尾是數字時，前後不能緊接著數字（找「8」不會對到「18」「2028」）。 */
function indexOfWord(said, n, after) {
  for (let i = said.indexOf(n, after); i >= 0; i = said.indexOf(n, i + 1)) {
    const head = DIGIT.test(n[0]) && DIGIT.test(said[i - 1] ?? "");
    const tail = DIGIT.test(n.at(-1)) && DIGIT.test(said[i + n.length] ?? "");
    if (!head && !tail) return i;
  }
  return -1;
}

/** 要找的字在旁白裡的位置（字數）；整句找不到就用前 4 個字找，再找不到回傳 null。 */
function locate(said, item, after) {
  const needle = norm(item);
  for (const n of [needle, needle.slice(0, 4)]) {
    if (n.length < 1) continue;
    const i = indexOfWord(said, n, after);
    if (i >= 0) return i;
  }
  return null;
}

/**
 * 念到旁白第 i 個字（norm 之後）是音檔的第幾秒。words 是語音轉文字認出來的字與時間（word-timing/，裝了才有）：
 * 對得上旁白時每個字照它。沒有時看 sentences（每句在音檔裡的起訖，逐句合成時才有）：
 * 有的話先找出在哪一句，再照那一句的字數比例；沒有或句數對不上時，整頁照字數比例。
 */
function clockOf(narration, audioSeconds, sentences, words) {
  const said = norm(narration);
  const times = words && charTimes(narration, words);
  if (times && times.length === said.length) {
    // 逐字時間：每個字照認出來的時間；一段字幕念到下一段開頭為止，最後一段到最後一句念完（沒有句界時到音檔結尾）
    const last = Array.isArray(sentences) && sentences.length ? sentences.at(-1).end : audioSeconds;
    const ends = sentences?.map((s) => s.end);
    return {
      char: (i) => times[Math.min(i, times.length - 1)],
      sub: (s) => {
        const at = times[s.start] ?? 0;
        let end = s.end < times.length ? times[s.end] : last;
        // 句子之間有停頓：字幕在那一句念完就收，不等到下一句開口
        const done = ends?.[s.sentence];
        if (done != null && done > at && done < end) end = done;
        return [at, end];
      },
    };
  }
  const total = Math.max(1, spoken(said));
  const parts = sentencesOf(narration);
  if (!Array.isArray(sentences) || sentences.length !== parts.length) {
    return { char: (i) => (audioSeconds * spoken(said.slice(0, i))) / total, sub: (s) => [(audioSeconds * s.from) / total, (audioSeconds * s.to) / total] };
  }
  let start = 0;
  let beat = 0;
  const table = parts.map((text, k) => {
    const row = { said: norm(text), start, beat, beats: Math.max(1, spoken(text)), ...sentences[k] };
    start += row.said.length;
    beat += spoken(text);
    return row;
  });
  const within = (row, part) => row.at + (row.end - row.at) * part;
  return {
    char: (i) => {
      const row = table.findLast((r) => r.start <= i) ?? table[0];
      return within(row, spoken(row.said.slice(0, i - row.start)) / Math.max(1, spoken(row.said)));
    },
    sub: (s) => {
      const row = table[s.sentence];
      return [within(row, (s.from - row.beat) / row.beats), within(row, (s.to - row.beat) / row.beats)];
    },
  };
}

/** audioSeconds 是旁白音檔的長度；sentences、words 見 clockOf。回傳的時間都是這一頁裡的秒數。 */
export function planSlide({ narration, items = [], audioSeconds, sentences, words }) {
  const said = norm(narration);
  const clock = clockOf(narration, audioSeconds, sentences, words);
  const timeOf = (offset) => PAD.before + clock.char(offset);

  // 找得到的照念到的位置；找不到的先留空，等一下平均插在前後兩項之間
  let after = 0;
  const found = items.map((item) => {
    const i = locate(said, item, after);
    if (i == null) return null;
    after = i + 1;
    return timeOf(i) - 0.15;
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

  const subs = splitSubs(narration).map((s) => {
    const [at, end] = clock.sub(s);
    return { at: r3(PAD.before + at), end: r3(PAD.before + end), text: s.text };
  });
  const missed = found.flatMap((t, i) => (t == null ? [i] : []));
  return { seconds: r3(PAD.before + audioSeconds + PAD.after), audioAt: PAD.before, itemsAt: ordered, subs, missed };
}

/** 旁白頁：SHOTS 裡標了 narrated 的鏡頭（口述簡報）。面板 hooks/register.tsx 另寫一份，panel-lists.test.mjs 對照 */
export const isSlide = (s) => Boolean(SHOTS[s.shot]?.narrated);

// slideCues 會寫進幕裡的時間欄位
const CUE_KEYS = ["itemsAt", "beforeAt", "valueAt"];

/**
 * 這一頁畫面上要等旁白念到才出現的東西：依序在旁白裡找 text，找到的時間存到 key。
 * key 是 itemsAt 時依序放進陣列（條列每一項、時間軸每個節點冒號前的日期），其他是一個時間（數字頁的 beforeAt、valueAt，進度環的 valueAt）。
 * 標題頁、引言頁、整頁簡報沒有。
 */
export function slideCues(s) {
  const list = (x) => (Array.isArray(x) ? x.map(String) : []);
  const one = (key, text) => (text == null || text === "" ? [] : [{ key, text: String(text) }]);
  if (s.shot === "slide-points") return list(s.items).map((text) => ({ key: "itemsAt", text }));
  // 沒寫日期的節點拿整項去找，找不到也不提醒（跟條列頁一樣）
  if (s.shot === "slide-timeline") return list(s.items).map((item) => {
    const { date } = timelineNode(item);
    return date ? { key: "itemsAt", text: date } : { key: "itemsAt", text: item, optional: true };
  });
  if (s.shot === "slide-number") return [...one("beforeAt", s.before), ...one("valueAt", s.value)];
  if (s.shot === "slide-progress") return one("valueAt", parseProgress(s.value)?.said);
  return [];
}

// 只有空白的旁白當成沒寫：送給 Gemini 會失敗，權重 0 也切不出頁
const hasNarration = (s) => String(s.narration ?? "").trim() !== "";
const isDict = (x) => x != null && typeof x === "object" && !Array.isArray(x);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 破音字詞典（分鏡表最上層的 pronounce：{ 原文: 念法 }）：送去合成前把原文改寫成念法。
 * Gemini 不支援 SSML 的發音標記，只能改寫成同音字或拼法。長的詞先比對，換過的字不會再被換一次。
 */
export function applyPronounce(text, dict) {
  const keys = Object.keys(isDict(dict) ? dict : {}).filter((k) => k.trim()).sort((a, b) => b.length - a.length);
  if (!keys.length) return text;
  return text.replace(new RegExp(keys.map(escapeRe).join("|"), "g"), (m) => dict[m]);
}

// 送去合成的文字；畫面、字幕、條列定位都照原文
const toSay = (board, text) => applyPronounce(text, board.pronounce);

/** 詞典格式錯誤擋下算圖；沒出現在任何旁白的詞只提醒（可能是錯字）。 */
export function pronounceProblems(board) {
  const out = { problems: [], warnings: [] };
  if (board.pronounce === undefined) return out;
  if (!isDict(board.pronounce)) {
    out.problems.push('pronounce 要寫成 { "原文": "念法" }，例如 { "重新": "蟲新" }');
    return out;
  }
  const said = (board.scenes || []).map((s) => s.narration || "").join("\n");
  for (const [word, say] of Object.entries(board.pronounce)) {
    if (!word.trim()) out.problems.push(`pronounce 裡有一個原文是空的（念法「${say}」），刪掉或補上原文`);
    else if (typeof say !== "string" || !say.trim()) out.problems.push(`pronounce 裡「${word}」的念法是空的`);
    else if (!said.includes(word)) out.warnings.push({ row: null, message: `破音字詞典的「${word}」沒有出現在任何一頁的旁白，用不到；檢查是不是打錯字` });
  }
  return out;
}

const isTerms = (x) => Array.isArray(x) && x.every((t) => typeof t === "string" && t.trim());

/** 分鏡表最上層的 glossary（專有名詞，錄音轉文字時提示 Gemini）格式不對時說哪裡錯；不擋算圖，只提醒。 */
export function glossaryProblems(board) {
  if (board.glossary === undefined || isTerms(board.glossary)) return [];
  return ['glossary 要寫成字串陣列，例如 ["Stripe", "LINE Pay", "王小明"]'];
}

/**
 * 旁白頁的 seconds、itemsAt、subs 照音檔算；音檔用 narration/index.json 記的聲音找。
 * 對不到音檔的頁照字數估長度、列在 missing：縮圖與檢查照樣能跑，只有算圖擋下。
 */
export async function attachNarration(board, dir) {
  const slides = (board.scenes || []).map((s, row) => ({ s, row })).filter(({ s }) => isSlide(s));
  const out = { problems: [], warnings: [], missing: [], clips: [] };
  if (!slides.length) return out;
  const dict = pronounceProblems(board);
  const index = path.join(dir, "narration", "index.json");
  const saved = existsSync(index) ? JSON.parse(await readFile(index, "utf8")).voice : null;
  // 從保留原音改回合成時，上次的「聲音」是錄音，當成還沒合成過
  const last = saved?.provider === ORIGINAL ? null : saved;
  const { recording, problem } = isOriginal(board) ? await loadRecording(dir) : {};
  if (problem) { out.problems.push(problem); return out; }
  // 沒寫 tts 時照上次合成的那一家檢查聲音名字，還沒合成過才看金鑰
  out.problems.push(...dict.problems, ...voiceProblems(board, last?.provider ?? defaultProvider(process.env)));
  out.warnings.push(...dict.warnings, ...glossaryProblems(board).map((message) => ({ row: null, message })));
  // 分鏡表寫了 tts、voice 而且跟上次合成的不同才照新的找音檔；沒寫 tts 時照上次那一家（預設看有沒有金鑰，算圖時的環境不一定跟合成時一樣）。不看環境變數：FISH_VOICE 這類變數常只帶在 narrate.mjs 的指令前面，算圖時沒有
  const changed = last && ((board.tts && board.tts !== last.provider) || (board.voice && board.voice !== last.voice));
  const voice = recording ? originalVoice(recording) : changed ? resolveVoice(process.env, board) : last;
  for (const { s, row } of slides) {
    const where = `第 ${row + 1} 幕（${s.shot}）`;
    if (!hasNarration(s)) { out.problems.push(`${where}：少了 narration（這一頁要念的話）`); continue; }
    const wrong = recording && clipsProblem(s.clips, recording);
    if (wrong) { out.problems.push(`${where}：${wrong}`); continue; }
    const file = voice && path.join(dir, "narration", cacheKey(voice, recording ? clipsKey(s.clips) : toSay(board, s.narration)) + ".wav");
    const ready = file && pageReady(voice, file);
    if (!ready) out.missing.push({ row, message: recording ? `${where}：還沒從錄音剪好；算圖前要跑 narrate.mjs（不用錢）` : `${where}：旁白還沒合成或改過字，長度先照字數估；算圖前要跑 narrate.mjs（費用照 --dry-run 估的問過使用者再跑）` });
    const wavBuffer = ready ? await readFile(file) : null;
    const audio = wavBuffer ? readWav(wavBuffer) : null;
    const audioSeconds = audio ? audio.seconds : recording ? secondsOf(rangesOf(s.clips, recording)) : Math.max(1, spoken(s.narration) / CHARS_PER_SECOND);
    const timing = ready && existsSync(timingFile(file)) ? JSON.parse(await readFile(timingFile(file), "utf8")) : null;
    if (ready && !timing?.sentences && !timing?.words && PROVIDERS[voice.provider]?.bySentence) {
      out.warnings.push({ row, message: `${where}：這一頁的旁白是逐句合成之前合成的，沒有句界，字幕照字數估；想照每句的時間排，刪掉 narration/${path.basename(file)} 重新合成（還沒合成過的句子要再付費，narrate.mjs --dry-run 會先估）` });
    }
    const words = wordsFor(timing, wavBuffer);
    if (recording && words) {
      const { extra, missing } = compareSaid(s.narration, words);
      for (const t of extra) out.warnings.push({ row, message: `${where}：字幕有「${t}」，錄音裡聽不到；保留原音只能刪句子、改認錯的字，不能加話` });
      for (const t of missing) out.warnings.push({ row, message: `${where}：錄音講了「${t}」（本機認出來的字），字幕沒寫；補上字幕，或從 clips 拿掉那一句` });
    }
    const cues = slideCues(s);
    const plan = planSlide({ narration: s.narration, items: cues.map((c) => c.text), audioSeconds, sentences: timing?.sentences, words });
    Object.assign(s, { seconds: plan.seconds, subs: plan.subs });
    for (const c of CUE_KEYS) delete s[c]; // 上一次算的時間不留
    cues.forEach((c, i) => {
      if (c.key === "itemsAt") (s.itemsAt ??= []).push(plan.itemsAt[i]);
      else s[c.key] = plan.itemsAt[i];
    });
    // 數字頁、進度環、時間軸的字一定要在旁白裡找得到，找不到時畫面會排在頁面中間、跟念的對不上
    const what = SHOTS[s.shot]?.mustFind;
    if (what) {
      for (const i of plan.missed) {
        if (cues[i].optional) continue;
        out.warnings.push({ row, message: `${where}：旁白裡找不到「${cues[i].text}」，這個${what}會排在這一頁的中間，跟念的對不上；旁白和畫面要寫一樣的${what}${what === "數字" ? "（寫阿拉伯數字）" : ""}` });
      }
    }
    if (audio) s.wave = { at: plan.audioAt, step: WAVE_STEP, levels: waveLevels(audio.samples, audio.rate, WAVE_STEP) };
    if (ready) out.clips.push({ row, at: plan.audioAt, file });
  }
  return out;
}

const WAVE_STEP = 0.05; // 聲波每格幾秒

/**
 * 音檔的指紋：逐字時間記下它是哪一個音檔做的（words.audio）。Gemini、Fish 重新合成時同一頁的檔名不變、.json 也不會重寫，
 * 照指紋才知道逐字時間是舊音檔的。
 */
export const audioId = (wavBuffer) => createHash("sha256").update(wavBuffer).digest("hex").slice(0, 16);
/** 逐字時間是這個音檔做的才用；音檔換過（指紋不同）就當成沒有，照句界、字數估，等 narrate.mjs 重做。 */
const wordsFor = (timing, wavBuffer) => (timing?.words && wavBuffer && timing.words.audio === audioId(wavBuffer) ? timing.words : undefined);

/**
 * 音檔旁邊同名的 .json：sentences 是逐句合成時每句的起訖（[{ at, end }]，秒）；
 * words 是逐字時間（{ model, audio, tokens, timestamps, variants }：哪個模型、哪個音檔（audioId）做的，認出來的字與開頭的秒數，簡繁對照；narrate.mjs 寫的）。
 */
export const timingFile = (wavFile) => wavFile.replace(/\.wav$/, ".json");

/**
 * 這一頁的旁白合成好了沒。本機語音逐句合成之前合成的頁沒有句界：本機不用錢，當成還沒合成，讓 narrate.mjs 逐句重做；
 * 其他供應商（Azure）的舊頁照舊能用，不讓使用者突然重付（attachNarration 會提醒字幕照字數估）。
 */
function pageReady(voice, file) {
  return existsSync(file) && (voice.provider !== "local" || existsSync(timingFile(file)));
}

const SENTENCE_PAUSE = 0.25; // 逐句合成時句子之間停幾秒

/**
 * 逐句合成的各句（readWav 的結果）接成一頁：先修掉每句前後的靜音（Azure 每句後面約帶 0.85 秒），句間停 SENTENCE_PAUSE 秒，
 * 記下每句從第幾秒到第幾秒。
 */
export function joinSentences(clips) {
  const rate = clips[0].rate;
  if (clips.some((a) => a.rate !== rate)) throw new Error("各句的取樣率不一樣，接不起來；刪掉 narration/ 重新合成");
  const audios = clips.map((a) => {
    const v = voicedFrames(a.samples, rate);
    if (!v) return a;
    const pad = Math.round(0.05 * rate);
    return { samples: a.samples.subarray(Math.max(0, v.first * v.step - pad), Math.min(a.samples.length, (v.last + 1) * v.step + pad)) };
  });
  const pause = Math.round(SENTENCE_PAUSE * rate);
  const samples = new Float32Array(audios.reduce((n, a) => n + a.samples.length, 0) + pause * (audios.length - 1));
  const sentences = [];
  let at = 0;
  audios.forEach((a, i) => {
    if (i) at += pause;
    samples.set(a.samples, at);
    sentences.push({ at: r3(at / rate), end: r3((at + a.samples.length) / rate) });
    at += a.samples.length;
  });
  return { samples, rate, sentences };
}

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

/**
 * 每 20 毫秒一格，音量（RMS）超過最大聲那格的 8% 算有聲音；first、last 是第一格與最後一格有聲音的格子。整段都沒聲音時回傳 null。
 */
function voicedFrames(samples, rate) {
  const step = Math.max(1, Math.round(rate * 0.02));
  const levels = [];
  for (let i = 0; i < samples.length; i += step) {
    let sum = 0;
    const end = Math.min(samples.length, i + step);
    for (let j = i; j < end; j++) sum += samples[j] * samples[j];
    levels.push(Math.sqrt(sum / (end - i)));
  }
  let loud = 0;
  for (const v of levels) loud = Math.max(loud, v);
  if (!loud) return null;
  const voiced = levels.map((v) => v > loud * 0.08);
  return { step, voiced, first: voiced.indexOf(true), last: voiced.lastIndexOf(true) };
}

/**
 * 整份旁白一次合成（聲音才一致）後切回每一頁：weights 是每頁念的拍數（spoken）。
 * 照拍數比例估每個換頁點落在第幾秒，在它附近（slack 內）最長、長於 0.35 秒的停頓下刀；頁內的短停頓與離得太遠的停頓不切。
 * 切不出來回傳 null，由呼叫的人停下來交給使用者決定（synthesizePages）。回傳每頁的取樣範圍 [開始, 結束)，前後各留 0.1 秒靜音。
 */
export function splitDeck(samples, rate, weights) {
  const frames = voicedFrames(samples, rate);
  if (!frames) return null;
  const { step, voiced, first, last } = frames;
  const pad = Math.round(0.1 * rate);
  const at = (frame) => Math.min(samples.length, frame * step);
  const range = (a, b) => [Math.max(0, a - pad), Math.min(samples.length, b + pad)];
  if (weights.length === 1) return [range(at(first), at(last + 1))];

  // 頁與頁之間的停頓候選（只看第一聲到最後一聲之間）
  const gaps = [];
  for (let f = first; f <= last; ) {
    if (voiced[f]) { f++; continue; }
    let g = f;
    while (g <= last && !voiced[g]) g++;
    if ((g - f) * step >= 0.35 * rate) gaps.push({ from: f, to: g, mid: (f + g) / 2 });
    f = g;
  }
  const total = weights.reduce((s, w) => s + w, 0);
  const span = last + 1 - first;
  const slack = (0.25 * span) / weights.length;
  const cuts = [];
  let used = 0;
  let prev = -1;
  for (let k = 1; k < weights.length; k++) {
    used += weights[k - 1];
    const expect = first + (span * used) / total;
    // 換頁的空行比句間停頓長：範圍內挑最長的，一樣長才看誰近
    const near = (g) => Math.abs(g.mid - expect);
    const pick = gaps
      .filter((g) => g.mid > prev && near(g) <= slack)
      .sort((a, b) => b.to - b.from - (a.to - a.from) || near(a) - near(b))[0];
    if (!pick) return null;
    cuts.push(pick);
    prev = pick.mid;
  }
  const pages = [];
  let start = first;
  for (const c of cuts) {
    pages.push(range(at(start), at(c.from)));
    start = c.to;
  }
  pages.push(range(at(start), at(last + 1)));
  return pages;
}

const clipsKey = (clips) => JSON.stringify(clips);

/** 保留原音：每一頁要從錄音剪哪幾段；同樣的 clips 剪過就標成 cached（只改字幕不用重剪）。clips 寫錯時丟錯。 */
export function originalJobs(board, dir, recording) {
  const voice = originalVoice(recording);
  const jobs = new Map();
  const problems = [];
  (board.scenes || []).forEach((s, row) => {
    if (!isSlide(s)) return;
    const wrong = clipsProblem(s.clips, recording);
    if (wrong) { problems.push(`第 ${row + 1} 幕（${s.shot}）：${wrong}`); return; }
    const key = cacheKey(voice, clipsKey(s.clips));
    if (jobs.has(key)) { jobs.get(key).rows.push(row); return; }
    const file = path.join(dir, "narration", key + ".wav");
    jobs.set(key, { rows: [row], key, file, cached: existsSync(file), ranges: rangesOf(s.clips, recording) });
  });
  if (problems.length) throw new Error(problems.join("\n"));
  return [...jobs.values()];
}

/** 要合成哪些旁白：同一段字只合成一次（rows 是用到它的幾幕），已經有音檔的標成 cached。 */
export function narrationJobs(board, dir, voice) {
  const jobs = new Map();
  (board.scenes || []).forEach((s, row) => {
    if (!isSlide(s) || !hasNarration(s)) return;
    const text = toSay(board, s.narration);
    const key = cacheKey(voice, text);
    if (jobs.has(key)) { jobs.get(key).rows.push(row); return; }
    const file = path.join(dir, "narration", key + ".wav");
    jobs.set(key, { rows: [row], text, key, file, cached: pageReady(voice, file), sentences: PROVIDERS[voice.provider]?.bySentence ? sentenceJobs(text, dir, voice) : undefined });
  });
  return [...jobs.values()];
}

/**
 * 逐句合成：這一頁的每一句各自一個音檔（同樣的字、同樣的聲音只合成一次），放在 narration/sentences/。
 * 只有一句的頁，頁和句子的快取鍵一樣；放在不同資料夾，接頁時才不會覆寫句子的音檔。
 */
function sentenceJobs(text, dir, voice) {
  return sentencesOf(text).map((sentence) => {
    const said = sentence.trim();
    const key = cacheKey(voice, said);
    const file = path.join(dir, "narration", "sentences", key + ".wav");
    return { text: said, key, file, cached: existsSync(file) };
  });
}

/** 逐句合成這次要合成的句子：要更新的頁裡還沒有音檔的句子，同一句只算一次。 */
export function sentenceTodo(pages) {
  const todo = new Map();
  for (const page of pages) for (const s of page.sentences) if (!s.cached) todo.set(s.key, s);
  return [...todo.values()];
}

/**
 * 這次要合成哪幾段：只要有一段改過或還沒合成，就整份重新合成。
 * 每頁各自合成時語速、音高會不一樣（實測數字在 docs/architecture.md），整份一次合成才像同一個人講完。
 */
export function deckTodo(jobs, { perPage = false } = {}) {
  if (perPage) return jobs.filter((j) => !j.cached);
  return jobs.some((j) => !j.cached) ? jobs : [];
}

/**
 * 怎麼合成：sentence 一句一句（本機、Azure：聲音每次都一樣）；page 每頁各自（使用者加了 --per-page）；deck 整份一次再切頁。
 */
export function modeFor(voice, perPage = false) {
  if (PROVIDERS[voice.provider]?.bySentence) return "sentence";
  return perPage ? "page" : "deck";
}

/** 這種合成方式這次要處理哪幾頁：deck 有一頁要合成就整份，其他只處理還沒合成的頁。報價、面板的 pending 與 narrate.mjs 都照這個。 */
export const todoFor = (jobs, mode) => deckTodo(jobs, { perPage: mode !== "deck" });

/** --dry-run --json（面板讀的）：pending 是要合成幾段，0 就是都合成好了；report 照原樣顯示；voice 是這次用的聲音。 */
export function dryRunSummary(jobs, voice, opts = {}) {
  return { pending: todoFor(jobs, modeFor(voice, opts.perPage)).length, report: dryRunReport(jobs, voice, opts), provider: voice.provider, voice: voice.voice };
}

// 聲音名字的格式：Gemini 是一個英文字（Kore、Puck），Azure 是語系開頭（zh-TW-YunJheNeural）。
// 寫成別家的聲音時那一家會回 HTTP 400，要在報價前擋下，不要等使用者同意合成才失敗。
const VOICE_FORMAT = {
  gemini: /^[A-Z][a-z]+$/,
  azure: /^[a-z]{2,3}-[A-Za-z]{2,4}-\S+$/,
  local: new RegExp(`^(?:${PROVIDERS.local.voices.map((v) => v.id).join("|")})$`),
};

/** 分鏡表最上層的 tts、voice 寫錯時要說的話；沒寫的欄位用預設，不算錯。fallback 是沒寫 tts 時實際用的那一家。 */
export function voiceProblems(board, fallback) {
  const out = [];
  if (isOriginal(board)) return out; // 保留原音不合成，voice 用不到
  if (board.tts !== undefined && !Object.hasOwn(PROVIDERS, board.tts)) {
    out.push("tts 要寫 gemini、azure、fish 或 local（旁白用哪一家合成，local 是在這台電腦上合成），保留原音寫 recording；不寫時有 GEMINI_API_KEY 用 gemini，沒有就用 local");
    return out;
  }
  if (board.voice === undefined) return out;
  if (!(typeof board.voice === "string" && board.voice.trim())) {
    out.push('voice 要寫聲音的名字，例如 "Kore"（女聲）或 "Achird"（男聲）；不寫就用 Kore');
    return out;
  }
  const tts = board.tts ?? fallback;
  const p = PROVIDERS[tts];
  const others = Object.entries(PROVIDERS).filter(([id]) => id !== tts).flatMap(([, q]) => q.voices.map((v) => v.id));
  const fits = VOICE_FORMAT[tts] ? VOICE_FORMAT[tts].test(board.voice) : !others.includes(board.voice);
  if (!fits) {
    const examples = p.voices.length ? `，例如 ${p.voices.map((v) => `"${v.id}"（${v.label}）`).join("、")}；不寫就用 ${p.voices[0].id}` : "（聲音模型 id）；不寫就用環境變數 FISH_VOICE";
    out.push(`voice "${board.voice}" 不是 ${p.label} 的聲音（tts 是 ${tts}）：要寫 ${p.label} 的聲音${examples}`);
  }
  return out;
}

/** 報價的字數、秒數與費用（雲端）。 */
const cost = (e, p) =>
  `${e.chars} 個字，約 ${e.seconds} 秒的語音，預估${e.usd < 0.01 ? "不到 US$0.01" : ` US$${e.usd.toFixed(2)}`}（照 ${p.label} 的公開價格估，只當參考；費用由金鑰的帳號付）。`;

/** 旁白的文字送到哪一家；Gemini 的免費額度另外提醒。 */
const sendLine = (voice, p) =>
  voice.provider === "gemini"
    ? "旁白的文字會送到 Google 的 Gemini API。用免費額度的金鑰時，送出的內容可能被用來改進 Google 的產品；念公司內部的內容要用有綁帳單的金鑰。"
    : `旁白的文字會送到 ${p.sendTo}。念公司內部的內容前，先確認那個帳號的資料使用條款。`;

/** --dry-run 的說明：給 Claude 轉述、問使用者要不要合成。 */
export function dryRunReport(jobs, voice, { perPage: asked = false } = {}) {
  const mode = modeFor(voice, asked);
  const todo = todoFor(jobs, mode);
  const p = PROVIDERS[voice.provider];
  // Azure 的聲音 id 很長（zh-TW-YunJheNeural）、本機的 id 是拼音，模型都只有一種：改寫面板上的名字
  const head =
    voice.provider === "azure" || voice.provider === "local"
      ? `語音：${p.label}（聲音 ${p.voices.find((v) => v.id === voice.voice)?.label ?? voice.voice}）`
      : `語音：${p.label}（${voice.model}，聲音 ${voice.voice}）`;
  if (!todo.length) return `${head}\n${jobs.length} 段旁白都已經合成過，不用再付費。`;
  if (mode === "sentence") {
    const said = sentenceTodo(todo);
    if (!said.length) return `${head}\n${todo.length} 頁要用已經合成過的句子重新接起來，不用再付費。`;
    const e = estimate(voice, said.map((s) => s.text));
    if (voice.provider === "local") return `${head}\n要合成 ${said.length} 句（${todo.length} 頁）：${e.chars} 個字，約 ${e.seconds} 秒的語音。在這台電腦上合成，不用錢，文字不會送出去。`;
    return [head, `要合成 ${said.length} 句（${todo.length} 頁要更新；一句一句合成，改一句只重新合成那一句）：${cost(e, p)}`, sendLine(voice, p)].join("\n");
  }
  const e = estimate(voice, todo.map((j) => j.text));
  const changed = jobs.filter((j) => !j.cached).length;
  const done = jobs.length - todo.length;
  const how = mode === "page"
    ? `（每頁各自合成，各頁的聲音可能不太一致${done ? `；另外 ${done} 段已經合成過` : ""}）`
    : todo.length > 1
      ? `（整份一次合成，聲音才會一致${changed < todo.length ? `；其中 ${changed} 段改過或還沒合成` : ""}）`
      : "";
  return [head, `要合成 ${todo.length} 段${how}：${cost(e, p)}`, sendLine(voice, p)].join("\n");
}
