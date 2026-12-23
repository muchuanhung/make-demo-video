#!/usr/bin/env node
// GitHub 的 social preview：在社群、聊天軟體貼 repo 連結時顯示的卡片（1280×640）。
// logo、說明文字或剪法縮圖（examples/showreel/tiles.mjs）改了就重跑，再到 repo 的 Settings → General → Social preview 上傳；GitHub 不會自己讀這個檔案。
// 字用系統字型，正式版在 macOS 上算。
// 用法：node docs/logo/social-preview.mjs（輸出 docs/logo/social-preview.png）
import { readFile } from "node:fs/promises";
import path from "node:path";
import { launchBrowser } from "../../skills/make-demo-video/scripts/lib.mjs";

const HERE = import.meta.dirname, TILES = path.join(HERE, "../../examples/showreel/assets/en");
const CUTS = ["signature", "fast-tour", "walkthrough", "narrated-slides"];
// 圖直接寫進頁面：少一張時 readFile 就會停下來，不會算出缺圖的卡片
const dataUrl = async (file, type) => `data:${type};base64,${await readFile(file, "base64")}`;
const [logo, ...cuts] = await Promise.all([
  dataUrl(path.join(HERE, "logo-dark.svg"), "image/svg+xml"),
  ...CUTS.map((cut) => dataUrl(path.join(TILES, `cut-${cut}.jpg`), "image/jpeg")),
]);

const html = `<!doctype html><meta charset="utf-8"><style>
  * { margin: 0; box-sizing: border-box; }
  body { width: 1280px; height: 640px; background: #0b0f17; color: #f3f5f8; font-family: -apple-system, sans-serif;
    display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .logo { height: 112px; }
  p { font-size: 38px; font-weight: 600; margin-top: 40px; }
  small { font-size: 26px; color: #9aa6b6; margin-top: 14px; }
  .cuts { display: flex; gap: 20px; margin-top: 52px; }
  .cuts img { width: 264px; height: 148.5px; border-radius: 10px; border: 1px solid #263042; }
</style>
<img class="logo" src="${logo}">
<p>Turn a repo, URL or PDF into a demo video</p>
<small>Claude Code skill + mod · MP4 + GIF in minutes</small>
<div class="cuts">${cuts.map((src) => `<img src="${src}">`).join("")}</div>`;

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.setContent(html);
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
  await page.screenshot({ path: path.join(HERE, "social-preview.png") });
} finally {
  await browser.close();
}
