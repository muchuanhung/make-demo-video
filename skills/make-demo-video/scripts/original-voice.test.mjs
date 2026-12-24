// 保留原音：切句、剪音檔的計算都用假的聲音測，不用模型；narrate.mjs 用真的 ffmpeg 剪一次。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileId, readRanges } from "./audio-file.mjs";
import { clipsProblem, gainFor, joinParts, loadRecording, rangesOf, recordingData, secondsOf, splitClips } from "./original-voice.mjs";
import { attachNarration, originalJobs, voiceProblems } from "./narration.mjs";
import { transcriptMarkdown } from "./recording.mjs";
import { readWav, toPcm, wav } from "./tts.mjs";
import { compareSaid } from "./word-timing/align.mjs";

const here = import.meta.dirname;
const RATE = 16000;
/** 假的說話聲：talk 是有聲音的 [起, 訖] 秒，hum 是一直都在的底噪音量。 */
function voice(seconds, talk, { hum = 0, loud = 0.3 } = {}) {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) {
    const on = talk.some(([a, b]) => i / RATE >= a && i / RATE < b);
    out[i] = (on ? loud * Math.sin(i / 5) : 0) + hum * Math.sin(i / 3);
  }
  return out;
}
const near = (a, b, d = 0.03) => assert.ok(Math.abs(a - b) <= d, `${a} 應該接近 ${b}`);
const tok = (list) => list.map(([text, at]) => ({ text, at }));

test("切句：有標點而且真的停了才切；標點後沒停、字裡的短閉氣不切；沒標點但停很久也切", () => {
  const samples = voice(6, [[0.1, 0.5], [0.56, 1], [1.3, 2.4], [3, 4], [4.6, 5.5]]);
  const clips = splitClips(
    tok([["大", 0.05], ["家", 0.5], ["好", 0.7], ["，", 0.98], ["第", 1.24], ["一", 1.6], ["，", 1.75], ["件", 1.8], ["改", 2.94], ["版", 3.5], ["。", 4.1], ["完", 4.55], ["。", 5.6]]),
    samples,
    RATE,
  );
  assert.deepEqual(clips.map((c) => [c.n, c.text]), [[1, "大家好，"], [2, "第一，件"], [3, "改版。"], [4, "完。"]]);
  near(clips[0].end, 1);
  near(clips[1].at, 1.3);
  near(clips[2].end, 4);
  near(clips[3].end, 5.5);
});

test("切句：有底噪的錄音照自己的底噪算停頓；整段都沒字回傳空的", () => {
  const samples = voice(3, [[0.1, 1], [1.5, 2.8]], { hum: 0.02, loud: 0.15 });
  assert.equal(splitClips(tok([["好", 0.1], ["，", 0.9], ["對", 1.45], ["。", 2.8]]), samples, RATE).length, 2);
  assert.deepEqual(splitClips([], samples, RATE), []);
});

const REC = { id: "r", file: "a.wav", audio: "x", seconds: 12, gain: 1, clips: [
  { n: 1, at: 0.1, end: 1, text: "一" },
  { n: 2, at: 1.3, end: 2, text: "二" },
  { n: 3, at: 4, end: 5, text: "三" },
  { n: 4, at: 5.2, end: 6, text: "四" },
] };

test("剪哪幾段：相連又停得不久的連著剪；停太久、跳著選、調過順序的分開剪，不會剪到隔壁那一句", () => {
  assert.deepEqual(rangesOf([1, 2], REC), [{ from: 0.05, to: 2.2, pause: 0 }]);
  assert.deepEqual(rangesOf([2, 3], REC), [{ from: 1.15, to: 2.2, pause: 0 }, { from: 3.8, to: 5.1, pause: 0 }], "中間停 2 秒：縮短成前後各 0.2 秒");
  const swapped = rangesOf([4, 1], REC);
  assert.deepEqual(swapped.map((r) => [r.from, r.to]), [[5.1, 6.2], [0.05, 1.15]]);
  assert.equal(rangesOf([1, 3], REC)[1].pause, 0);
  assert.equal(rangesOf([3, 1], REC)[1].pause, 0.1, "留下的環境聲不夠 0.25 秒，補到 0.25");
  assert.equal(secondsOf(rangesOf([3, 1], REC)), 2.5);
});

