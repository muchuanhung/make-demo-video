#!/usr/bin/env node
// README 的面板動圖：把 flow.html 逐格截圖，合成 skill-flow.mp4、skill-flow.webp（README 用）與 skill-flow.gif。
// 用法（repo 根目錄）：node examples/skill-flow/render.mjs [--fps 20]
// 會先用 source/ 的分鏡表算出分鏡縮圖（frames/）、成片與結果頁（out/），動圖裡看到的都是真的算出來的。
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const skill = path.join(root, "skills/make-demo-video");
const { launchBrowser, loadStoryboard, parseArgs } = await import(path.join(skill, "scripts/lib.mjs"));
const { SHOTS } = await import(path.join(skill, "scripts/shots.mjs"));
const { default: ffmpegPath } = await import(path.join(skill, "node_modules/ffmpeg-static/index.js"));

const { toWebp } = await import("../webp.mjs");

const args = parseArgs(process.argv.slice(2));
const fps = Number(args.fps || 20);
const board = path.join(here, "source/storyboard.json");
const style = path.join(here, "source/style.json");
const out = path.join(here, "out");

/** 跑一個指令，輸出照樣印出來，也回傳給呼叫的人讀。 */
function run(cmd, cmdArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: ["ignore", "pipe", "inherit"] });
    let printed = "";
    child.stdout.setEncoding("utf8").on("data", (text) => { printed += text; process.stdout.write(text); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(printed) : reject(new Error(`${path.basename(cmd)} 結束碼 ${code}`))));
  });
}

// 動圖裡在分鏡板按了第 5 幕的 ↑，所以結果頁播的影片是第 4、5 幕對調後的版本
const src = JSON.parse(await readFile(board, "utf8"));
const scenes = src.scenes.map((s) => (s.image ? { ...s, image: path.resolve(path.dirname(board), s.image) } : s));
[scenes[3], scenes[4]] = [scenes[4], scenes[3]];
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const swapped = path.join(out, "storyboard.json");
await writeFile(swapped, JSON.stringify({ ...src, scenes }, null, 2));
await run("node", [path.join(skill, "scripts/frames.mjs"), "--storyboard", board, "--style", style, "--out", path.join(here, "frames")]);
const printed = await run("node", [path.join(skill, "scripts/render.mjs"), "--storyboard", swapped, "--style", style, "--out", out, "--no-open"]);
// 面板顯示的就是 render.mjs 印出來的這個數字
const seconds = Number(printed.match(/花了 ([\d.]+) 秒/)?.[1]);
if (!seconds) throw new Error("render.mjs 的輸出裡找不到「花了 N 秒」");

/** flow.html 裡抄了一份分鏡表、腳本和剪法說明，跟來源不一樣就停下來。 */
async function checkCopies({ scenes, cuts }) {
  const { rows } = await loadStoryboard(board);
  const script = (await readFile(path.join(here, "source/script.md"), "utf8")).trim().split("\n").map((l) => l.replace(/^\d+\. /, ""));
  const real = src.scenes.map((s, i) => ({ kind: SHOTS[s.shot].label, s: rows[i].seconds, line: script[i] }));
  const metas = await Promise.all(cuts.map(async ({ id }) => {
    const { name, suits } = JSON.parse(await readFile(path.join(skill, "cuts", id, "meta.json"), "utf8"));
    return { id, name, suits };
  }));
  for (const [what, copy, source] of [["SCENES", scenes, real], ["CUTS", cuts, metas]]) {
    source.forEach((row, i) => {
      for (const key of Object.keys(row)) if (copy[i]?.[key] !== row[key]) throw new Error(`flow.html 的 ${what}[${i}].${key} 是「${copy[i]?.[key]}」，來源是「${row[key]}」`);
    });
    if (copy.length !== source.length) throw new Error(`flow.html 的 ${what} 有 ${copy.length} 筆，來源有 ${source.length} 筆`);
  }
}

const mp4 = path.join(here, "skill-flow.mp4");
const gif = path.join(here, "skill-flow.gif");
const lossless = path.join(out, "gif.mkv");
const browser = await launchBrowser();
try {
  // 結果頁截成一張圖，影片的位置留給 flow.html 疊上會動的
  const result = await browser.newPage({ viewport: { width: 860, height: 616 }, locale: "zh-TW" });
  await result.goto(pathToFileURL(path.join(out, "demo.html")).href);
  await result.waitForFunction(() => document.querySelector("video").readyState >= 1);
  const info = await result.evaluate(() => {
    const v = document.querySelector("video"), { x, y, width, height } = v.getBoundingClientRect();
    v.controls = false;
    return { video: [x, y, width, height], length: Math.round(v.duration * 10) / 10 };
  });
  await result.screenshot({ path: path.join(out, "result.png") });
  await result.close();
  await writeFile(path.join(out, "result.js"), `window.RESULT = ${JSON.stringify({ ...info, seconds })};\n`);

  const page = await browser.newPage({ viewport: { width: 1120, height: 760 } });
  page.on("pageerror", (err) => { throw new Error("flow.html 出錯：" + err.message); });
  // 分鏡縮圖播到那一幕才載入，所以整段都要看；換畫面時中斷的舊請求不算
  const failed = new Set();
  page.on("requestfailed", (req) => { if (req.failure()?.errorText !== "net::ERR_ABORTED") failed.add(req.url()); });
  await page.goto(pathToFileURL(path.join(here, "flow.html")).href);
  await page.evaluate(() => window.ready);
  await checkCopies(await page.evaluate(() => window.COPIES));
  const duration = await page.evaluate(() => window.DURATION);

  const ffmpeg = spawn(ffmpegPath, [
    "-y", "-loglevel", "error",
    "-f", "image2pipe", "-framerate", String(fps), "-c:v", "png", "-i", "-",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", mp4,
    "-vf", "fps=10", "-c:v", "ffv1", lossless, // GIF 從無損的中間檔轉，不帶 MP4 的壓縮雜訊才壓得小
  ], { stdio: ["pipe", "ignore", "inherit"] });
  const closed = once(ffmpeg, "close");
  const frames = Math.round(duration * fps);
  for (let i = 0; i < frames; i++) {
    await page.evaluate((t) => window.seek(t), i / fps);
    const shot = await page.screenshot({ type: "png" });
    if (!ffmpeg.stdin.write(shot)) await once(ffmpeg.stdin, "drain");
    if (i % fps === 0) process.stdout.write(`\r算圖中 ${Math.round((i / frames) * 100)}%`);
  }
  ffmpeg.stdin.end();
  const [code] = await closed;
  if (code !== 0) throw new Error("ffmpeg 失敗");
  if (failed.size) throw new Error(`flow.html 有檔案載入失敗，動圖缺圖：\n${[...failed].join("\n")}`);
  process.stdout.write("\r算圖中 100%\n");
} finally {
  await browser.close();
}

await run(ffmpegPath, [
  "-y", "-loglevel", "error", "-i", lossless,
  "-vf", "split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
  gif,
]);
const webp = path.join(here, "skill-flow.webp");
await toWebp(lossless, webp, { fps: 10, width: 1120, quality: 75 });
console.log(`MP4  ${mp4}\nGIF  ${gif}\nWebP ${webp}`);
