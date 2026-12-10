// narration.mjs 的測試：旁白長度 → 頁長、條列與字幕的時間（照字數比例估）。
import { test } from "node:test";
import assert from "node:assert/strict";

import { PAD, planSlide, slideCues, splitSubs, spoken } from "./narration.mjs";

test("字幕：照句號切；太長的句子再照逗號切；位置用不含空白標點的字數算", () => {
  const subs = splitSubs("本週完成三件事：首頁改版上線、付款流程修正，還有 iOS 版的推播通知。下週開始串接 Stripe。");
  assert.deepEqual(subs.map((s) => s.text), ["本週完成三件事：首頁改版上線、付款流程修正，", "還有 iOS 版的推播通知。", "下週開始串接 Stripe。"]);
  assert.equal(subs[0].from, 0);
  assert.equal(subs.at(-1).to, subs.reduce((n, s) => n + (s.to - s.from), 0), "各段首尾相接");
  assert.deepEqual(splitSubs("短句。").map((s) => s.text), ["短句。"]);
  assert.deepEqual(splitSubs("沒有標點的一句話"), [{ text: "沒有標點的一句話", from: 0, to: 8 }]);
});

test("頁長＝前留白＋旁白＋後留白；字幕時間照字數比例落在旁白裡", () => {
  const plan = planSlide({ narration: "第一句話。第二句話。", audioSeconds: 4 });
  assert.equal(plan.audioAt, PAD.before);
  assert.equal(plan.seconds, PAD.before + 4 + PAD.after);
  assert.deepEqual(plan.subs, [
    { at: PAD.before, end: PAD.before + 2, text: "第一句話。" },
    { at: PAD.before + 2, end: PAD.before + 4, text: "第二句話。" },
  ]);
});

test("條列：在旁白裡找到那一項，就在念到它時出現（提早 0.15 秒）；找不到的平均插在前後兩項之間", () => {
  const narration = "本週完成三件事：首頁改版上線、付款流程修正，還有 iOS 版的推播通知。";
  const units = 28; // 中文一字一拍、英文照母音組數：7＋6＋6＋2＋1（iOS 的 iO 連在一起算一組）＋6
  const plan = planSlide({ narration, items: ["首頁改版上線", "付款流程修正", "iOS 推播通知"], audioSeconds: 8 });
  const at = (offset) => Math.round((PAD.before + (8 * offset) / units - 0.15) * 1000) / 1000;
  assert.equal(plan.itemsAt[0], at(7));
  assert.equal(plan.itemsAt[1], at(13));
  assert.ok(plan.itemsAt[2] > plan.itemsAt[1], "「iOS 推播通知」原文對不上，照前幾個字找到或排在後面");

  const lost = planSlide({ narration: "這頁講三件事。", items: ["甲", "乙", "丙"], audioSeconds: 6 });
  assert.ok(lost.itemsAt.every((t, i) => i === 0 || t > lost.itemsAt[i - 1]), "照順序出現");
  assert.ok(lost.itemsAt.at(-1) < PAD.before + 6, "都在旁白結束前出現");
});

test("條列的時間不會比前一項早、不會早於 0.3 秒", () => {
  const plan = planSlide({ narration: "乙在前面，甲在後面。", items: ["甲", "乙"], audioSeconds: 4 });
  assert.ok(plan.itemsAt[0] >= 0.3);
  assert.ok(plan.itemsAt[1] >= plan.itemsAt[0]);
});

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { attachNarration } from "./narration.mjs";
import { cacheKey, wav } from "./tts.mjs";

const VOICE = { provider: "gemini", model: "m", voice: "Kore", style: "" };
async function folder(clips, voice = VOICE) {
  const dir = await mkdtemp(path.join(tmpdir(), "narr-"));
  await mkdir(path.join(dir, "narration"));
  await writeFile(path.join(dir, "narration", "index.json"), JSON.stringify({ voice }));
  for (const [text, seconds] of clips) {
    await writeFile(path.join(dir, "narration", cacheKey(voice, text) + ".wav"), wav(Buffer.alloc(Math.round(seconds * 24000) * 2), 24000));
  }
  return dir;
}

test("attachNarration：每一頁照旁白音檔算好秒數、條列時間、字幕，並列出每段旁白在第幾幕、幕內第幾秒開始", async () => {
  const dir = await folder([["第一頁。", 2], ["第二頁講兩件事。", 3]]);
  const board = { scenes: [
    { shot: "slide-title", heading: "標題", narration: "第一頁。" },
    { shot: "slide-points", heading: "兩件事", items: ["一", "二"], narration: "第二頁講兩件事。" },
  ] };
  const { problems, clips } = await attachNarration(board, dir);
  assert.deepEqual(problems, []);
  assert.equal(board.scenes[0].seconds, PAD.before + 2 + PAD.after);
  assert.equal(board.scenes[1].seconds, PAD.before + 3 + PAD.after);
  assert.equal(board.scenes[1].itemsAt.length, 2);
  assert.equal(board.scenes[1].subs[0].text, "第二頁講兩件事。");
  assert.deepEqual(clips.map((c) => [c.row, c.at]), [[0, PAD.before], [1, PAD.before]]);
  assert.ok(clips[0].file.endsWith(cacheKey(VOICE, "第一頁。") + ".wav"));
});

