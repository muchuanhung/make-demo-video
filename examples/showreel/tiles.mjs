#!/usr/bin/env node
// showreel 裡的縮圖：都是分鏡表實際算出來的圖，配色換成 logo 的（source/style.json）。
// 素材是 make-demo-video 自己（source/）和兩包剪法的範例。分鏡表只有中文一份，英文版照 source/en.json 換字。
// 四包剪法的縮圖也從這裡出：assets/<語言>/cut-*.jpg 給片子和英文 README 用，中文的另外縮成 cuts/<id>/thumb.png，給面板和中文 README 用。
// 用法：node examples/showreel/tiles.mjs（輸出 assets/zh、assets/en 與 cuts/*/thumb.png）
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { buildPlayer, launchBrowser, loadStoryboard, loadStyle } from "../../skills/make-demo-video/scripts/lib.mjs";
import { still } from "../github-readme.mjs";
const { default: ffmpegPath } = await import("../../skills/make-demo-video/node_modules/ffmpeg-static/index.js");

const HERE = import.meta.dirname, ROOT = path.join(HERE, "../..");
const CUTS = path.join(ROOT, "skills/make-demo-video/cuts");
const EN = JSON.parse(await readFile(path.join(HERE, "source/en.json"), "utf8"));
// scene 是要截第幾幕（從 0 算），存成 id；不寫就每一幕截一張。change 是截之前先改掉那一幕的哪些欄位。
// 分鏡表裡的 {lang} 會換成 zh、en。
const SOURCES = [
  { id: "scene", file: path.join(HERE, "source/storyboard.json") },
  // 「只重畫那一幕」裡，片頭重畫前的樣子
  { id: "before", file: path.join(HERE, "source/storyboard.json"), scene: 0, change: { heading: "一個做影片的工具", tone: "base" } },
  { id: "cut-fast-tour", file: path.join(CUTS, "fast-tour/sample/storyboard.json"), scene: 1 },
  { id: "cut-walkthrough", file: path.join(HERE, "source/walkthrough.json"), scene: 0 },
  { id: "cut-narrated-slides", file: path.join(CUTS, "narrated-slides/sample/storyboard.json"), scene: 0 },
];

/** 分鏡表裡的中文換成英文；每一句中文都要有翻譯，漏掉就停下來。 */
function translate(value, key) {
  if (Array.isArray(value)) return value.map((v) => translate(v, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, translate(v, k)]));
  if (typeof value !== "string" || !/[\u3400-\u9fff]/.test(value)) return value;
  // 旁白只有截到的那一幕會變成字幕，其他幕不用翻
  if (!EN[value] && key === "narration") return value;
  if (!EN[value]) throw new Error(`source/en.json 少了「${value}」的英文`);
  return EN[value];
}

/** 圖片縮成指定大小存檔。PNG 只留 64 色：面板能放的縮圖總量有上限（SVG_BUDGET），剪法縮圖小一點，分鏡縮圖才放得下。 */
async function toImage(buffer, file, size) {
  const palette = file.endsWith(".png") ? ",split[a][b];[a]palettegen=max_colors=64:reserve_transparent=0[p];[b][p]paletteuse=dither=none" : "";
  const run = promisify(execFile)(ffmpegPath, ["-y", "-loglevel", "error", "-i", "-", "-vf", `scale=${size}:flags=area${palette}`, "-q:v", "2", "-frames:v", "1", file]);
  run.child.stdin.end(buffer);
  await run;
}

const style = await loadStyle(path.join(HERE, "source/style.json"));
const browser = await launchBrowser();
try {
  await Promise.all(["zh", "en"].map(async (lang) => {
    const out = path.join(HERE, "assets", lang);
    await mkdir(out, { recursive: true });
    for (const { id, file, scene, change } of SOURCES) {
      // 換過字的分鏡表要放在原本的資料夾旁邊，截圖的相對路徑才對
      const tmp = await mkdtemp(path.join(path.dirname(file), ".tiles-"));
      try {
        const raw = JSON.parse((await readFile(file, "utf8")).replaceAll("{lang}", lang));
        if (change) Object.assign(raw.scenes[scene], change);
        const board = path.join(path.dirname(file), path.basename(tmp) + ".json");
        await writeFile(board, JSON.stringify(lang === "en" ? translate(raw) : raw));
        const loaded = await loadStoryboard(board).finally(() => rm(board));
        const player = path.join(tmp, "player.html");
        await writeFile(player, await buildPlayer(loaded, style));
        const page = await browser.newPage({ viewport: { width: loaded.width, height: loaded.height }, deviceScaleFactor: 0.5 });
        await page.goto(pathToFileURL(player).href);
        await page.evaluate(() => window.ready);
        for (const [i, row] of loaded.rows.entries()) {
          if (scene !== undefined && scene !== i) continue;
          await page.evaluate((t) => window.seek(t), row.start + row.seconds * 0.75);
          await page.screenshot({ path: path.join(out, scene === undefined ? `${id}-${i + 1}.jpg` : `${id}.jpg`), type: "jpeg", quality: 88 });
        }
        await page.close();
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    }
  }));
  // 招牌片每次的畫面都不同，用這支片子自己的開場；其他剪法的縮圖要先算好，reel.html 會載入
  await Promise.all([["zh", "reel.html"], ["en", "en/reel.html"]].map(async ([lang, reel]) =>
    toImage(await still(browser, path.join(HERE, reel), 1.4), path.join(HERE, "assets", lang, "cut-signature.jpg"), "640:360")));
  await Promise.all(["fast-tour", "signature", "walkthrough", "narrated-slides"].map(async (cut) =>
    toImage(await readFile(path.join(HERE, `assets/zh/cut-${cut}.jpg`)), path.join(CUTS, cut, "thumb.png"), "320:180")));
} finally {
  await browser.close();
}