test("接起來：長度等於各段加停頓，接點從零開始（沒有爆音），照整段錄音的音量倍數放大", () => {
  const ranges = [{ from: 0, to: 0.5, pause: 0 }, { from: 1, to: 1.5, pause: 0.1 }];
  const part = new Float32Array(RATE / 2).fill(0.2);
  const out = joinParts([part, part], ranges, RATE, 2);
  assert.equal(out.length, RATE * 1.1);
  assert.ok(Math.abs(out[0]) < 0.01 && Math.abs(out[RATE / 2 - 1]) < 0.01 && out[RATE * 0.55] === 0);
  near(out[RATE / 4], 0.4, 1e-6);
});

test("音量：小聲的放大、大聲的縮小，不會破音，最多 8 倍；全靜音不動", () => {
  assert.ok(gainFor(voice(2, [[0.2, 1.5]], { loud: 0.05 }), RATE) > 2);
  assert.ok(gainFor(voice(2, [[0.2, 1.5]], { loud: 0.9 }), RATE) < 0.5);
  assert.equal(gainFor(voice(2, [[0.2, 1.5]], { loud: 0.001 }), RATE), 8);
  assert.equal(gainFor(new Float32Array(RATE), RATE), 1);
});

test("clips 寫錯：沒寫、編號不存在、重複都說得出來", () => {
  assert.match(clipsProblem(undefined, REC), /少了 clips/);
  assert.match(clipsProblem([1, 9], REC), /9 不在錄音裡（編號是 1–4/);
  assert.match(clipsProblem([1, 1], REC), /重複/);
  assert.equal(clipsProblem([3, 1], REC), null);
});

test("字幕對錄音：認錯一兩個字、數字寫法不同、少寫贅字不提醒；加話、漏一整句才提醒", () => {
  const words = (s) => ({ tokens: [...s], timestamps: [...s].map((_, i) => i * 0.2), variants: { 单: "單", 张: "張" } });
  const heard = words("嗯收到三十二张单比上周少了一半主要是退款流成改了");
  assert.deepEqual(compareSaid("收到 32 張單，比上周少了一半，主要是退款流程改了。", heard), { extra: [], missing: [] });
  assert.deepEqual(compareSaid("收到 32 張單，比上周少了一半，主要是退款流程改了，客戶非常滿意。", heard).extra, ["客戶非常滿意"]);
  assert.deepEqual(compareSaid("收到 32 張單，主要是退款流程改了。", heard).missing, ["比上周少了一半"]);
});

test("逐字稿：保留原音時每句前面有編號", () => {
  const md = transcriptMarkdown({ file: "a.m4a", seconds: 12, provider: "local", model: "x", glossary: [], segments: REC.clips });
  assert.match(md, /\[1｜00:00\] 一\n\n\[2｜00:01\] 二/);
});

test("保留原音不檢查合成的聲音名字；tts 寫錯時會提到 recording", () => {
  assert.deepEqual(voiceProblems({ tts: "recording", voice: "Kore" }, "gemini"), []);
  assert.match(voiceProblems({ tts: "original" }, "gemini")[0], /recording/);
});

/** 一個輸出資料夾：錄音放在外面，裡面有 recording.json 與兩頁的分鏡表。 */
async function project() {
  const root = await mkdtemp(path.join(tmpdir(), "original-"));
  const out = path.join(root, "out");
  const run = (args, script = "narrate.mjs") =>
    spawnSync(process.execPath, [path.join(here, script), "--storyboard", path.join(out, "storyboard.json"), ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: root, MDV_WORD_TIMING_DIR: path.join(root, "none") },
    });
  const audio = path.join(root, "週報.wav");
  await writeFile(audio, wav(toPcm(voice(12, REC.clips.map((c) => [c.at, c.end]))), RATE));
  const board = { cut: "narrated-slides", tts: "recording", scenes: [
    { shot: "slide-title", heading: "開場", narration: "一二", clips: [1, 2] },
    { shot: "slide-points", heading: "重點", items: ["四", "三"], narration: "四三", clips: [4, 3] },
  ] };
  await mkdir(out);
  const save = (b) => writeFile(path.join(out, "storyboard.json"), JSON.stringify(b));
  await save(board);
  await writeFile(path.join(out, "recording.json"), JSON.stringify(recordingData({ ...REC, file: "../週報.wav", audio: await fileId(audio) })));
  return { out, audio, board, save, run };
}

