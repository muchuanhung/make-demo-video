#!/usr/bin/env node
// 縮圖裡的 README 畫面：把本機的 README 排成 GitHub 上的樣子（examples/github-readme.mjs），示範片的位置放 reel 的開場畫面。
// README 開頭或 logo 改版時重跑一次，再跑 tiles.mjs。需要網路。
// 用法：node examples/showreel/source/readme-shot.mjs（輸出 source/readme-zh.jpg、readme-en.jpg 與錨點檔 .json）
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { launchBrowser } from "../../../skills/make-demo-video/scripts/lib.mjs";
import { serveReadme, still } from "../../github-readme.mjs";

const HERE = import.meta.dirname;
const WIDTH = 1040, HEIGHT = 650, SCALE = 2;
const mark = "/make-demo-video"; // 「操作示範」縮圖裡螢光筆要劃的字
const PAGES = [
  { lang: "zh", file: "README.zh-TW.md", reel: "../reel.html", loop: "examples/showreel/demo.webp" },
  { lang: "en", file: "README.md", reel: "../en/reel.html", loop: "examples/showreel/en/demo.webp" },
];

const browser = await launchBrowser();
try {
  await Promise.all(PAGES.map(async ({ lang, file, reel, loop }) => {
    const readme = await serveReadme(file, { images: { [loop]: await still(browser, path.join(HERE, reel), 1.4) } });
    try {
      const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: SCALE, colorScheme: "light" });
      await page.goto(readme.url, { waitUntil: "load" });
      const box = await page.evaluate((mark) => {
        const walk = document.createTreeWalker(document.querySelector("article"), NodeFilter.SHOW_TEXT);
        for (let n; (n = walk.nextNode());) {
          const at = n.data.indexOf(mark);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(n, at);
          range.setEnd(n, at + mark.length);
          const { x, y, width, height } = range.getBoundingClientRect();
          return [x, y, width, height];
        }
        throw new Error(`README 裡找不到「${mark}」`);
      }, mark);
      await page.screenshot({ path: path.join(HERE, `readme-${lang}.jpg`), type: "jpeg", quality: 88 });
      const anchors = [{ text: mark, y: (box[1] + box[3] / 2) / HEIGHT, box: box.map(Math.round) }];
      await writeFile(path.join(HERE, `readme-${lang}.json`), JSON.stringify({ width: WIDTH, height: HEIGHT, scale: SCALE, anchors }, null, 1) + "\n");
      await page.close();
    } finally {
      readme.close();
    }
  }));
} finally {
  await browser.close();
}
