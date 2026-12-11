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
  assert.deepEqual(splitSubs("沒有標點的一句話"), [{ text: "沒有標點的一句話", from: 0, to: 8, start: 0, end: 8, sentence: 0 }]);
  assert.deepEqual(subs.map((s) => s.sentence), [0, 0, 1], "記得是第幾句（逐句合成時照句界排）");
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
  await mkdir(path.join(dir, "narration", "sentences"), { recursive: true });
  await writeFile(path.join(dir, "narration", "index.json"), JSON.stringify({ voice }));
  for (const [text, seconds] of clips) {
    const audio = wav(Buffer.alloc(Math.round(seconds * 24000) * 2), 24000);
    await writeFile(path.join(dir, "narration", cacheKey(voice, text) + ".wav"), audio);
    // 逐句合成的供應商把各句放在 sentences/：同一份字也當成合成過的句子
    await writeFile(path.join(dir, "narration", "sentences", cacheKey(voice, text) + ".wav"), audio);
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
  const jobs = [{ rows: [0], text: "一二三四五六", cached: false, sentences: [{ text: "一二三四五六", key: "k", cached: false }] }];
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

import { joinSentences, sentencesOf } from "./narration.mjs";
import { synthesizeSentences } from "./narrate.mjs";
import { readWav } from "./tts.mjs";

const AZURE = { provider: "azure", model: "azure-neural", voice: "zh-TW-YunJheNeural", style: "" };
const LOCAL = { provider: "local", model: "primetts-v2", voice: "xinran", style: "" };
const silence = (seconds, rate = 1000) => wav(Buffer.alloc(Math.round(seconds * rate) * 2), rate);

test("sentencesOf：照句號、問號、驚嘆號、分號切；小數點不切；只有標點的尾巴併進前一句；接起來就是原文", () => {
  const text = "營收成長 1.2 倍！下週呢？先串接 Stripe；再上線。……";
  const out = sentencesOf(text);
  assert.deepEqual(out.map((x) => x.trim()), ["營收成長 1.2 倍！", "下週呢？", "先串接 Stripe；", "再上線。……"]);
  assert.equal(out.join(""), text);
  assert.deepEqual(sentencesOf("沒有標點"), ["沒有標點"]);
});

test("joinSentences：各句接起來、句間停 0.25 秒，記下每句從第幾秒到第幾秒；取樣率不同時丟錯", () => {
  const a = readWav(silence(1));
  const b = readWav(silence(2));
  const joined = joinSentences([a, b]);
  assert.equal(joined.rate, 1000);
  assert.equal(joined.samples.length, 1000 + 250 + 2000);
  assert.deepEqual(joined.sentences, [{ at: 0, end: 1 }, { at: 1.25, end: 3.25 }]);
  assert.throws(() => joinSentences([a, readWav(silence(1, 2000))]), /取樣率/);
});

test("joinSentences：先修掉每句前後的靜音（只留 0.05 秒），句間才不會停太久（Azure 每句後面約帶 0.85 秒靜音）", () => {
  const sentence = { rate: 1000, samples: deck(1000, [["gap", 0.2], ["voice", 1], ["gap", 0.9]]) };
  const joined = joinSentences([sentence, sentence]);
  // 每句剩 0.05＋1＋0.05＝1.1 秒，句間再停 0.25 秒
  assert.deepEqual(joined.sentences, [{ at: 0, end: 1.1 }, { at: 1.35, end: 2.45 }]);
  assert.equal(joined.samples.length, 2450);
});

test("planSlide 有句界時：字幕照每句實際的時間，不照字數比例；條列在它那一句裡面照字數比例", () => {
  // 第一句字少但念得慢（3 秒），第二句字多但只有 1 秒
  const narration = "第一句。第二句比較長一點。";
  const sentences = [{ at: 0, end: 3 }, { at: 3.25, end: 4.25 }];
  const plan = planSlide({ narration, items: ["比較長"], audioSeconds: 4.25, sentences });
  assert.deepEqual(plan.subs, [
    { at: PAD.before, end: PAD.before + 3, text: "第一句。" },
    { at: PAD.before + 3.25, end: PAD.before + 4.25, text: "第二句比較長一點。" },
  ]);
  // 「比較長」在第二句「第二句比較長一點」8 個字裡的第 3 個之後
  assert.equal(plan.itemsAt[0], Math.round((PAD.before + 3.25 + (1 * 3) / 8 - 0.15) * 1000) / 1000);
  // 長句在逗號切開時，同一句裡的各段照字數分那一句的時間
  const long = planSlide({ narration: "一二三四五六七八九十一二，三四五六七八九十一二三四。", audioSeconds: 2, sentences: [{ at: 0, end: 2 }] });
  assert.deepEqual(long.subs.map((x) => [x.at, x.end]), [[PAD.before, PAD.before + 1], [PAD.before + 1, PAD.before + 2]]);
  // 句數對不上（例如詞典改了標點）就照舊依字數比例
  const off = planSlide({ narration, audioSeconds: 4.25, sentences: [{ at: 0, end: 4.25 }] });
  assert.deepEqual(off.subs, planSlide({ narration, audioSeconds: 4.25 }).subs);
});

test("narrationJobs：本機與 Azure 每頁帶上各句（每句一個音檔、已經有的標成 cached）；Gemini 不帶", async () => {
  const dir = await folder([["第一句。", 1]], AZURE);
  const board = { scenes: [{ shot: "slide-title", heading: "a", narration: "第一句。第二句。" }] };
  const [page] = narrationJobs(board, dir, AZURE);
  assert.deepEqual(page.sentences.map((x) => [x.text, x.cached]), [["第一句。", true], ["第二句。", false]]);
  assert.ok(page.sentences[1].file.endsWith(path.join("narration", "sentences", cacheKey(AZURE, "第二句。") + ".wav")));
  // 只有一句的頁，頁和句子的快取鍵一樣：放不同資料夾，接頁時才不會覆寫句子的音檔
  const [one] = narrationJobs({ scenes: [{ shot: "slide-title", heading: "a", narration: "第一句。" }] }, dir, AZURE);
  assert.notEqual(one.file, one.sentences[0].file);
  assert.equal(narrationJobs(board, dir, LOCAL)[0].sentences.length, 2);
  assert.equal(narrationJobs(board, dir, VOICE)[0].sentences, undefined);
});

test("Azure 逐句合成：改一句只報那一句的價；同一句出現在兩頁只合成一次；句子都合成過時只要重新接、不用付費", async () => {
  const dir = await folder([["第一句。", 1], ["共用的句子。", 1]], AZURE);
  const board = { scenes: [
    { shot: "slide-title", heading: "a", narration: "第一句。改過的句子。" },
    { shot: "slide-title", heading: "b", narration: "共用的句子。改過的句子。" },
  ] };
  const jobs = narrationJobs(board, dir, AZURE);
  const s = dryRunSummary(jobs, AZURE);
  assert.equal(s.pending, 2, "兩頁都要更新");
  assert.match(s.report, /要合成 1 句（2 頁要更新；一句一句合成，改一句只重新合成那一句）：6 個字/);
  assert.match(s.report, /送到 Microsoft 的 Azure 語音服務/);
  assert.equal(dryRunSummary(jobs, AZURE, { perPage: true }).report, s.report, "--per-page 對逐句的供應商沒有作用");

  const again = await folder([["第一句。", 1], ["共用的句子。", 1], ["改過的句子。", 1]], AZURE);
  const r = dryRunReport(narrationJobs(board, again, AZURE), AZURE);
  assert.match(r, /2 頁要用已經合成過的句子重新接起來，不用再付費/);
});

test("本機語音逐句合成：報價說幾句、不用錢", async () => {
  const dir = await folder([], LOCAL);
  const board = { scenes: [{ shot: "slide-title", heading: "a", narration: "第一句。第二句。" }] };
  const r = dryRunReport(narrationJobs(board, dir, LOCAL), LOCAL);
  assert.match(r, /要合成 2 句（1 頁）：8 個字/);
  assert.match(r, /不用錢，文字不會送出去/);
});

test("synthesizeSentences：只合成還沒有的句子、合成一句存一句，同一句只合成一次；每頁接起來存音檔與句界", async () => {
  const sentence = (text, cached = false) => ({ text, key: text, file: `/s/${text}.wav`, cached });
  const todo = [
    { rows: [0], text: "甲。乙。", file: "/p/1.wav", sentences: [sentence("甲。", true), sentence("乙。")] },
    { rows: [1], text: "乙。丙。", file: "/p/2.wav", sentences: [sentence("乙。"), sentence("丙。")] },
  ];
  const calls = [];
  const saved = [];
  const pages = [];
  await synthesizeSentences(todo, {
    synth: async (text) => { calls.push(text); return silence(text === "丙。" ? 2 : 1); },
    load: async (file) => { assert.equal(file, "/s/甲。.wav"); return silence(3); },
    saveSentence: async (x) => saved.push(x.text),
    savePage: async (job, audio, timing) => pages.push([job.file, readWav(audio).seconds, timing.sentences]),
  });
  assert.deepEqual(calls, ["乙。", "丙。"]);
  assert.deepEqual(saved, ["乙。", "丙。"]);
  assert.deepEqual(pages, [
    ["/p/1.wav", 4.25, [{ at: 0, end: 3 }, { at: 3.25, end: 4.25 }]],
    ["/p/2.wav", 3.25, [{ at: 0, end: 1 }, { at: 1.25, end: 3.25 }]],
  ]);
});

test("synthesizeSentences：中途失敗時已存的句子下次不重付", async () => {
  const todo = [{ rows: [0], text: "甲。乙。", file: "/p/1.wav", sentences: [
    { text: "甲。", key: "a", file: "/s/a.wav", cached: false },
    { text: "乙。", key: "b", file: "/s/b.wav", cached: false },
  ] }];
  const saved = [];
  let n = 0;
  await assert.rejects(synthesizeSentences(todo, {
    synth: async () => { if (++n === 2) throw new Error("額度用完"); return silence(1); },
    load: async () => assert.fail("沒有快取"),
    saveSentence: async (x) => saved.push(x.text),
    savePage: async () => assert.fail("沒合成完不存頁"),
  }), /額度用完/);
  assert.deepEqual(saved, ["甲。"]);
});

test("attachNarration：頁音檔旁邊有句界（narrate.mjs 逐句合成時寫的）就照它排字幕；沒有就照字數比例", async () => {
  const narration = "第一句。第二句比較長一點。";
  const dir = await folder([[narration, 4.25]], AZURE);
  const scene = () => ({ shot: "slide-title", heading: "a", narration });
  const board = { tts: "azure", scenes: [scene()] };
  await attachNarration(board, dir);
  const proportional = board.scenes[0].subs;
  await writeFile(path.join(dir, "narration", cacheKey(AZURE, narration) + ".json"), JSON.stringify({ sentences: [{ at: 0, end: 3 }, { at: 3.25, end: 4.25 }] }));
  const timed = { tts: "azure", scenes: [scene()] };
  await attachNarration(timed, dir);
  assert.deepEqual(timed.scenes[0].subs.map((x) => x.at), [PAD.before, PAD.before + 3.25]);
  assert.notDeepEqual(timed.scenes[0].subs, proportional);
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
  // 逐句合成寫的句界（沒有的本機舊頁會當成還沒合成）
  await writeFile(path.join(dir, "narration", cacheKey(local, "第一頁。") + ".json"), JSON.stringify({ sentences: [{ at: 0, end: 2 }] }));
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

test("逐句合成之前合成的舊頁（有音檔、沒有句界）：本機當成還沒合成（不用錢，自動逐句重做）；Azure 照舊能用，提醒字幕照字數估", async () => {
  const narration = "第一句。第二句。";
  const page = () => ({ shot: "slide-title", heading: "a", narration });

  const local = await folder([[narration, 2]], LOCAL);
  assert.equal(narrationJobs({ scenes: [page()] }, local, LOCAL)[0].cached, false);
  const localBoard = { tts: "local", scenes: [page()] };
  assert.equal((await attachNarration(localBoard, local)).missing.length, 1, "算圖前要先重跑 narrate.mjs");

  const azure = await folder([[narration, 2]], AZURE);
  assert.equal(narrationJobs({ scenes: [page()] }, azure, AZURE)[0].cached, true, "不會突然要重付");
  const out = await attachNarration({ tts: "azure", scenes: [page()] }, azure);
  assert.equal(out.missing.length, 0);
  assert.match(out.warnings.map((w) => w.message).join("\n"), /第 1 幕.*逐句合成之前合成的.*字幕照字數估.*刪掉 narration\/.*重新合成/);

  await writeFile(path.join(azure, "narration", cacheKey(AZURE, narration) + ".json"), JSON.stringify({ sentences: [{ at: 0, end: 1 }, { at: 1.25, end: 2 }] }));
  assert.equal((await attachNarration({ tts: "azure", scenes: [page()] }, azure)).warnings.length, 0, "有句界就不提醒");
});
