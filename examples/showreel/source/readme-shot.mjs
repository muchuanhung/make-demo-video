#!/usr/bin/env node
// 縮圖裡的 README 畫面：截 GitHub 上這個 repo 的 README（只留內文），示範片的位置放 reel 的開場畫面。
// README 開頭改版時重跑一次，再跑 tiles.mjs。需要網路。
// 用法：node examples/showreel/source/readme-shot.mjs（輸出 source/readme-zh.jpg、readme-en.jpg 與錨點檔 .json）
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { launchBrowser } from "../../../skills/make-demo-video/scripts/lib.mjs";

const HERE = import.meta.dirname;
const REPO = "https://github.com/muchuanhung/make-demo-video/blob/main/";
const WIDTH = 1040, HEIGHT = 650, SCALE = 2;
const mark = "/make-demo-video"; // 「操作示範」縮圖裡螢光筆要劃的字
const PAGES = [
  { lang: "zh", file: "README.zh-TW.md", reel: "../reel.html" },
  { lang: "en", file: "README.md", reel: "../en/reel.html" },
];

const browser = await launchBrowser();
try {
  await Promise.all(PAGES.map(async ({ lang, file, reel }) => {
    const film = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await film.goto(pathToFileURL(path.join(HERE, reel)).href);
    await film.waitForFunction(() => window.ready === true);
    await film.evaluate(() => window.seek(1.4));
    const still = `data:image/png;base64,${(await film.screenshot()).toString("base64")}`;
    await film.close();

    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: SCALE, colorScheme: "light" });
    await page.goto(REPO + file, { waitUntil: "load" });
    await page.waitForSelector("article img");
    const box = await page.evaluate(async ({ still, mark }) => {
      const article = document.querySelector("article");
      document.body.replaceChildren(article);
      article.style.cssText = "max-width:none;margin:0;padding:28px 40px";
      const gif = [...article.querySelectorAll("img")].find((i) => /demo\.gif/.test(i.src + i.dataset.canonicalSrc + i.closest("a")?.href));
      if (!gif) throw new Error("README 裡找不到 demo.gif");
      const img = new Image();
      img.src = still;
      img.style.width = "100%";
      gif.closest("p").replaceChildren(img);
      await img.decode();
      scrollTo(0, 0);
      const walk = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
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
    }, { still, mark });
    await page.screenshot({ path: path.join(HERE, `readme-${lang}.jpg`), type: "jpeg", quality: 88 });
    const anchors = [{ text: mark, y: (box[1] + box[3] / 2) / HEIGHT, box: box.map(Math.round) }];
    await writeFile(path.join(HERE, `readme-${lang}.json`), JSON.stringify({ width: WIDTH, height: HEIGHT, scale: SCALE, anchors }, null, 1) + "\n");
    await page.close();
  }));
} finally {
  await browser.close();
}
