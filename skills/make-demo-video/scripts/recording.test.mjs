import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  geminiTranscribeRequest,
  glossaryOf,
  pickTranscriber,
  cutNote,
  transcribeCost,
  transcribePrompt,
  transcribeReport,
  transcriptMarkdown,
  transcriptText,
} from "./recording.mjs";
import { glossaryProblems } from "./narration.mjs";
import { wav } from "./tts.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("詞彙表：分鏡表的 glossary 與 --glossary 合在一起，去掉重複與空白；破音字詞典的原文多半是一般詞，不算", () => {
  const board = { glossary: ["Stripe", " LINE Pay "], pronounce: { 重新: "蟲新", Stripe: "史賽普" } };
  assert.deepEqual(glossaryOf(board, ["王小明", "", "Stripe"]), ["Stripe", "LINE Pay", "王小明"]);
  assert.deepEqual(glossaryOf({}, []), []);
});

test("詞彙表格式：要是字串陣列，不對時說怎麼寫", () => {
  assert.deepEqual(glossaryProblems({}), []);
  assert.deepEqual(glossaryProblems({ glossary: ["Stripe"] }), []);
  for (const glossary of ["Stripe", ["Stripe", ""], [3], { Stripe: true }]) {
    assert.match(glossaryProblems({ glossary })[0], /字串陣列/);
  }
});

test("用哪一種轉：有金鑰預設 Gemini、沒有用本機；指定 Gemini 沒金鑰時說怎麼辦", () => {
  assert.equal(pickTranscriber({ GEMINI_API_KEY: "k" }), "gemini");
  assert.equal(pickTranscriber({}), "local");
  assert.equal(pickTranscriber({ GEMINI_API_KEY: "k" }, "local"), "local", "不想把錄音送出去時可以指定本機");
  assert.throws(() => pickTranscriber({}, "gemini"), /GEMINI_API_KEY.*--provider local/s);
  assert.throws(() => pickTranscriber({}, "whisper"), /gemini 或 local/);
});

test("Gemini 的請求：提示裡有詞彙表，音檔放 base64，金鑰只在標頭", () => {
  const audio = Buffer.from("OggS fake");
  const { url, init } = geminiTranscribeRequest({ model: "gemini-3.8-flash", audio, mime: "audio/ogg", glossary: ["Stripe", "王小明"], key: "secret" });
  assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
  assert.equal(init.headers["x-goog-api-key"], "secret");
  assert.ok(!url.includes("secret") && !init.body.includes("secret"));
  const [prompt, data] = JSON.parse(init.body).contents[0].parts;
  assert.match(prompt.text, /繁體中文/);
  assert.match(prompt.text, /Stripe、王小明/);
  assert.deepEqual(data.inline_data, { mime_type: "audio/ogg", data: audio.toString("base64") });
  assert.doesNotMatch(transcribePrompt([]), /人名、產品名/, "沒有詞彙表時不提");
});

test("Gemini 的回應：接起所有文字；被擋下或沒有字時說原因", () => {
  assert.deepEqual(transcriptText({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "本週完成" }, { text: "三件事。\n" }] } }] }), { text: "本週完成三件事。", cut: null });
  // 只轉了前半段就停：照樣回傳，標出原因
  assert.deepEqual(transcriptText({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "本週完成" }] } }] }), { text: "本週完成", cut: "MAX_TOKENS" });
  assert.throws(() => transcriptText({ promptFeedback: { blockReason: "SAFETY" } }), /SAFETY/);
  assert.throws(() => transcriptText({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [] } }] }), /MAX_TOKENS.*--provider local/s);
});

