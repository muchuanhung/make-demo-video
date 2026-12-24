#!/usr/bin/env node
// 錄音輸入：把使用者的錄音（m4a、mp3、wav… ffmpeg 讀得懂的都可以）轉成逐字稿 <out>/transcript.md，
// Claude 再照 cuts/narrated-slides/cut.md 的「錄音輸入」整理成 script.md。
// 有 GEMINI_API_KEY 時用 Gemini（錄音會送到 Google、要付費），沒有時用逐字時間裝好的 SenseVoice 在本機轉。
// 用法：node transcribe.mjs --audio <錄音> --out <輸出資料夾> [--provider gemini|local] [--glossary "Stripe,LINE Pay"] [--storyboard <舊的 storyboard.json>] [--keep-voice] [--dry-run]
//   --keep-voice 保留原音：把錄音切成一句一句、編號（逐字稿每句前面有編號），另存 <out>/recording.json 給 narrate.mjs 剪音檔。要逐字時間，所以一律在本機轉。
//   --dry-run 只印出用哪一種、多長、大約多少錢、錄音送到哪裡，不送出、不轉。
//   --glossary 專有名詞，逗號或頓號隔開；--storyboard 讀那份分鏡表的 glossary（例如上週的）。
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { decode, fileId } from "./audio-file.mjs";
import { parseArgs, relativePath } from "./lib.mjs";
import { request } from "./http.mjs";
import { glossaryProblems } from "./narration.mjs";
import { gainFor, recordingData, splitClips } from "./original-voice.mjs";
import { PROVIDERS } from "./tts.mjs";
import { MAX_SECONDS, cutNote, duration, geminiTranscribeRequest, glossaryOf, pickTranscriber, sttModel, transcribeReport, transcriptMarkdown, transcriptText } from "./recording.mjs";
import { VAD, wordTimingStatus } from "./word-timing/assets.mjs";
import { RATE, loadTranscriber } from "./word-timing/recognize.mjs";

async function convert(file, args) {
  const out = [];
  await decode(file, RATE, args, (d) => out.push(d));
  return Buffer.concat(out);
}

/** 錄音幾秒：只數解出來的取樣數，不留在記憶體（45 分鐘的錄音整段解開要兩百多 MB）。 */
async function secondsOf(file) {
  let bytes = 0;
  await decode(file, RATE, ["-f", "s16le"], (d) => (bytes += d.length));
  return bytes / 2 / RATE;
}

/** 錄音 → 16 kHz 單聲道的取樣（-1～1），本機轉才用。 */
async function samplesOf(file) {
  const pcm = await convert(file, ["-f", "s16le"]);
  const samples = new Float32Array(pcm.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  return samples;
}

/** 本機轉不了時說要裝什麼（逐字時間裝過的只缺 VAD，重跑 --install 只會補那 1 MB）。 */
function localHint(s) {
  const what = s.missing.length === 1 && s.missing[0] === VAD.name ? "逐字時間已經裝了，還缺一個把錄音切段的小模型（VAD）" : "要用逐字時間的 SenseVoice，還沒裝";
  return [
    `在本機轉文字${what}：要下載約 ${Math.max(1, s.mb)} MB，裝好後佔約 ${Math.max(1, s.diskMb)} MB，放在 ${s.dir}。`,
    "問過使用者後跑 node scripts/word-timing.mjs --install，再跑一次 transcribe.mjs；或設定 GEMINI_API_KEY 改用 Gemini（錄音會送到 Google）。",
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2), ["dry-run", "keep-voice"]);
  if (!args.audio || !args.out) throw new Error("用法：node transcribe.mjs --audio <錄音> --out <輸出資料夾> [--provider gemini|local] [--glossary \"Stripe,LINE Pay\"] [--storyboard <舊的 storyboard.json>] [--keep-voice] [--dry-run]");
  if (!existsSync(args.audio)) throw new Error(`找不到錄音檔：${args.audio}`);
  const board = args.storyboard ? JSON.parse(await readFile(args.storyboard, "utf8")) : {};
  const problems = glossaryProblems(board);
  if (problems.length) throw new Error(`${args.storyboard}：${problems.join("；")}`);
  const glossary = glossaryOf(board, (args.glossary || "").split(/[,，、]/));
  const keep = Boolean(args["keep-voice"]);
  if (keep && args.provider === "gemini") throw new Error("保留原音要知道每個字在錄音的第幾秒，Gemini 不會給：拿掉 --provider gemini，在本機轉（不用錢、錄音不送出去）");
  const provider = pickTranscriber(process.env, keep ? "local" : args.provider);
  const model = sttModel(process.env);

  const seconds = await secondsOf(args.audio);
  if (seconds < 1) throw new Error(`錄音太短（${duration(seconds)}），檢查是不是選錯檔案`);
  if (seconds > MAX_SECONDS) throw new Error(`錄音有 ${duration(seconds)}，超過 ${duration(MAX_SECONDS)}；切成幾段分別轉，或剪掉不需要的部分`);
  const file = path.basename(args.audio);
  console.log(transcribeReport({ provider, model, seconds, file, glossary, keep }));
  if (provider === "local") {
    const s = wordTimingStatus(process.env, { vad: true });
    if (!s.ready) {
      console.log(localHint(s));
      process.exitCode = 2;
      return;
    }
  }
  if (args["dry-run"]) return;

  const started = Date.now();
  let result;
  if (provider === "gemini") {
    // 送出去前壓成 Opus（一小時約 11 MB），音檔放在請求裡才不會太大
    const audio = await convert(args.audio, ["-c:a", "libopus", "-b:a", "24k", "-f", "ogg"]);
    const { url, init } = geminiTranscribeRequest({ model, audio, mime: "audio/ogg", glossary, key: process.env.GEMINI_API_KEY });
    const res = await request(url, init, { provider: "gemini", name: PROVIDERS.gemini.label, what: "轉文字", log: (m) => console.log(m), timeout: 600_000 });
    result = transcriptText(await res.json());
    if (result.cut) console.log(cutNote(result.cut));
  } else {
    const samples = await samplesOf(args.audio);
    result = { segments: loadTranscriber(process.env)(samples) };
    if (!result.segments.length) throw new Error("錄音裡找不到人聲：檢查是不是選錯檔案、或錄音音量太小");
    if (keep) result = { segments: splitClips(result.segments.flatMap((s) => s.tokens), samples, RATE), gain: gainFor(samples, RATE) };
  }
  await mkdir(args.out, { recursive: true });
  if (keep) {
    // 錄音的位置記相對路徑：整個資料夾一起搬還找得到，也不會把使用者的家目錄寫進去
    const data = recordingData({ file: relativePath(args.out, args.audio), audio: await fileId(args.audio), seconds, gain: result.gain, clips: result.segments });
    await writeFile(path.join(args.out, "recording.json"), JSON.stringify(data, null, 2) + "\n");
  }
  const target = path.join(args.out, "transcript.md");
  await writeFile(target, transcriptMarkdown({ file, seconds, provider, model, glossary, ...result }));
  console.log(`逐字稿寫好了：${target}，花了 ${Math.round((Date.now() - started) / 1000)} 秒。接著照 cut.md 的「${keep ? "保留原音" : "錄音輸入"}」整理成 script.md。`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