test("只解錄音裡要的幾段：位置對得上，超過結尾的補靜音", async () => {
  const { audio } = await project();
  const [a, b] = await readRanges(audio, RATE, [{ from: 0.5, to: 1.5 }, { from: 11.5, to: 12.5 }]);
  assert.equal(a.length, RATE);
  assert.ok(Math.max(...a.subarray(0, 7000)) > 0.25 && Math.max(...a.subarray(8200, 12000)) < 0.01, "1 秒的地方說完，之後安靜");
  assert.equal(b.length, RATE);
});

test("narrate.mjs：--dry-run 不剪、說不用錢；剪完只改字幕不重剪，改 clips 只剪那一頁；還沒剪時長度已經是準的", async () => {
  const p = await project();
  const dry = p.run(["--dry-run", "--json"]);
  assert.equal(dry.status, 0, dry.stderr);
  const said = JSON.parse(dry.stdout);
  assert.deepEqual([said.pending, said.provider, said.voice], [2, "recording", null]);
  assert.match(said.report, /不用錢，錄音不會送出去/);
  assert.equal(existsSync(path.join(p.out, "narration")), false);
  const before = structuredClone(p.board);
  assert.equal((await attachNarration(before, p.out)).missing.length, 2);

  const cut = p.run([]);
  assert.equal(cut.status, 0, cut.stderr);
  assert.match(cut.stdout, /旁白合成完成：從錄音剪了 2 頁/);
  const after = structuredClone(p.board);
  const plan = await attachNarration(after, p.out);
  assert.deepEqual([plan.problems, plan.missing, plan.clips.length], [[], [], 2]);
  after.scenes.forEach((s, i) => near(s.seconds, before.scenes[i].seconds, 0.002));
  const audio = readWav(await readFile(plan.clips[0].file));
  near(audio.seconds, 2.15);

  await p.save({ ...p.board, scenes: [{ ...p.board.scenes[0], narration: "一、二。" }, { ...p.board.scenes[1], clips: [4] }] });
  assert.match(p.run([]).stdout, /從錄音剪了 1 頁/);
  assert.equal((await readdir(path.join(p.out, "narration"))).filter((f) => f.endsWith(".wav")).length, 3);
});

test("擋下來：沒切過句子、錄音搬走或換過內容、面板估價時是別家、clips 寫錯", async () => {
  const p = await project();
  assert.match(p.run(["--provider", "gemini"]).stderr, /已經改成保留原音/);
  await p.save({ ...p.board, scenes: [{ ...p.board.scenes[0], clips: [7] }] });
  assert.match(p.run([]).stderr, /第 1 幕（slide-title）：clips 的 7 不在錄音裡/);
  assert.match(p.run([], "check.mjs").stderr, /clips 的 7 不在錄音裡/);
  await p.save(p.board);
  await writeFile(p.audio, wav(toPcm(voice(12, [[1, 2]])), RATE));
  assert.match(p.run([]).stderr, /跟切句子時的內容不一樣/);
  await rename(p.audio, p.audio + ".bak");
  assert.match(p.run([]).stderr, /找不到錄音檔/);
  await rm(path.join(p.out, "recording.json"));
  assert.match((await loadRecording(p.out)).problem, /transcribe\.mjs --keep-voice/);
  assert.match(p.run([], "check.mjs").stderr, /沒有 recording\.json/);
});

test("從保留原音改回合成：不會拿錄音剪的音檔當合成好的，每一頁都算還沒合成", async () => {
  const p = await project();
  assert.equal(p.run([]).status, 0);
  const board = structuredClone({ ...p.board, tts: "local" });
  const plan = await attachNarration(board, p.out);
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.missing.length, 2);
  const untold = structuredClone(p.board);
  delete untold.tts;
  assert.equal((await attachNarration(untold, p.out)).missing.length, 2);
});

test("換了錄音：指紋不同，舊的音檔不會被當成剪好了", () => {
  const a = recordingData(REC), b = recordingData({ ...REC, audio: "y" });
  assert.notEqual(a.id, b.id);
  const board = { scenes: [{ shot: "slide-title", clips: [1] }] };
  assert.notEqual(originalJobs(board, "/x", a)[0].key, originalJobs(board, "/x", b)[0].key);
});