test("報價：Gemini 說多少錢、送到 Google；本機說不用錢、不送出去", () => {
  assert.ok(transcribeCost(300) > 0 && transcribeCost(300) < 0.05, "5 分鐘不到 5 美分");
  const gemini = transcribeReport({ provider: "gemini", model: "gemini-3.8-flash", seconds: 192, file: "週報.m4a", glossary: [] });
  assert.match(gemini, /週報\.m4a（3 分 12 秒）/);
  assert.match(gemini, /US\$0\.0\d\d/);
  assert.match(gemini, /送到 Google/);
  assert.match(gemini, /--glossary/, "沒有詞彙表時提醒可以給");
  const local = transcribeReport({ provider: "local", model: "x", seconds: 40, file: "a.wav", glossary: ["Stripe"] });
  assert.match(local, /不用錢、錄音不會送出去/);
  assert.match(local, /詞彙表：Stripe/);
  assert.doesNotMatch(local, /US\$/);
});

test("逐字稿：本機的每段前面標時間，Gemini 的照原文", () => {
  const local = transcriptMarkdown({ file: "a.m4a", seconds: 75, provider: "local", model: "x", glossary: [], segments: [{ at: 0.04, end: 21, text: "本周完成三件事。" }, { at: 61.2, end: 70, text: "剩下两项。" }] });
  assert.match(local, /\[00:00\] 本周完成三件事。\n\n\[01:01\] 剩下两项。/);
  assert.match(local, /1 分 15 秒/);
  assert.match(local, /簡體字/);
  const gemini = transcriptMarkdown({ file: "a.m4a", seconds: 20, provider: "gemini", model: "gemini-3.8-flash", glossary: ["Stripe"], text: "本週完成三件事。" });
  assert.match(gemini, /Gemini（gemini-3.8-flash）/);
  assert.match(gemini, /詞彙表：Stripe/);
  assert.match(gemini, /\n本週完成三件事。\n/);
  const cut = transcriptMarkdown({ file: "a.m4a", seconds: 20, provider: "gemini", model: "m", glossary: [], text: "本週完成", cut: "MAX_TOKENS" });
  assert.match(cut, /本週完成\n\n（Gemini 轉到這裡就停了：MAX_TOKENS，後面的錄音沒有轉到；把錄音切短再轉/);
  assert.doesNotMatch(cutNote("SAFETY"), /切短/, "被擋下時切短沒用");
});

test("transcribe.mjs：--dry-run 只報價不送出；本機還沒裝時說怎麼裝；錄音太短擋下", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "transcribe-"));
  const rec = path.join(dir, "週報.wav");
  const tone = Buffer.alloc(16000 * 2 * 3); // 3 秒
  for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i * 2);
  await writeFile(rec, wav(tone, 16000));
  await writeFile(path.join(dir, "storyboard.json"), JSON.stringify({ glossary: ["Stripe"], pronounce: { 重新: "蟲新" } }));
  const run = (args, env) =>
    spawnSync(process.execPath, [path.join(here, "transcribe.mjs"), "--audio", rec, "--out", path.join(dir, "out"), ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir, MDV_WORD_TIMING_DIR: path.join(dir, "none"), ...env },
    });

  const gemini = run(["--dry-run", "--storyboard", path.join(dir, "storyboard.json"), "--glossary", "王小明、LINE Pay"], { GEMINI_API_KEY: "k" });
  assert.equal(gemini.status, 0, gemini.stderr);
  assert.match(gemini.stdout, /週報\.wav（3 秒）/);
  assert.match(gemini.stdout, /Gemini/);
  assert.match(gemini.stdout, /詞彙表：Stripe、王小明、LINE Pay/);

  const local = run(["--dry-run"], {});
  assert.equal(local.status, 2, "本機還沒裝：停下來，等問過使用者再裝");
  assert.match(local.stdout, /本機（SenseVoice）/);
  assert.match(local.stdout, /word-timing\.mjs --install/);

  await writeFile(path.join(dir, "short.wav"), wav(Buffer.alloc(3200), 16000));
  const short = spawnSync(process.execPath, [path.join(here, "transcribe.mjs"), "--audio", path.join(dir, "short.wav"), "--out", dir, "--dry-run"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir } });
  assert.equal(short.status, 1);
  assert.match(short.stderr, /錄音太短/);

  const missing = run(["--provider", "gemini", "--dry-run"], {});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /GEMINI_API_KEY/);
});