test("attachNarration：整頁簡報（slide-image）也是旁白頁，沒有條列一樣照音檔算秒數與字幕", async () => {
  const dir = await folder([["營收成長兩成。", 2.5]]);
  const board = { scenes: [{ shot: "slide-image", heading: "營收", image: "deck/page-01.png", narration: "營收成長兩成。" }] };
  const { problems, clips } = await attachNarration(board, dir);
  assert.deepEqual(problems, []);
  assert.equal(board.scenes[0].seconds, PAD.before + 2.5 + PAD.after);
  assert.equal(board.scenes[0].itemsAt, undefined, "沒有要等旁白念到的東西");
  assert.equal(board.scenes[0].subs[0].text, "營收成長兩成。");
  assert.ok(board.scenes[0].wave.levels.length > 0);
  assert.deepEqual(clips.map((c) => c.row), [0]);
  assert.deepEqual(narrationJobs(board, dir, VOICE).map((j) => [j.rows, j.cached]), [[[0], true]]);
});

test("attachNarration：沒有合成過或改過字的頁先照字數估長度、列在 missing；少了 narration 擋下；沒有旁白頁就不管", async () => {
  const dir = await folder([["第一頁。", 2]]);
  const board = { scenes: [
    { shot: "slide-title", heading: "a", narration: "第一頁改過了，一共十二個字。" },
    { shot: "slide-title", heading: "b" },
  ] };
  const { problems, missing, clips } = await attachNarration(board, dir);
  assert.match(problems[0], /第 2 幕.*少了 narration/);
  assert.equal(missing[0].row, 0);
  assert.match(missing[0].message, /旁白還沒合成或改過字.*narrate\.mjs/);
  assert.equal(board.scenes[0].seconds, PAD.before + 2 + PAD.after, "12 個字照每秒 6 字估 2 秒");
  assert.deepEqual(clips, []);

  const empty = await mkdtemp(path.join(tmpdir(), "narr-"));
  assert.equal((await attachNarration({ scenes: [{ shot: "slide-title", heading: "a", narration: "x" }] }, empty)).missing.length, 1);
  assert.deepEqual(await attachNarration({ scenes: [{ shot: "hook", heading: "a" }] }, empty), { problems: [], warnings: [], missing: [], clips: [] });
});

import { narrationJobs, dryRunReport, deckTodo } from "./narration.mjs";

test("narrationJobs：只列出還沒合成的頁，已經有音檔的標成 cached；同一段字只合成一次", async () => {
  const dir = await folder([["第一頁。", 2]]);
  const board = { scenes: [
    { shot: "slide-title", heading: "a", narration: "第一頁。" },
    { shot: "slide-points", heading: "b", items: ["x"], narration: "第二頁。" },
    { shot: "slide-points", heading: "c", items: ["y"], narration: "第二頁。" },
    { shot: "hook", heading: "不是旁白頁" },
  ] };
  const jobs = narrationJobs(board, dir, VOICE);
  assert.deepEqual(jobs.map((j) => [j.rows, j.cached]), [[[0], true], [[1, 2], false]]);
  assert.ok(jobs[1].file.endsWith(cacheKey(VOICE, "第二頁。") + ".wav"));
});

test("dryRunReport：有一頁要合成就整份一次合成（聲音才一致），說要合成幾段、多少字、大約多少錢、送到哪一家", () => {
  const voice = { provider: "gemini", model: "gemini-3.8-flash-tts", voice: "Kore", style: "" };
  const text = dryRunReport([
    { rows: [0], text: "一二三四五六", cached: true },
    { rows: [1], text: "一二三四五六七八九十一二", cached: false },
  ], voice);
  assert.match(text, /Gemini（gemini-3\.8-flash-tts，聲音 Kore）/);
  assert.match(text, /要合成 2 段（整份一次合成，聲音才會一致；其中 1 段改過或還沒合成）/);
  assert.match(text, /18 個字，約 3 秒/);
  assert.match(text, /預估不到 US\$0\.01/);
  assert.match(dryRunReport([{ rows: [0], text: "字".repeat(600), cached: false }], voice), /預估 US\$0\.02/, "600 字約 100 秒");
  assert.match(text, /送到 Google/);
  assert.match(text, /免費額度/);
  assert.match(dryRunReport([{ rows: [0], text: "x", cached: true }], voice), /都已經合成過，不用再付費/);
});

test("英文照音節算、不照字母算：字幕切點對得上 Gemini 實際的停頓（2026-12-01 實測，誤差 0.4 秒內）", () => {
  // 實測：第 3 頁 5.26 秒，「從四秒」從 2.95 秒開始；第 4 頁 6.71 秒，「預計」從 2.75 秒、「以上」從 5.30 秒開始
  const p3 = planSlide({ narration: "小美和 David 一起把 Dashboard 的載入時間，從四秒降到一點二秒。", audioSeconds: 5.26 });
  assert.ok(Math.abs(p3.subs[1].at - PAD.before - 2.95) < 0.4, `第 3 頁估 ${p3.subs[1].at - PAD.before}`);
  const p4 = planSlide({ narration: "下週開始串接 Stripe 和 LINE Pay，預計週五前交付測試版。以上，謝謝大家。", audioSeconds: 6.71 });
  assert.ok(Math.abs(p4.subs[1].at - PAD.before - 2.75) < 0.4, `第 4 頁「預計」估 ${p4.subs[1].at - PAD.before}`);
  assert.ok(Math.abs(p4.subs[2].at - PAD.before - 5.3) < 0.4, `第 4 頁「以上」估 ${p4.subs[2].at - PAD.before}`);
});

