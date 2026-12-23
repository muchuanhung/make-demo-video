#!/usr/bin/env node
// showreel 裡的縮圖：都是分鏡表實際算出來的圖，配色換成 logo 的（source/style.json）。
// 素材是 make-demo-video 自己（source/）和兩包剪法的範例。分鏡表只有中文一份，英文版照 source/en.json 換字。
// 用法：node examples/showreel/tiles.mjs（輸出 assets/zh、assets/en）
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildPlayer, launchBrowser, loadStoryboard, loadStyle } from "../../skills/make-demo-video/scripts/lib.mjs";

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
        await page.goto("file://" + player);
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
} finally {
  await browser.close();
}
