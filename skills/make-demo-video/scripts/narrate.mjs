#!/usr/bin/env node
// 口述簡報的旁白：把分鏡表裡每一頁的 narration 合成成音檔，存在分鏡表旁邊的 narration/。
// 預設整份一次合成：每一頁都合成過（同樣的字、同樣的聲音）就不呼叫 API；有一頁改過就整份重新合成。
// 供應商與聲音照分鏡表最上層的 tts、voice（面板上選的）；預設 Gemini 的 Kore。各家的金鑰看 cuts/narrated-slides/cut.md。
// 用法：GEMINI_API_KEY=… node narrate.mjs --storyboard <storyboard.json> [--dry-run] [--per-page] [--json]
//   --dry-run 只印出要合成幾段、多少字、大約多少錢、送到哪一家，不呼叫 API。
//   --per-page 每頁各自合成（整份合成切不出每一頁時才用），只合成還沒合成的頁。Azure 整份超過約 9 分鐘時不用加也會每頁合成。
//   --json 說明改印成一行 { pending, report }（面板讀的；pending 是要合成幾段）。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "./lib.mjs";
import { deckTodo, dryRunReport, dryRunSummary, narrationJobs, perPageFor, pronounceProblems, splitDeck, spoken, voiceProblems } from "./narration.mjs";
import { pickVoice, readWav, synthesize, toPcm, wav } from "./tts.mjs";

async function main() {
  const args = parseArgs(process.argv.slice(2), ["dry-run", "per-page", "json"]);
  const asked = Boolean(args["per-page"]);
  if (!args.storyboard) {
    console.error("用法：GEMINI_API_KEY=… node narrate.mjs --storyboard <storyboard.json> [--dry-run] [--per-page] [--json]");
    process.exit(2);
  }
  const file = path.resolve(args.storyboard);
  const dir = path.dirname(file);
  const board = JSON.parse(await readFile(file, "utf8"));
  // 詞典寫錯時改寫出來的字不對（念法空白會把原文刪掉），合成了也要重付一次
  // 聲音名字寫錯也一樣：報價的聲音跟實際合成的對不上
  const problems = [...pronounceProblems(board).problems, ...voiceProblems(board)];
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }

  let voice;
  try {
    voice = pickVoice(process.env, board);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const jobs = narrationJobs(board, dir, voice);
  if (!jobs.length) {
    console.error("分鏡表裡沒有要念的旁白（slide-title、slide-points 幕的 narration）。");
    process.exit(1);
  }
  console.log(args.json ? JSON.stringify(dryRunSummary(jobs, voice, { perPage: asked })) : dryRunReport(jobs, voice, { perPage: asked }));
  if (args["dry-run"]) return;

  const started = Date.now();
  await mkdir(path.join(dir, "narration"), { recursive: true });
  // 先寫聲音設定：loadStoryboard 照它找每一頁的音檔
  await writeFile(path.join(dir, "narration", "index.json"), JSON.stringify({ voice }, null, 2) + "\n");
  const perPage = perPageFor(jobs, voice, asked);
  const todo = deckTodo(jobs, { perPage });
  let n = 0;
  await synthesizePages(todo, {
    perPage,
    synth: (text) => synthesize(voice, text, { log: (m) => console.log(m) }),
    save: async (job, audio) => {
      await writeFile(job.file, audio);
      console.log(`✔ ${++n}/${todo.length} 第 ${job.rows.map((r) => r + 1).join("、")} 幕 → narration/${path.basename(job.file)}`);
    },
  });
  // 面板（hooks/register.tsx）認「旁白合成完成」這幾個字判斷合成好了，改措辭要一起改
  console.log(`旁白合成完成：${todo.length} 段，花了 ${Math.round((Date.now() - started) / 1000)} 秒。接著跑 check.mjs 看時間，再 render.mjs 算圖。`);
}

/**
 * 預設整份一次合成、再照停頓切回每一頁（原因見 narration.mjs 的 deckTodo）。
 * 切不出來就丟錯停下：那一次已經付費，自動改逐頁會付到報價的兩倍，要不要逐頁由使用者決定（--per-page）。
 * perPage 時每頁各自合成，合成一頁存一頁，中途失敗時已存的頁下次不重付。
 */
export async function synthesizePages(todo, { synth, save, perPage = false }) {
  if (perPage || todo.length === 1) {
    for (const job of todo) await save(job, await synth(job.text));
    return;
  }
  const audio = readWav(await synth(todo.map((j) => j.text).join("\n\n")));
  const pages = splitDeck(audio.samples, audio.rate, todo.map((j) => spoken(j.text)));
  if (!pages) {
    throw new Error(
      "整份合成的音檔切不出每一頁（頁與頁之間的停頓不夠清楚），沒有寫出音檔；這次呼叫的費用已經付了。" +
        "可以再跑一次（費用跟這次一樣，可能就切得出來），或加 --per-page 改成每頁各自合成（各頁的聲音可能不太一致，先用 --dry-run --per-page 看費用）。",
    );
  }
  for (const [n, job] of todo.entries()) await save(job, wav(toPcm(audio.samples.subarray(...pages[n])), audio.rate));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