import { waveLevels } from "./narration.mjs";

test("聲波：每 step 秒一格音量（0–1，照整段最大聲的那格正規化），安靜的格接近 0", () => {
  const rate = 1000;
  const samples = new Float32Array(1000); // 1 秒：前半安靜、後半有聲
  for (let i = 500; i < 1000; i++) samples[i] = i % 2 ? 0.4 : -0.4;
  const levels = waveLevels(samples, rate, 0.1);
  assert.equal(levels.length, 10);
  assert.ok(levels.slice(0, 5).every((v) => v === 0), "前半安靜");
  assert.ok(levels.slice(5).every((v) => v === 1), "後半最大聲");
  assert.ok(levels.every((v) => Number.isInteger(v * 100)), "存兩位小數，分鏡資料不會太大");
  assert.deepEqual(waveLevels(new Float32Array(100), rate, 0.1), [0], "全部安靜也不會除以 0");
});

test("attachNarration：合成好的頁帶著聲波資料（從旁白開始的時間、每格秒數、音量）；還沒合成的沒有", async () => {
  const dir = await folder([["有聲。", 1]]);
  const board = { scenes: [
    { shot: "slide-title", heading: "a", narration: "有聲。" },
    { shot: "slide-title", heading: "b", narration: "還沒合成。" },
  ] };
  await attachNarration(board, dir);
  assert.equal(board.scenes[0].wave.at, PAD.before);
  assert.equal(board.scenes[0].wave.step, 0.05);
  assert.equal(board.scenes[0].wave.levels.length, 20);
  assert.equal(board.scenes[1].wave, undefined);
});

import { applyPronounce, pronounceProblems } from "./narration.mjs";

test("破音字詞典：送去合成的文字照詞典改寫；長的詞先換，換過的字不會再被換一次", () => {
  const dict = { "重新": "蟲新", "Stripe": "史戳普", "銀行": "銀杭", "行": "形" };
  assert.equal(applyPronounce("重新串接 Stripe，銀行的行程", dict), "蟲新串接 史戳普，銀杭的形程");
  assert.equal(applyPronounce("沒有要換的字", dict), "沒有要換的字");
  assert.equal(applyPronounce("a.b 與 a+b", { "a.b": "A 點 B" }), "A 點 B 與 a+b", "詞裡的符號照字面比對");
  assert.equal(applyPronounce("原文", undefined), "原文");
});

test("破音字詞典：格式錯誤擋下；沒出現在任何旁白的詞只提醒", () => {
  const scenes = [{ shot: "slide-title", heading: "a", narration: "重新開始" }];
  assert.deepEqual(pronounceProblems({ scenes, pronounce: { "重新": "蟲新" } }), { problems: [], warnings: [] });
  assert.match(pronounceProblems({ scenes, pronounce: ["重新"] }).problems[0], /pronounce 要寫成/);
  assert.match(pronounceProblems({ scenes, pronounce: { "重新": "" } }).problems[0], /「重新」的念法是空的/);
  assert.match(pronounceProblems({ scenes, pronounce: { "LINE Pay": "賴 Pay" } }).warnings[0].message, /「LINE Pay」沒有出現在任何一頁的旁白/);
});

test("破音字詞典：快取鍵用改寫後的文字算，改詞典會重新合成受影響的頁；字幕照原文", async () => {
  const dir = await folder([["蟲新開始。", 2]]);
  const board = { pronounce: { "重新": "蟲新" }, scenes: [
    { shot: "slide-title", heading: "a", narration: "重新開始。" },
    { shot: "slide-title", heading: "b", narration: "不受影響。" },
  ] };
  const jobs = narrationJobs(board, dir, VOICE);
  assert.deepEqual(jobs.map((j) => [j.text, j.cached]), [["蟲新開始。", true], ["不受影響。", false]]);
  const { missing } = await attachNarration(board, dir);
  assert.deepEqual(missing.map((m) => m.row), [1], "第 1 頁照改寫後的文字找到音檔");
  assert.equal(board.scenes[0].subs[0].text, "重新開始。");
});

import { splitDeck } from "./narration.mjs";

