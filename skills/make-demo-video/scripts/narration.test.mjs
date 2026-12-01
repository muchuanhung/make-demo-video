// narration.mjs 的測試：旁白長度 → 頁長、條列與字幕的時間（照字數比例估）。
import { test } from "node:test";
import assert from "node:assert/strict";

import { PAD, planSlide, splitSubs } from "./narration.mjs";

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
async function folder(clips) {
  const dir = await mkdtemp(path.join(tmpdir(), "narr-"));
  await mkdir(path.join(dir, "narration"));
  await writeFile(path.join(dir, "narration", "index.json"), JSON.stringify({ voice: VOICE }));
  for (const [text, seconds] of clips) {
    await writeFile(path.join(dir, "narration", cacheKey(VOICE, text) + ".wav"), wav(Buffer.alloc(Math.round(seconds * 24000) * 2), 24000));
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
  assert.deepEqual(await attachNarration({ scenes: [{ shot: "hook", heading: "a" }] }, empty), { problems: [], missing: [], clips: [] });
});

import { narrationJobs, dryRunReport } from "./narration.mjs";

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

test("dryRunReport：說要合成幾頁、多少字、大約多少錢、送到哪一家，免費額度的提醒", () => {
  const voice = { provider: "gemini", model: "gemini-3.8-flash-tts", voice: "Kore", style: "" };
  const text = dryRunReport([
    { rows: [0], text: "一二三四五六", cached: true },
    { rows: [1], text: "一二三四五六七八九十一二", cached: false },
  ], voice);
  assert.match(text, /Gemini（gemini-3\.8-flash-tts，聲音 Kore）/);
  assert.match(text, /要合成 1 段（另外 1 段已經合成過）/);
  assert.match(text, /12 個字，約 2 秒/);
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
