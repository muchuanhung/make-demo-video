#!/usr/bin/env node
// 分鏡表 ＋ 風格 → MP4、GIF、結果頁。
// 用法：node render.mjs --storyboard <storyboard.json> --style <id 或風格檔> [--out <資料夾>] [--fps 30] [--motion-blur 6] [--gif-width 640（直式 360）] [--gif-fps 12] [--gif-colors 128] [--pages 8] [--no-gif] [--no-open]
import { readFile, writeFile, mkdir, stat, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ffmpegPath from "ffmpeg-static";
import QRCode from "qrcode";
import { SKILL_DIR, parseArgs, loadStyle, loadStoryboard, launchBrowser, buildPlayer, formatWarnings, openFile, outputSize, sizeArgOrExit } from "./lib.mjs";
import { resultPage, loadCredit } from "./result-page.mjs";
import { toWav, mixNarration, SAMPLE_RATE } from "./mixdown.mjs";
import { readWav } from "./tts.mjs";
import { shootFrames, printProgress, pageCountOrExit, explainPipeError, ffmpegError } from "./parallel.mjs";
import { encodeArgs, gifArgs, gifColorsOrExit, frameFormat, gifSourcePath, removeGifSource } from "./encode.mjs";
import { inspectPage } from "./inspect.mjs";

const args = parseArgs(process.argv.slice(2), ["no-gif", "no-open", "music"]);
if (!args.storyboard || !args.style) {
  console.error("用法：node render.mjs --storyboard <storyboard.json> --style <id 或風格檔> [--out <資料夾>] [--fps 30] [--motion-blur 6] [--gif-width 640（直式 360）] [--gif-fps 12] [--gif-colors 128] [--size 720|1080] [--pages 8] [--no-gif] [--no-open]");
  process.exit(2);
}
if (args.music) console.log("--music 已不支援（不再加配樂），略過，照常算圖。");

const started = Date.now();
const fps = Number(args.fps || 30);
// 動態模糊：每格多拍幾張（子格）再平均；1 就是不加
const sub = Number(args["motion-blur"] || 1);
if (!(Number.isInteger(sub) && sub >= 1 && sub <= 8)) {
  console.error("--motion-blur 要是 1–8 的整數（每格拍幾張再平均，建議 6）");
  process.exit(2);
}
// 同時開幾個分頁算圖
const pages = pageCountOrExit(args.pages);
const colors = gifColorsOrExit(args["gif-colors"]);
const sizeArg = sizeArgOrExit(args.size);
const outDir = path.resolve(args.out || path.dirname(args.storyboard));
const name = args.name || "demo";

function run(cmd, cmdArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} 失敗：\n${err.slice(-800)}`))));
  });
}

async function main() {
  const [board, style] = await Promise.all([loadStoryboard(args.storyboard), loadStyle(args.style)]);
  if (board.narrationMissing?.length) {
    throw new Error("旁白還沒合成完，不能算圖：\n- " + board.narrationMissing.map((m) => m.message).join("\n- "));
  }
  // 輸出解析度：版面照分鏡表的 CSS 尺寸，1080 時調高截圖的像素密度
  const out = outputSize(sizeArg, board, board.size);
  await mkdir(outDir, { recursive: true });
  const playerFile = path.join(outDir, `${name}.player.html`);
  await writeFile(playerFile, await buildPlayer(board, style));

  const browser = await launchBrowser();
  let opened = 0;
  let wav = null;
  const mp4 = path.join(outDir, `${name}.mp4`);
  // README 動圖的預設尺寸：橫式 640 寬、直式 360 寬
  const gif = args["no-gif"] ? null : path.join(outDir, `${name}.gif`);
  const gifWidth = gif && Math.min(board.width, Number(args["gif-width"] || (board.portrait ? 360 : 640)));
  const gifSource = gif && (await gifSourcePath());
  const format = frameFormat(Boolean(gif));
  try {
    const frames = Math.round(board.duration * fps);
    const workers = await Promise.all(Array.from({ length: Math.max(1, Math.min(pages, frames)) }, async () => {
      const page = await browser.newPage({ viewport: { width: board.width, height: board.height }, deviceScaleFactor: out.scale });
      page.on("pageerror", (err) => { throw new Error("播放器出錯：" + err.message); });
      await page.goto(pathToFileURL(playerFile).href);
      await page.evaluate(() => window.ready);
      return page;
    }));
    opened = workers.length;
    // 算圖前先檢查算出來的畫面（字跑出畫面、手機停住時看不看得到 to 的字），跟分鏡檢查的提醒一起印；檢查本身出錯也不擋算圖
    const seen = await inspectPage(workers[0], board).catch((err) => {
      console.log("畫面檢查沒跑成（照樣算圖）：" + err.message);
      return [];
    });
    const warn = formatWarnings([...board.warnings, ...seen]);
    if (warn) console.log(warn);

    // 口述簡報的旁白先混成暫存的 WAV，再跟畫面一起交給 ffmpeg；其他剪法輸出無聲影片
    const narrated = board.narration?.length > 0;
    wav = narrated ? path.join(outDir, `${name}.narration.wav`) : null;
    if (wav) {
      const clips = await Promise.all(board.narration.map(async (c) => ({ at: c.at, ...readWav(await readFile(c.file)) })));
      await writeFile(wav, toWav(mixNarration({ duration: board.duration, clips }), SAMPLE_RATE));
    }
    const ffmpeg = spawn(ffmpegPath, encodeArgs({
      fps, sub, format, mp4, audio: wav,
      mp4Args: ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", ...(wav ? ["-c:a", "aac", "-b:a", "192k", "-shortest"] : []), "-movflags", "+faststart"],
      gif: gif && { source: gifSource, width: gifWidth, fps: Number(args["gif-fps"] || 12) },
    }), { stdio: ["pipe", "ignore", "pipe"] });
    let ffmpegErr = "";
    ffmpeg.stderr.on("data", (d) => (ffmpegErr += d));
    const closed = once(ffmpeg, "close");

    // 每一幕的起點：子格不能跨過換幕，否則硬切會被平均成兩幕疊在一起
    const cuts = [];
    board.scenes.reduce((t, s) => (cuts.push(t), t + s.seconds), 0);
    const sceneStart = (t) => cuts.findLast((c) => c <= t + 1e-6) ?? 0;
    // 子格往前取半格（像 180 度快門），模糊拖在動作後面
    await shootFrames({
      pages: workers, count: frames, sub, fps, stdin: ffmpeg.stdin, onProgress: printProgress, format,
      timeAt: (i, j) => Math.max(sceneStart(i / fps), i / fps - (0.5 * (sub - 1 - j)) / sub / fps),
    }).catch((err) => explainPipeError(err, closed, () => ffmpegErr));
    ffmpeg.stdin.end();
    const [code, signal] = await closed;
    if (code !== 0) throw ffmpegError(code, signal, ffmpegErr);
    printProgress(100);
    process.stdout.write("\n");
  } catch (err) {
    if (gifSource) await removeGifSource(gifSource);
    throw err;
  } finally {
    if (wav) await rm(wav, { force: true });
    await browser.close();
  }
  // 先關瀏覽器再轉 GIF，長片時分頁不用多佔記憶體
  if (gif) {
    try {
      await run(ffmpegPath, gifArgs(gifSource, gif, { colors }));
    } finally {
      await removeGifSource(gifSource);
    }
  }

  const qrSvg = board.url ? await QRCode.toString(board.url, { type: "svg", margin: 0 }) : "";
  const page = path.join(outDir, `${name}.html`);
  const credit = await loadCredit(board.url);
  await writeFile(page, resultPage({ ...board, width: out.width, height: out.height }, style, {
    mp4: path.basename(mp4), mp4Bytes: (await stat(mp4)).size,
    gif: gif && path.basename(gif), gifBytes: gif && (await stat(gif)).size, gifWidth,
    qrSvg, credit,
  }));

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`完成，花了 ${seconds} 秒（影片 ${board.duration} 秒、${out.width}×${out.height}、${board.raw.length} 幕、風格 ${style.id}、${opened} 個分頁）`);
  console.log(`MP4   ${mp4}`);
  if (gif) {
    const mb = (await stat(gif)).size / 1048576;
    console.log(`GIF   ${gif}（${mb.toFixed(1)} MB）`);
    // README 裡的 GIF 太大會載很久：超過 5 MB 時提醒縮小
    if (mb > 5) console.log(`提醒：GIF 有 ${mb.toFixed(1)} MB，放 README 偏大；重跑時加 --gif-colors 64 可以再小兩成左右（漸層的網點會粗一點），還不夠再加 --gif-width ${board.portrait ? 300 : 480} --gif-fps 10`);
  }
  console.log(`結果頁 ${page}`);
  console.log(`預覽  ${playerFile}（瀏覽器直接開，不用重新算圖）`);
  if (!args["no-open"]) openFile(page);
}

main().catch((err) => {
  console.error("\n" + err.message);
  process.exit(1);
});