// 假的整份旁白：每頁一段「有聲」，頁內有短停頓，頁與頁之間是長停頓
function deck(rate, plan) {
  const parts = [];
  for (const [kind, sec] of plan) {
    const n = Math.round(sec * rate);
    const a = new Float32Array(n);
    if (kind === "voice") for (let i = 0; i < n; i++) a[i] = 0.5 * Math.sin(i * 0.3);
    parts.push(a);
  }
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

test("整份旁白切回每一頁：在預估換頁時間附近的長停頓下刀，頁內的短停頓不切；每頁前後只留一點靜音", () => {
  const rate = 1000;
  // 第 1 頁 2 秒（中間有 0.2 秒短停頓），停 0.8 秒；第 2 頁 3 秒（中間有 0.5 秒停頓），停 0.8 秒；第 3 頁 2 秒
  const samples = deck(rate, [["voice", 1], ["gap", 0.2], ["voice", 1], ["gap", 0.8], ["voice", 1.2], ["gap", 0.5], ["voice", 1.3], ["gap", 0.8], ["voice", 2]]);
  const pages = splitDeck(samples, rate, [2, 3, 2]);
  assert.equal(pages.length, 3);
  const sec = pages.map(([a, b]) => [a / rate, b / rate]);
  assert.ok(Math.abs(sec[0][0] - 0) < 0.15 && Math.abs(sec[0][1] - 2.2) < 0.15, `第 1 頁 ${sec[0]}`);
  assert.ok(Math.abs(sec[1][0] - 3.0) < 0.15 && Math.abs(sec[1][1] - 6.0) < 0.15, `第 2 頁 ${sec[1]}（頁內 0.5 秒的停頓不能切）`);
  assert.ok(Math.abs(sec[2][0] - 6.8) < 0.15 && Math.abs(sec[2][1] - 8.8) < 0.15, `第 3 頁 ${sec[2]}`);
});

test("整份旁白切回每一頁：預估點附近同時有句間停頓和換頁停頓時，切在比較長的換頁停頓，不切在比較近的句間停頓", () => {
  const rate = 1000;
  // 第 1 頁 0–5.8 秒（4.5–4.9 秒是 0.4 秒的句間停頓，離預估的 5 秒比較近），停 0.6 秒換頁；第 2 頁 6.4–10 秒
  const samples = deck(rate, [["voice", 4.5], ["gap", 0.4], ["voice", 0.9], ["gap", 0.6], ["voice", 3.6]]);
  const sec = splitDeck(samples, rate, [10, 10]).map(([a, b]) => [a / rate, b / rate]);
  assert.ok(Math.abs(sec[0][1] - 5.9) < 0.15, `第 1 頁要到 5.8 秒的句尾，實際 ${sec[0]}`);
  assert.ok(Math.abs(sec[1][0] - 6.3) < 0.15, `第 2 頁從 6.4 秒開始，實際 ${sec[1]}`);
});

test("整份旁白切不出來（停頓不夠，或離預估位置太遠）時回傳 null，改回每頁各自合成", () => {
  const rate = 1000;
  assert.equal(splitDeck(deck(rate, [["voice", 5]]), rate, [1, 1]), null, "沒有停頓");
  // 只有一個停頓、而且在很前面，但要切成兩頁、預估在中間
  assert.equal(splitDeck(deck(rate, [["voice", 0.3], ["gap", 0.8], ["voice", 5]]), rate, [1, 1]), null);
  assert.deepEqual(splitDeck(deck(rate, [["voice", 2]]), rate, [1]).length, 1, "只有一頁就整段");
});

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const NARRATE = fileURLToPath(new URL("./narrate.mjs", import.meta.url));
// 不給金鑰：詞典檢查沒擋下時，也會在呼叫 API 前因為沒有金鑰停下來
const runNarrate = (args, env = { GEMINI_API_KEY: "" }) =>
  new Promise((resolve) => {
    execFile("node", [NARRATE, ...args], { env: { ...process.env, GEMINI_VOICE: "", ...env } }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, stdout, stderr }),
    );
  });

test("narrate.mjs：破音字詞典格式錯誤時不報價、不合成，以結束碼 1 停下來說明哪裡錯", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "narr-cli-"));
  const board = path.join(dir, "storyboard.json");
  const scenes = [
    { shot: "slide-title", heading: "a", narration: "重新開始。" },
    { shot: "slide-points", heading: "b", items: ["x"], narration: "第二頁。" },
  ];
  for (const [pronounce, expected] of [
    [{ "重新": "" }, /「重新」的念法是空的/],
    [{ "重新": 3 }, /「重新」的念法是空的/],
    [["重新"], /pronounce 要寫成/],
  ]) {
    await writeFile(board, JSON.stringify({ pronounce, scenes }));
    for (const extra of [["--dry-run"], []]) {
      const res = await runNarrate(["--storyboard", board, ...extra]);
      assert.equal(res.code, 1, `${JSON.stringify(pronounce)} ${extra}`);
      assert.match(res.stderr, expected);
      assert.doesNotMatch(res.stdout, /要合成/, "格式錯誤時不報價");
    }
  }
});

import { synthesizePages } from "./narrate.mjs";

// 假的合成：回傳一段 WAV，plan 照 deck() 的格式；記下送出去的字
function fakeSynth(planFor) {
  const calls = [];
  const synth = async (text) => {
    calls.push(text);
    const samples = deck(1000, planFor(text));
    const pcm = Buffer.alloc(samples.length * 2);
    samples.forEach((v, i) => pcm.writeInt16LE(Math.round(v * 32767), i * 2));
    return wav(pcm, 1000);
  };
  return { synth, calls };
}
const job = (text, cached = false) => ({ rows: [0], text, file: `/x/${text}.wav`, cached });

