#!/usr/bin/env node
// 替現成的截圖（素材 repo 裡的 App 截圖）標出字的位置，產生跟 capture.mjs --full 一樣格式的錨點檔，給鏡頭的 to、click 用。
// 不裝文字辨識：Claude 看圖標位置，這支腳本把框畫回圖上，再看一次有沒有框對。
//
//   1. node label-image.mjs <圖檔> --out <out> --name app-query
//        複製成 <out>/app-query.png，畫出帶座標的格線 <out>/label-check/app-query.grid.png
//      加 --area x,y,寬,高 只看那一塊的放大圖（字小的時候用，座標仍是原圖的像素）
//   2. 把要用的字寫成 JSON：[{ "text": "執行", "box": [x, y, 寬, 高], "click": true }]（原圖像素；換行的字加 "lines": 2）
//      node label-image.mjs <圖檔> --out <out> --name app-query --labels labels.json
//        寫出 <out>/app-query.json，每個框放大畫在 <out>/label-check/app-query.check.png；看過都框對了才能用
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser, parseArgs } from "./lib.mjs";
import { norm } from "./shots.mjs";

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

const FIELDS = ["text", "box", "click", "lines"];
// 寫進錨點檔的記號：沒有這個記號的 JSON（分鏡表、capture.mjs 的錨點檔）不是這支腳本寫的，不覆蓋
const MARK = "label-image";
const RESERVED = ["storyboard", "style"]; // <out> 裡分鏡表、風格檔的檔名

/**
 * 標好的字 → 錨點檔。
 * @param labels [{ text, box: [x, y, 寬, 高], click?, lines? }]，原圖像素
 * @returns { data, problems }：有 problems 時不要寫檔
 */
export function buildLabels(labels, { width, height }) {
  const problems = [];
  if (!Array.isArray(labels) || !labels.length) return { data: null, problems: ["labels 要是陣列，至少標一段字"] };
  const seen = new Map();
  const anchors = labels.map((l, i) => {
    const where = `第 ${i + 1} 個（${l?.text ?? "沒有 text"}）`;
    const extra = Object.keys(l ?? {}).filter((k) => !FIELDS.includes(k));
    if (extra.length) problems.push(`${where}：不認得 ${extra.join("、")}，只能寫 ${FIELDS.join("、")}`);
    if (l?.click !== undefined && typeof l.click !== "boolean") problems.push(`${where}：click 要是 true 或 false（不加引號）`);
    const key = typeof l?.text === "string" ? norm(l.text) : "";
    if (key.length < 2) problems.push(`${where}：text 至少要兩個字（不算標點）；圖示寫它的名稱，例如「新增按鈕」`);
    else if (seen.has(key)) problems.push(`${where}：跟第 ${seen.get(key) + 1} 個同名，分不出是哪一個；多寫幾個旁邊的字`);
    else seen.set(key, i);
    const box = l?.box;
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) {
      problems.push(`${where}：box 要是 [x, y, 寬, 高] 四個數字（原圖像素）`);
      return null;
    }
    const [x, y, w, h] = box;
    if (x < 0 || y < 0 || x + w > width || y + h > height) problems.push(`${where}：box ${JSON.stringify(box)} 超出圖片（${width}×${height}）`);
    if (l.lines !== undefined && !(Number.isInteger(l.lines) && l.lines > 0)) problems.push(`${where}：lines 要是正整數（這段字排成幾行）`);
    return { text: String(l.text), y: Math.round((y / height) * 10000) / 10000, box, ...(l.click ? { click: true } : {}), ...(l.lines > 1 ? { lines: l.lines } : {}) };
  });
  return { data: { by: MARK, width, height, scale: 1, anchors }, problems };
}

/** --area x,y,寬,高 → 數字陣列；寫錯時丟錯。 */
export function parseArea(text, { width, height }) {
  const v = String(text).split(",").map(Number);
  const [x, y, w, h] = v;
  if (v.length !== 4 || !v.every(Number.isFinite) || w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > width || y + h > height) {
    throw new Error(`--area 要寫成 x,y,寬,高，而且在圖片裡面（${width}×${height}），現在是「${text}」`);
  }
  return v;
}

// ---------- 在瀏覽器裡畫 ----------

const toPng = (url) => Buffer.from(url.split(",")[1], "base64");

async function loadImage(page, bytes, mime) {
  return page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    window.__img = img;
    const c = Object.assign(document.createElement("canvas"), { width: img.naturalWidth, height: img.naturalHeight });
    c.getContext("2d").drawImage(img, 0, 0);
    window.__src = c;
    return { width: c.width, height: c.height };
  }, `data:${mime};base64,${bytes.toString("base64")}`);
}

// 格線：整張圖每 100 像素一條；放大一小塊時每 20 像素一條、每 100 像素一條粗的。上緣、左緣標座標
function drawGrid([x0, y0, w, h]) {
  const k = Math.max(1, Math.min(6, 1440 / w)), pad = 44;
  const step = k >= 2.5 ? 20 : k >= 1.6 ? 50 : 100;
  const c = Object.assign(document.createElement("canvas"), { width: Math.round(w * k) + pad, height: Math.round(h * k) + pad });
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(window.__src, x0, y0, w, h, pad, pad, w * k, h * k);
  g.font = "13px sans-serif";
  g.textBaseline = "middle";
  const line = (v, horizontal) => {
    const p = Math.round((v - (horizontal ? y0 : x0)) * k) + pad + 0.5;
    g.strokeStyle = v % 100 ? "rgba(230,0,60,.28)" : "rgba(230,0,60,.6)";
    g.beginPath();
    if (horizontal) { g.moveTo(pad, p); g.lineTo(c.width, p); } else { g.moveTo(p, pad); g.lineTo(p, c.height); }
    g.stroke();
    g.fillStyle = "#c00030";
    g.textAlign = horizontal ? "right" : "center";
    g.fillText(String(v), horizontal ? pad - 6 : p, horizontal ? p : pad - 14);
  };
  for (let x = Math.ceil(x0 / step) * step; x <= x0 + w; x += step) line(x, false);
  for (let y = Math.ceil(y0 / step) * step; y <= y0 + h; y += step) line(y, true);
  return c.toDataURL("image/png");
}

