#!/usr/bin/env node
// 口述簡報的旁白：把分鏡表裡每一頁的 narration 合成成音檔，存在分鏡表旁邊的 narration/。
// 同樣的字、同樣的聲音合成過就不再合成。Gemini、Fish Audio 整份一次合成（有一頁改過就整份重新合成）；本機與 Azure 一句一句合成，改一句只重新合成那一句。
// 合成完對每一頁做一次語音轉文字，存逐字時間（word-timing/，裝了才做，本機跑、不用錢）；已經合成過的頁只補逐字時間。
// 分鏡表的 tts 是 recording 時不合成：從使用者的錄音剪出每一頁（保留原音，見 original-voice.mjs）。
// 供應商與聲音照分鏡表最上層的 tts、voice（面板上選的）；沒寫 tts 時有 GEMINI_API_KEY 用 Gemini，沒有用本機。各家的金鑰看 cuts/narrated-slides/cut.md。
// 用法：GEMINI_API_KEY=… node narrate.mjs --storyboard <storyboard.json> [--dry-run] [--per-page] [--json]
//   --dry-run 只印出要合成幾段、多少字、大約多少錢、送到哪一家，不呼叫 API。
//   --per-page 每頁各自合成（整份合成切不出每一頁時才用），只合成還沒合成的頁。本機與 Azure 本來就一句一句合成，加了也一樣。
//   --json 說明改印成一行 { pending, report, provider, voice }（面板讀的；pending 是要合成幾段）。停下來時也先印 { provider, voice, install }，面板照它標出用哪一家；
//   install 是 { mb, diskMb }（要下載幾 MB、裝好後佔幾 MB），只在本機語音還沒裝時有。
//   --provider 面板估價時用的那一家；這次挑到的不同（例如面板沒有金鑰、Claude 的 shell 有）就停下來，不合成。
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "./lib.mjs";
import { localTtsStatus } from "./local-tts/assets.mjs";
import { MODEL, installHint as wordTimingHint, wordTimingStatus } from "./word-timing/assets.mjs";
import { audioId, dryRunReport, dryRunSummary, joinSentences, modeFor, narrationJobs, originalJobs, pronounceProblems, splitDeck, spoken, timingFile, todoFor, voiceProblems } from "./narration.mjs";
import { readRanges, fileId } from "./audio-file.mjs";
import { ORIGINAL, isOriginal, joinParts, loadRecording, originalVoice, secondsOf } from "./original-voice.mjs";
import { SAMPLE_RATE } from "./mixdown.mjs";
import { PROVIDERS, defaultProvider, pickVoice, readWav, resolveVoice, synthesize, toPcm, wav } from "./tts.mjs";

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
  if (isOriginal(board)) return cutOriginal(board, dir, args);
  const chosen = resolveVoice(process.env, board);
  // 停下來時面板照 stdout 這行標出用的是哪一家（例如沒有金鑰、本機語音還沒裝），再顯示 stderr 的說明
  const stop = (message) => {
    if (args.json) {
      const local = chosen.provider === "local" ? localTtsStatus(process.env) : null;
      const install = local && !local.ready ? { mb: local.mb, diskMb: local.diskMb } : undefined;
      console.log(JSON.stringify({ provider: chosen.provider, voice: chosen.voice, install }));
    }
    console.error(message);
    process.exit(1);
  };
  // 詞典寫錯時改寫出來的字不對（念法空白會把原文刪掉），合成了也要重付一次
  // 聲音名字寫錯也一樣：報價的聲音跟實際合成的對不上
  const problems = [...pronounceProblems(board).problems, ...voiceProblems(board, defaultProvider(process.env))];
  if (problems.length) stop(problems.join("\n"));
  if (args.provider && args.provider !== chosen.provider) {
    const label = (id) => PROVIDERS[id]?.label ?? id;
    stop(`面板估價時用的是${label(args.provider)}，這次會用 ${label(chosen.provider)}（合成時的環境變數跟面板不同，例如這個 shell 有 GEMINI_API_KEY）：沒有合成。請使用者在面板上重新估價，或在分鏡表寫 tts 指定要哪一家。`);
  }

  let voice;
  try {
    voice = pickVoice(process.env, board);
  } catch (err) {
    stop(err.message);
  }
  const jobs = narrationJobs(board, dir, voice);
  if (!jobs.length) {
    console.error("分鏡表裡沒有要念的旁白（slide- 開頭的幕的 narration）。");
    process.exit(1);
  }
  console.log(args.json ? JSON.stringify(dryRunSummary(jobs, voice, { perPage: asked })) : dryRunReport(jobs, voice, { perPage: asked }));
  if (args["dry-run"]) return;

  const started = Date.now();
  await mkdir(path.join(dir, "narration", "sentences"), { recursive: true });
  // 先寫聲音設定：loadStoryboard 照它找每一頁的音檔
  await writeFile(path.join(dir, "narration", "index.json"), JSON.stringify({ voice }, null, 2) + "\n");
  const mode = modeFor(voice, asked);
  const todo = todoFor(jobs, mode);
  const synth = (text) => synthesize(voice, text, { log: (m) => console.log(m) });
  let n = 0;
  const saved = async (job, audio) => {
    await writeFile(job.file, audio);
    console.log(`✔ ${++n}/${todo.length} 第 ${job.rows.map((r) => r + 1).join("、")} 幕 → narration/${path.basename(job.file)}`);
  };
  if (mode === "sentence") {
    await synthesizeSentences(todo, {
      synth,
      load: (f) => readFile(f),
      saveSentence: (sentence, audio) => writeFile(sentence.file, audio),
      savePage: async (job, audio, timing) => {
        await writeFile(timingFile(job.file), JSON.stringify(timing) + "\n");
        await saved(job, audio);
      },
    });
  } else {
    await synthesizePages(todo, { perPage: mode === "page", synth, save: saved });
  }
  await timeWords(jobs);
  // 面板（hooks/register.tsx）認「旁白合成完成」這幾個字判斷合成好了，改措辭要一起改
  console.log(`旁白合成完成：${todo.length} 段，花了 ${Math.round((Date.now() - started) / 1000)} 秒。接著跑 check.mjs 看時間，再 render.mjs 算圖。`);
}