test("synthesizePages：整份一次合成、切回每一頁，只呼叫 1 次", async () => {
  const { synth, calls } = fakeSynth(() => [["voice", 2], ["gap", 0.8], ["voice", 2]]);
  const saved = [];
  await synthesizePages([job("一二三四"), job("五六七八")], { synth, save: async (j) => saved.push(j.text) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0], "一二三四\n\n五六七八");
  assert.deepEqual(saved, ["一二三四", "五六七八"]);
});

test("synthesizePages：整份合成切不出每一頁時停下來，不自動逐頁重付、不寫音檔，說明可以加 --per-page", async () => {
  const { synth, calls } = fakeSynth(() => [["voice", 5]]);
  const saved = [];
  await assert.rejects(
    synthesizePages([job("一二三四"), job("五六七八")], { synth, save: async (j) => saved.push(j.text) }),
    /切不出每一頁[\s\S]*--per-page/,
  );
  assert.equal(calls.length, 1, "只付了整份那一次");
  assert.deepEqual(saved, []);
});

test("synthesizePages --per-page：每頁各自合成，合成一頁存一頁（中途失敗時已存的頁下次不重付）", async () => {
  let n = 0;
  const synth = async (text) => {
    if (++n === 2) throw new Error("額度用完");
    return (await fakeSynth(() => [["voice", 1]]).synth(text));
  };
  const saved = [];
  await assert.rejects(synthesizePages([job("一"), job("二")], { synth, save: async (j) => saved.push(j.text), perPage: true }), /額度用完/);
  assert.deepEqual(saved, ["一"]);
});

test("--per-page 只合成還沒合成的頁，報價也照逐頁算", () => {
  const jobs = [job("一二三四五六", true), job("一二三四五六七八九十一二")];
  assert.deepEqual(deckTodo(jobs, { perPage: true }).map((j) => j.text), ["一二三四五六七八九十一二"]);
  assert.equal(deckTodo(jobs).length, 2, "預設照整份");
  const voice = { provider: "gemini", model: "m", voice: "Kore", style: "" };
  const text = dryRunReport(jobs, voice, { perPage: true });
  assert.match(text, /要合成 1 段（每頁各自合成，各頁的聲音可能不太一致；另外 1 段已經合成過）/);
  assert.match(text, /12 個字/);
});

import { dryRunSummary } from "./narration.mjs";

test("dryRunSummary：給面板讀的 --dry-run --json，pending 是要合成幾段，report 跟 --dry-run 印的一樣", () => {
  const voice = { provider: "gemini", model: "m", voice: "Kore", style: "" };
  const jobs = [job("一二三", true), job("四五六")];
  assert.deepEqual(dryRunSummary(jobs, voice), { pending: 2, report: dryRunReport(jobs, voice), provider: "gemini", voice: "Kore" }, "有一頁要合成就整份；voice 給面板標出目前選的聲音");
  assert.equal(dryRunSummary(jobs, voice, { perPage: true }).pending, 1);
  assert.equal(dryRunSummary([job("一二三", true)], voice).pending, 0);
});

test("只有空白的旁白當成沒寫：不列進要合成的段落，attachNarration 擋下；詞典的原文只有空白也擋下、不拿去改寫", async () => {
  const board = { scenes: [
    { shot: "slide-title", heading: "a", narration: "   " },
    { shot: "slide-points", heading: "b", items: ["x"], narration: "第二頁。" },
  ] };
  assert.deepEqual(narrationJobs(board, "/x", VOICE).map((j) => j.text), ["第二頁。"]);
  const empty = await mkdtemp(path.join(tmpdir(), "narr-"));
  assert.match((await attachNarration(board, empty)).problems[0], /第 1 幕.*少了 narration/);

  const scenes = [{ shot: "slide-title", heading: "a", narration: "a b c" }];
  assert.match(pronounceProblems({ scenes, pronounce: { " ": "空格" } }).problems[0], /原文是空的/);
  assert.match(pronounceProblems({ scenes, pronounce: { "": "空" } }).problems[0], /原文是空的/);
  assert.equal(applyPronounce("a b c", { " ": "空格" }), "a b c");
});

test("attachNarration：分鏡表的 voice 跟上次合成的聲音不同時，每一頁都當成還沒合成；寫錯格式擋下", async () => {
  const dir = await folder([["第一頁。", 2]]);
  const page = { shot: "slide-title", heading: "a", narration: "第一頁。" };
  assert.equal((await attachNarration({ scenes: [{ ...page }] }, dir)).missing.length, 0);
  assert.equal((await attachNarration({ voice: "Kore", scenes: [{ ...page }] }, dir)).missing.length, 0, "跟上次同一個聲音");
  const { missing } = await attachNarration({ voice: "Achird", scenes: [{ ...page }] }, dir);
  assert.equal(missing.length, 1, "換成男聲要重新合成");
  for (const voice of ["", "  ", 3]) {
    assert.match((await attachNarration({ voice, scenes: [{ ...page }] }, dir)).problems[0], /voice 要寫聲音的名字/);
  }
});

