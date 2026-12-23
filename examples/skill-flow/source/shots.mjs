#!/usr/bin/env node
// 面板動圖裡那支影片的素材：把本機的 README 排成 GitHub 上的樣子（examples/github-readme.mjs），截成手機長圖。
// README 改版後要重做動圖時才要跑，需要網路。用法：node examples/skill-flow/source/shots.mjs（輸出 source/readme-full.png 與錨點檔）
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { launchBrowser } from "../../../skills/make-demo-video/scripts/lib.mjs";
import { serveReadme, still } from "../../github-readme.mjs";

const HERE = import.meta.dirname, ROOT = path.join(HERE, "../../..");
const browser = await launchBrowser();
let images;
try {
  // 動圖換成定格，每次截出來才會一樣
  images = {
    "examples/showreel/demo.webp": await still(browser, path.join(ROOT, "examples/showreel/reel.html"), 1.4),
    "examples/skill-flow/skill-flow.webp": await still(browser, path.join(HERE, "../flow.html"), 8, { width: 1120, height: 760 }),
  };
} finally {
  await browser.close();
}
const readme = await serveReadme("README.zh-TW.md", { images, padding: "24px 16px" });
try {
  const { stdout } = await promisify(execFile)("node", [path.join(ROOT, "skills/make-demo-video/scripts/capture.mjs"), readme.url, "--out", HERE, "--mobile", "--full", "--shots", "0", "--name", "readme"]);
  process.stdout.write(stdout);
  // 本機網址的埠每次都不同，改成 README 在 GitHub 上的網址，重截才不會有多餘的差異
  const anchors = path.join(HERE, "readme-full.json");
  const data = (await readFile(anchors, "utf8")).replace(readme.url, "https://github.com/muchuanhung/make-demo-video/blob/main/README.zh-TW.md");
  await writeFile(anchors, data);
} finally {
  readme.close();
}