/** 每一頁的音檔補上逐字時間（合成的、從錄音剪的都一樣）。 */
const timeWords = (jobs) =>
  addWordTiming(jobs, {
    status: () => wordTimingStatus(process.env),
    // 用到才載入：sherpa-onnx-node 是裝在快取資料夾的原生套件
    recognizer: async () => (await import("./word-timing/recognize.mjs")).loadRecognizer(process.env),
    load: (f) => readFile(f),
    readTiming: async (job) => (existsSync(timingFile(job.file)) ? JSON.parse(await readFile(timingFile(job.file), "utf8")) : {}),
    writeTiming: (job, timing) => writeFile(timingFile(job.file), JSON.stringify(timing) + "\n"),
    log: (m) => console.log(m),
  });

/** 保留原音（分鏡表的 tts 是 recording）：照每一頁的 clips 從使用者的錄音剪出音檔，不合成、不用錢、不送出去。 */
async function cutOriginal(board, dir, args) {
  const { recording, problem } = await loadRecording(dir);
  if (problem) throw new Error(problem);
  if (args.provider && args.provider !== ORIGINAL) throw new Error("分鏡表已經改成保留原音（tts 是 recording），跟面板估價時不同：沒有動音檔。請使用者在面板上重新看過旁白那一段。");
  const jobs = originalJobs(board, dir, recording);
  if (!jobs.length) throw new Error("分鏡表裡沒有要念的旁白（slide- 開頭的幕）。");
  const todo = jobs.filter((j) => !j.cached);
  const seconds = Math.round(jobs.reduce((n, j) => n + secondsOf(j.ranges), 0));
  const report = `旁白：保留原音（你的錄音）\n${todo.length ? `要從錄音剪 ${todo.length} 頁` : `${jobs.length} 頁都剪好了`}，全部約 ${seconds} 秒。在這台電腦上剪，不用錢，錄音不會送出去。`;
  console.log(args.json ? JSON.stringify({ pending: todo.length, report, provider: ORIGINAL, voice: null }) : report);
  if (args["dry-run"]) return;

  const started = Date.now();
  await mkdir(path.join(dir, "narration"), { recursive: true });
  await writeFile(path.join(dir, "narration", "index.json"), JSON.stringify({ voice: originalVoice(recording) }, null, 2) + "\n");
  if (todo.length) {
    const file = path.resolve(dir, recording.file);
    if (!existsSync(file)) throw new Error(`找不到錄音檔 ${file}：移回原本的位置，或用新的位置重跑 transcribe.mjs --keep-voice`);
    if ((await fileId(file)) !== recording.audio) throw new Error(`錄音檔 ${path.basename(file)} 跟切句子時的內容不一樣：重跑 transcribe.mjs --keep-voice，再照新的編號改 clips`);
    const parts = await readRanges(file, SAMPLE_RATE, todo.flatMap((j) => j.ranges));
    for (const job of todo) {
      const samples = joinParts(parts.splice(0, job.ranges.length), job.ranges, SAMPLE_RATE, recording.gain);
      await writeFile(job.file, wav(toPcm(samples), SAMPLE_RATE));
    }
  }
  await timeWords(jobs);
  console.log(`旁白合成完成：從錄音剪了 ${todo.length} 頁，花了 ${Math.round((Date.now() - started) / 1000)} 秒。接著跑 check.mjs 看時間、字幕跟錄音對不對得上，再 render.mjs 算圖。`);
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

/**
 * 一句一句合成（本機、Azure）：還沒有音檔的句子才合成，合成一句存一句（中途失敗時已存的句子下次不重付），同一句只合成一次。
 * 每頁的各句接起來存成頁的音檔，句界另存（timingFile），字幕照它排。
 */
export async function synthesizeSentences(todo, { synth, load, saveSentence, savePage }) {
  const done = new Map();
  for (const job of todo) {
    const audios = [];
    for (const s of job.sentences) {
      if (!done.has(s.key)) {
        let audio;
        if (s.cached) audio = await load(s.file);
        else {
          audio = await synth(s.text);
          await saveSentence(s, audio);
        }
        done.set(s.key, readWav(audio));
      }
      audios.push(done.get(s.key));
    }
    const page = joinSentences(audios);
    await savePage(job, wav(toPcm(page.samples), page.rate), { sentences: page.sentences });
  }
}

/**
 * 逐字時間：合成好的每一頁做一次語音轉文字（本機，不用錢），認出來的字與時間存進那一頁的 .json（timingFile 的 words）。
 * 同一個模型、同一個音檔（audioId）做過的就跳過：音檔重新合成過（不管哪一家）就重做。
 * 逐字時間是加分的：還沒裝、或做到一半出錯（模型壞了、原生套件載入失敗）都不擋合成，字幕照字數估，印出原因。
 */
export async function addWordTiming(jobs, { status, recognizer, load, readTiming, writeTiming, log }) {
  const todo = [];
  for (const job of jobs) {
    if (!existsSync(job.file)) continue;
    const [timing, audio] = [await readTiming(job), await load(job.file)];
    const id = audioId(audio);
    if (timing.words?.model !== MODEL || timing.words.audio !== id) todo.push({ job, timing, audio, id });
  }
  if (!todo.length) return 0;
  const s = status();
  if (!s.ready) {
    log(wordTimingHint(s));
    return 0;
  }
  let done = 0;
  try {
    const recognize = await recognizer();
    for (const { job, timing, audio, id } of todo) {
      await writeTiming(job, { ...timing, words: { ...recognize(audio), audio: id } });
      done++;
    }
  } catch (err) {
    log(`逐字時間沒做完（${done}/${todo.length} 頁），其餘的頁字幕照字數估：${err.message}`);
    return done;
  }
  log(`逐字時間：${done} 頁照每個字念到的時間排字幕與條列。`);
  return done;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