test("narrate.mjs：分鏡表的 voice 寫錯格式時不報價、不合成；寫對時報價照分鏡表的聲音", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "narr-voice-"));
  const board = path.join(dir, "storyboard.json");
  const scenes = [{ shot: "slide-title", heading: "a", narration: "第一頁。" }];
  await writeFile(board, JSON.stringify({ voice: "", scenes }));
  const bad = await runNarrate(["--storyboard", board, "--dry-run"]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /voice 要寫聲音的名字/);
  await writeFile(board, JSON.stringify({ voice: "Achird", scenes }));
  // --dry-run 不呼叫 API，假金鑰就夠
  const ok = await runNarrate(["--storyboard", board, "--dry-run", "--json"], { GEMINI_API_KEY: "fake" });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).voice, "Achird");
});

test("dryRunReport：Azure、Fish Audio 寫明送到哪一家、照各家的計費估；聲音有名字時寫名字", () => {
  const jobs = [{ rows: [0], text: "一二三四五六", cached: false }];
  const az = dryRunReport(jobs, { provider: "azure", model: "azure-neural", voice: "zh-TW-YunJheNeural", style: "" });
  assert.match(az, /語音：Azure（聲音 YunJhe 男聲）/);
  assert.match(az, /送到 Microsoft 的 Azure 語音服務/);
  assert.doesNotMatch(az, /Google/);
  const fish = dryRunReport(jobs, { provider: "fish", model: "s2-pro", voice: "abc123", style: "" });
  assert.match(fish, /語音：Fish Audio（s2-pro，聲音 abc123）/);
  assert.match(fish, /送到 Fish Audio/);
});

test("attachNarration：分鏡表換了供應商（tts）也當成還沒合成；tts 不認得時擋下", async () => {
  const dir = await folder([["第一頁。", 2]]);
  const page = { shot: "slide-title", heading: "a", narration: "第一頁。" };
  assert.equal((await attachNarration({ tts: "gemini", scenes: [{ ...page }] }, dir)).missing.length, 0);
  assert.equal((await attachNarration({ tts: "azure", scenes: [{ ...page }] }, dir)).missing.length, 1);
  assert.match((await attachNarration({ tts: "openai", scenes: [{ ...page }] }, dir)).problems[0], /tts 要寫 gemini、azure、fish 或 local/);
});

import { perPageFor } from "./narration.mjs";

test("Azure 整份估出來超過 540 秒（單次合成約 10 分鐘的上限）就改成每頁各自合成；報價寫出原因，只合成還沒合成的頁", () => {
  const azure = { provider: "azure", model: "azure-neural", voice: "zh-TW-YunJheNeural", style: "" };
  const gemini = { provider: "gemini", model: "m", voice: "Kore", style: "" };
  // 每秒約 6 個字：1650 字約 275 秒，兩段 550 秒
  const long = [{ rows: [0], text: "一".repeat(1650), cached: true }, { rows: [1], text: "二".repeat(1650), cached: false }];
  const short = [{ rows: [0], text: "一".repeat(1600), cached: true }, { rows: [1], text: "二".repeat(1600), cached: false }];

  assert.equal(perPageFor(long, azure), true);
  assert.equal(perPageFor(short, azure), false, "533 秒在上限內");
  assert.equal(perPageFor(long, gemini), false, "Gemini 沒有這個上限");
  assert.equal(perPageFor(short, azure, true), true, "--per-page 照舊");

  const s = dryRunSummary(long, azure);
  assert.equal(s.pending, 1, "已經合成過的那頁不重付");
  assert.match(s.report, /整份約 550 秒，超過 Azure 單次合成的上限（約 10 分鐘），改成每頁各自合成/);
  assert.match(s.report, /1650 個字/);
  assert.equal(dryRunSummary(short, azure).pending, 2, "上限內照舊整份合成");
  assert.equal(dryRunSummary(long, gemini).pending, 2);
});

import { voiceProblems } from "./narration.mjs";

test("voiceProblems：聲音不是那一家的就擋下（Azure 寫 Kore、Gemini 寫 Azure 的聲音、Fish Audio 寫別家內建的聲音）", () => {
  const ok = [
    {}, { voice: "Kore" }, { voice: "Puck" }, { tts: "gemini", voice: "Achird" },
    { tts: "azure" }, { tts: "azure", voice: "zh-TW-YunJheNeural" }, { tts: "azure", voice: "en-US-AvaMultilingualNeural" },
    { tts: "fish" }, { tts: "fish", voice: "7f92f8afb8ec43bf81429cc1c9199cb1" },
  ];
  for (const board of ok) assert.deepEqual(voiceProblems(board, "gemini"), [], JSON.stringify(board));
  const bad = [
    [{ tts: "azure", voice: "Kore" }, /Azure.*zh-TW-HsiaoChenNeural/],
    [{ tts: "gemini", voice: "zh-TW-YunJheNeural" }, /Gemini.*Kore/],
    [{ voice: "zh-TW-YunJheNeural" }, /Gemini/],
    [{ tts: "fish", voice: "Achird" }, /Fish Audio.*FISH_VOICE/],
  ];
  for (const [board, msg] of bad) {
    const problems = voiceProblems(board, "gemini");
    assert.equal(problems.length, 1, JSON.stringify(board));
    assert.match(problems[0], msg);
  }
});

