// 示範片要用的 README 畫面：把本機這份 README 排成 GitHub 上看到的樣子，開在本機網址給瀏覽器截圖。
// 內容讀本機的檔案，所以改了 README、logo 不用等合併就能重截。需要網路（GitHub 的樣式和 Markdown 轉換）。
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.join(import.meta.dirname, "..");
const TYPES = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

async function text(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url} 回 ${res.status}`);
  return res.text();
}

/**
 * 開本機伺服器，頁面是 file 這份 README。images：把 README 裡的某張圖換成別的（路徑 → PNG buffer），動圖用來換成定格。
 * 截完圖要呼叫 close()：有圖片載入失敗、或 images 裡有沒用到的（README 改了路徑）就丟錯，不會靜靜留下缺圖的截圖。
 */
export async function serveReadme(file, { images = {}, padding = "28px 40px" } = {}) {
  const [github, article] = await Promise.all([
    text(`https://github.com/muchuanhung/make-demo-video/blob/main/${file}`),
    readFile(path.join(ROOT, file), "utf8").then((body) =>
      text("https://api.github.com/markdown/raw", { method: "POST", headers: { "Content-Type": "text/x-markdown" }, body })),
  ]);
  const css = [...github.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map((m) => m[0]).filter((l) => / href=/.test(l)).join("\n");
  if (!css) throw new Error("GitHub 頁面上找不到樣式連結，排出來會沒有樣式");
  const page = `<!doctype html><html lang="zh-Hant" data-color-mode="light" data-light-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>make-demo-video</title>${css}</head>
<body><article class="markdown-body" style="padding:${padding}">${article}</article></body></html>`;

  const swaps = new Map(Object.entries(images)), unused = new Set(swaps.keys()), missing = new Set();
  const server = createServer(async (req, res) => {
    let name;
    try {
      name = decodeURIComponent(new URL(req.url, "http://x").pathname).slice(1);
    } catch {
      return res.writeHead(400).end();
    }
    unused.delete(name);
    if (!name) return res.setHeader("Content-Type", "text/html; charset=utf-8").end(page);
    const local = path.join(ROOT, name);
    const type = TYPES[path.extname(name)];
    const body = swaps.get(name) ?? (type && local.startsWith(ROOT + path.sep) ? await readFile(local).catch(() => null) : null);
    if (!body) {
      if (name !== "favicon.ico") missing.add(name);
      return res.writeHead(404).end();
    }
    res.setHeader("Content-Type", swaps.has(name) ? "image/png" : type).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, close() {
    server.close();
    if (missing.size) throw new Error(`${file} 有圖片載入失敗：${[...missing].join("、")}`);
    if (unused.size) throw new Error(`${file} 裡沒有用到要換成定格的圖：${[...unused].join("、")}`);
  } };
}

/** 某個網頁在第 t 秒的畫面（頁面要有 window.seek）。viewport 要跟那支動圖一樣大。 */
export async function still(browser, file, t, viewport = { width: 1280, height: 720 }) {
  const page = await browser.newPage({ viewport });
  await page.goto(pathToFileURL(file).href);
  await page.waitForFunction(() => window.ready && typeof window.seek === "function");
  await page.evaluate(async () => { await window.ready; });
  await page.evaluate((t) => window.seek(t), t);
  const png = await page.screenshot();
  await page.close();
  return png;
}