// 每個框連同四周放大畫一列，旁邊寫標的字；順便量框裡是不是一片空白
function drawCheck(anchors) {
  const W = 1100, H = 170, cw = 700;
  const c = Object.assign(document.createElement("canvas"), { width: W, height: H * anchors.length });
  const g = c.getContext("2d"), src = window.__src, sg = src.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  const blank = [];
  anchors.forEach((a, i) => {
    const [x, y, w, h] = a.box, top = i * H;
    // 四周留一點，才看得出旁邊是什麼；最多放大 5 倍
    const k = Math.min(5, (cw - 20) / (w * 1.3 + 40), (H - 20) / (h * 1.6 + 16));
    const vw = cw / k, vh = (H - 10) / k, vx = x + w / 2 - vw / 2, vy = y + h / 2 - vh / 2;
    g.save();
    g.beginPath();
    g.rect(0, top + 5, cw, H - 10);
    g.clip();
    g.fillStyle = "#ddd";
    g.fillRect(0, top + 5, cw, H - 10);
    g.drawImage(src, -vx * k, top + 5 - vy * k, src.width * k, src.height * k);
    g.strokeStyle = "#e6003c";
    g.lineWidth = 2;
    g.strokeRect((x - vx) * k, top + 5 + (y - vy) * k, w * k, h * k);
    g.restore();
    g.fillStyle = "#111";
    g.font = "bold 20px sans-serif";
    g.fillText(`${i + 1}. ${a.text}`, cw + 16, top + 70, W - cw - 24);
    g.font = "15px sans-serif";
    g.fillStyle = "#555";
    g.fillText(`[${a.box.join(", ")}]${a.click ? "　可以點" : ""}`, cw + 16, top + 100, W - cw - 24);
    const d = sg.getImageData(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))).data;
    let lo = 255, hi = 0;
    for (let p = 0; p < d.length; p += 4) { const v = 0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (hi - lo < 24) blank.push(a.text);
  });
  return { url: c.toDataURL("image/png"), blank };
}

async function readJson(file) {
  const text = await readFile(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} 不是正確的 JSON：${err.message}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = args._[0];
  if (!file || !args.out || ["name", "area", "labels"].some((k) => k in args && !args[k]) || (args.area && args.labels)) {
    console.error("用法：node label-image.mjs <圖檔> --out <out> [--name 檔名] [--area x,y,寬,高 | --labels labels.json]");
    process.exit(2);
  }
  const mime = MIME[path.extname(file).toLowerCase()];
  if (!mime) throw new Error("圖檔只支援 png、jpg、webp、gif");
  const name = args.name || path.basename(file, path.extname(file));
  if (/[\\/]/.test(name)) throw new Error("--name 只寫檔名，不要有路徑");
  if (RESERVED.includes(name)) throw new Error(`--name 不能用 ${name}：會跟 <out> 裡的 ${name}.json 撞名`);
  const bytes = await readFile(file);
  const target = path.resolve(args.out, `${name}.png`), checkDir = path.resolve(args.out, "label-check");
  const json = target.replace(/\.png$/, ".json");
  if (existsSync(json) && (await readJson(json).catch(() => null))?.by !== MARK) throw new Error(`${json} 不是這支腳本寫的（可能是 capture.mjs 的錨點檔），不覆蓋；換一個 --name`);
  const labels = args.labels ? await readJson(args.labels) : null;

  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const size = await loadImage(page, bytes, mime);
    // 一律存成 png：檢查要讀像素（lib.mjs 的 readPng）
    const png = mime === "image/png" ? bytes : toPng(await page.evaluate(() => window.__src.toDataURL("image/png")));
    if (existsSync(target) && !(await readFile(target)).equals(png)) throw new Error(`${target} 已經有另一張圖了，不覆蓋；換一個 --name`);
    const built = labels && buildLabels(labels, size);
    if (built?.problems.length) throw new Error("標的位置有問題：\n- " + built.problems.join("\n- "));
    const area = args.area ? parseArea(args.area, size) : [0, 0, size.width, size.height];

    await mkdir(checkDir, { recursive: true });
    if (!existsSync(target)) await writeFile(target, png);
    if (!built) {
      const out = path.join(checkDir, `${name}${args.area ? `.${area.join("-")}` : ""}.grid.png`);
      await writeFile(out, toPng(await page.evaluate(drawGrid, area)));
      console.log(`${target}（${size.width}×${size.height}）\n格線圖：${out}`);
      if (size.height > size.width) console.log("這是直的截圖：用手機鏡頭（intro、feature、content、cta），to 一樣寫標好的字");
      return;
    }
    const check = await page.evaluate(drawCheck, built.data.anchors);
    const out = path.join(checkDir, `${name}.check.png`);
    await writeFile(out, toPng(check.url));
    await writeFile(json, JSON.stringify(built.data, null, 2) + "\n");
    console.log(`錨點檔：${json}（${built.data.anchors.length} 段字）\n檢查圖：${out}（打開看，每個紅框都要剛好框住旁邊寫的那段字）`);
    for (const text of check.blank) console.log(`提醒：「${text}」的框裡幾乎是空白，位置標錯了`);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