test("attachNarration：算圖時的 FISH_VOICE、GEMINI_VOICE 跟合成時不同或沒設，照樣找得到合成好的音檔", async (t) => {
  const saved = { FISH_VOICE: process.env.FISH_VOICE, GEMINI_VOICE: process.env.GEMINI_VOICE };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  });
  const page = { shot: "slide-title", heading: "a", narration: "第一頁。" };

  // 合成時用 FISH_VOICE=abc123 node narrate.mjs …，算圖時沒帶
  const fish = await folder([["第一頁。", 2]], { provider: "fish", model: "s2-pro", voice: "abc123", style: "" });
  delete process.env.FISH_VOICE;
  assert.equal((await attachNarration({ tts: "fish", scenes: [{ ...page }] }, fish)).missing.length, 0, "沒設 FISH_VOICE");
  process.env.FISH_VOICE = "other";
  assert.equal((await attachNarration({ tts: "fish", scenes: [{ ...page }] }, fish)).missing.length, 0, "FISH_VOICE 不同");

  // 面板按過供應商按鈕，分鏡表有 tts；合成時沒帶 GEMINI_VOICE（Kore），算圖時帶了
  const gemini = await folder([["第一頁。", 2]]);
  process.env.GEMINI_VOICE = "Achird";
  assert.equal((await attachNarration({ tts: "gemini", scenes: [{ ...page }] }, gemini)).missing.length, 0);
  assert.equal((await attachNarration({ tts: "gemini", voice: "Achird", scenes: [{ ...page }] }, gemini)).missing.length, 1, "分鏡表寫的聲音不同才算換過");
});

test("slideCues：每種版型在旁白裡要找的字與存到哪——條列每一項、時間軸冒號前的日期、數字頁的 before 與 value、進度環 value 的第一個數字；其他版型沒有", () => {
  const items = (texts) => texts.map((text) => ({ key: "itemsAt", text }));
  assert.deepEqual(slideCues({ shot: "slide-points", items: ["首頁改版", "付款修正"] }), items(["首頁改版", "付款修正"]));
  assert.deepEqual(slideCues({ shot: "slide-timeline", items: ["週一：串接 Stripe", "週五:交付", "之後再說"] }), [...items(["週一", "週五"]), { key: "itemsAt", text: "之後再說", optional: true }]);
  assert.deepEqual(slideCues({ shot: "slide-number", before: "4 秒", value: "1.2 秒" }), [{ key: "beforeAt", text: "4 秒" }, { key: "valueAt", text: "1.2 秒" }]);
  assert.deepEqual(slideCues({ shot: "slide-number", before: "", value: "1,534" }), [{ key: "valueAt", text: "1,534" }], "before 空字串時只找 value，存到 valueAt 不會錯位");
  assert.deepEqual(slideCues({ shot: "slide-progress", value: "8／10" }), [{ key: "valueAt", text: "8" }], "旁白念「完成 8 項」，不會念「8／10」");
  assert.deepEqual(slideCues({ shot: "slide-progress", value: "80%" }), [{ key: "valueAt", text: "80" }]);
  assert.deepEqual(slideCues({ shot: "slide-title" }), []);
  assert.deepEqual(slideCues({ shot: "slide-quote", by: "小美" }), []);
  assert.deepEqual(slideCues({ shot: "slide-points" }), [], "少了 items 時由 expandShots 報錯，這裡不丟例外");
});

test("attachNarration：數字頁念到 before、value 時各自出現（數字有小數點、千分位也找得到）", async () => {
  const dir = await folder([["載入時間從 4 秒降到 1.2 秒。", 4]]);
  const board = { scenes: [{ shot: "slide-number", heading: "載入時間", before: "4 秒", value: "1.2 秒", narration: "載入時間從 4 秒降到 1.2 秒。" }] };
  const { warnings } = await attachNarration(board, dir);
  const { beforeAt: before, valueAt: value } = board.scenes[0];
  assert.deepEqual(warnings, []);
  const units = spoken("載入時間從4秒降到12秒");
  const at = (offset) => Math.round((PAD.before + (4 * offset) / units - 0.15) * 1000) / 1000;
  assert.equal(before, at(spoken("載入時間從")));
  assert.equal(value, at(spoken("載入時間從4秒降到")));
});

test("attachNarration：數字頁、進度環、時間軸在旁白裡找不到要對的字時提醒（會排在頁面中間）；沒寫日期的節點、條列頁不提醒", async () => {
  const said = "載入時間從四秒降到一點二秒，本季完成 18 個項目。";
  const dir = await folder([[said, 4]]);
  const board = { scenes: [
    { shot: "slide-number", heading: "a", value: "1.2 秒", narration: said },
    { shot: "slide-progress", heading: "b", value: "8／10", narration: said },
    { shot: "slide-timeline", heading: "c", items: ["週一：串接", "收尾", "週五：交付"], narration: said },
    { shot: "slide-points", heading: "d", items: ["找不到的條列"], narration: said },
  ] };
  const { warnings } = await attachNarration(board, dir);
  const text = warnings.map((w) => `${w.row}:${w.message}`).join("\n");
  assert.match(text, /^0:.*旁白裡找不到「1\.2 秒」，這個數字會排在這一頁的中間/m, "中文數字對不到阿拉伯數字");
  assert.match(text, /^1:.*旁白裡找不到「8」/m, "「18」裡的 8 不算");
  assert.match(text, /^2:.*找不到「週一」，這個日期/m);
  assert.doesNotMatch(text, /日期.*阿拉伯數字/, "日期的提醒不提阿拉伯數字");
  assert.match(text, /^2:.*找不到「週五」/m);
  assert.doesNotMatch(text, /找不到「收尾」/, "沒寫日期的節點不提醒");
  assert.doesNotMatch(text, /^3:/m);
});

