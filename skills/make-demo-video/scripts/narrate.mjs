#!/usr/bin/env node
// 口述簡報的旁白：把分鏡表裡每一頁的 narration 合成成音檔，存在分鏡表旁邊的 narration/。
// 已經合成過的（同樣的字、同樣的聲音）不重新合成，也不重新付費。
// 用法：GEMINI_API_KEY=… node narrate.mjs --storyboard <storyboard.json> [--dry-run]
//   --dry-run 只印出要合成幾段、多少字、大約多少錢、送到哪一家，不呼叫 API。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "./lib.mjs";
import { dryRunReport, narrationJobs } from "./narration.mjs";
import { pickVoice, synthesize } from "./tts.mjs";

async function main() {
  const args = parseArgs(process.argv.slice(2), ["dry-run"]);
  if (!args.storyboard) {
    console.error("用法：GEMINI_API_KEY=… node narrate.mjs --storyboard <storyboard.json> [--dry-run]");
    process.exit(2);
  }
  const file = path.resolve(args.storyboard);
  const dir = path.dirname(file);
  const board = JSON.parse(await readFile(file, "utf8"));

  let voice;
  try {
    voice = pickVoice(process.env);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const jobs = narrationJobs(board, dir, voice);
  if (!jobs.length) {
    console.error("分鏡表裡沒有要念的旁白（slide-title、slide-points 幕的 narration）。");
    process.exit(1);
  }
  console.log(dryRunReport(jobs, voice));
  if (args["dry-run"]) return;

  const started = Date.now();
  await mkdir(path.join(dir, "narration"), { recursive: true });
  // 先寫聲音設定：loadStoryboard 照它找每一頁的音檔
  await writeFile(path.join(dir, "narration", "index.json"), JSON.stringify({ voice }, null, 2) + "\n");
  const todo = jobs.filter((j) => !j.cached);
  for (const [n, job] of todo.entries()) {
    const audio = await synthesize(voice, job.text, { log: (m) => console.log(m) });
    await writeFile(job.file, audio);
    console.log(`✔ ${n + 1}/${todo.length} 第 ${job.rows.map((r) => r + 1).join("、")} 幕 → narration/${path.basename(job.file)}`);
  }
  console.log(`旁白合成完成：${todo.length} 段，花了 ${Math.round((Date.now() - started) / 1000)} 秒。接著跑 check.mjs 看時間，再 render.mjs 算圖。`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