test("attachNarration：分鏡表沒寫 tts 時照上次合成的那一家找音檔，不因為環境裡有 GEMINI_API_KEY 就改找 Gemini 的", async () => {
  const local = { provider: "local", model: "primetts-v2", voice: "xinran", style: "" };
  const dir = await folder([["第一頁。", 2]], local);
  const page = { shot: "slide-title", heading: "a", narration: "第一頁。" };
  const saved = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "g";
  try {
    assert.equal((await attachNarration({ scenes: [{ ...page }] }, dir)).missing.length, 0);
    assert.equal((await attachNarration({ tts: "gemini", scenes: [{ ...page }] }, dir)).missing.length, 1, "分鏡表寫了別家才重新合成");
  } finally {
    if (saved === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved;
  }
});

test("narrate.mjs --dry-run --json：挑不到聲音（本機語音還沒裝）時照樣在 stdout 說用哪一家，面板才標得出來", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "narr-local-"));
  const board = path.join(dir, "storyboard.json");
  await writeFile(board, JSON.stringify({ scenes: [{ shot: "slide-title", heading: "a", narration: "第一頁。" }] }));
  const r = await runNarrate(["--storyboard", board, "--dry-run", "--json"], { GEMINI_API_KEY: "", MDV_LOCAL_TTS_DIR: path.join(dir, "empty") });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /本機語音還沒裝/);
  const said = JSON.parse(r.stdout);
  assert.deepEqual([said.provider, said.voice], ["local", "xinran"]);
});

test("voiceProblems：沒寫 tts 時照實際會用的那一家檢查（沒有金鑰時是本機）", () => {
  assert.deepEqual(voiceProblems({ voice: "xinran" }, "local"), []);
  assert.match(voiceProblems({ voice: "Kore" }, "local")[0], /不是 本機 的聲音.*xinran/);
  assert.match(voiceProblems({ voice: "xinran" }, "gemini")[0], /不是 Gemini 的聲音/);
});

test("narrate.mjs --provider：面板估價時的那一家跟這次挑到的不同就停下來，不合成", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "narr-provider-"));
  const board = path.join(dir, "storyboard.json");
  await writeFile(board, JSON.stringify({ scenes: [{ shot: "slide-title", heading: "a", narration: "第一頁。" }] }));
  // 面板估的是本機（沒有金鑰），合成時的 shell 卻有金鑰：不能直接用 Gemini 付費
  const r = await runNarrate(["--storyboard", board, "--provider", "local"], { GEMINI_API_KEY: "fake" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /估價時用的是本機.*這次會用 Gemini/);
  const ok = await runNarrate(["--storyboard", board, "--dry-run", "--provider", "gemini"], { GEMINI_API_KEY: "fake" });
  assert.equal(ok.code, 0, ok.stderr);
});

test("narrate.mjs --dry-run --json：分鏡表寫錯而停下來時也在 stdout 說用哪一家", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "narr-badvoice-"));
  const board = path.join(dir, "storyboard.json");
  await writeFile(board, JSON.stringify({ voice: "", scenes: [{ shot: "slide-title", heading: "a", narration: "第一頁。" }] }));
  const r = await runNarrate(["--storyboard", board, "--dry-run", "--json"], { GEMINI_API_KEY: "", MDV_LOCAL_TTS_DIR: path.join(dir, "empty") });
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.stdout).provider, "local");
});

test("narrate.mjs --dry-run --json：本機語音還沒裝時 stdout 帶上要下載多少（面板的下載按鈕用）；雲端缺金鑰時不帶", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "narr-install-"));
  const board = path.join(dir, "storyboard.json");
  await writeFile(board, JSON.stringify({ scenes: [{ shot: "slide-title", heading: "a", narration: "第一頁。" }] }));
  const local = await runNarrate(["--storyboard", board, "--dry-run", "--json"], { GEMINI_API_KEY: "", MDV_LOCAL_TTS_DIR: path.join(dir, "empty") });
  const { install } = JSON.parse(local.stdout);
  assert.ok(install.mb > 0 && install.diskMb > install.mb, local.stdout);
  await writeFile(board, JSON.stringify({ tts: "gemini", scenes: [{ shot: "slide-title", heading: "a", narration: "第一頁。" }] }));
  const cloud = await runNarrate(["--storyboard", board, "--dry-run", "--json"], { GEMINI_API_KEY: "" });
  assert.equal(JSON.parse(cloud.stdout).install, undefined);
});
