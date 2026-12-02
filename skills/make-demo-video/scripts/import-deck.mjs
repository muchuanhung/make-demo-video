#!/usr/bin/env node
// 匯入使用者自己的簡報：PDF 或每頁一張圖，轉成 <out>/deck/page-01.png…，給口述簡報的 slide-image 用。
// 用法：node import-deck.mjs --pdf <簡報.pdf> --out <輸出資料夾>
//       node import-deck.mjs --images <圖片資料夾> --out <輸出資料夾>
// 另外寫 deck/pages.json：每頁的檔名、寬高、那一頁的字（PDF 才有字，給 Claude 寫旁白）。
// 簡報常有內部資料：PDF 在本機的無頭瀏覽器裡用 pdf.js 畫，不連網、不上傳。
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIME, launchBrowser, parseArgs } from "./lib.mjs";

const BOX = [1920, 1080]; // 影片是 1280×720，轉成 1.5 倍才夠清楚
const IMAGE_EXT = Object.keys(MIME);

/** 資料夾裡的圖片照檔名排，檔名裡的數字照大小（slide2 在 slide10 前面）。 */
export function orderImages(names) {
  return names
    .filter((n) => !n.startsWith(".") && IMAGE_EXT.includes(path.extname(n).toLowerCase()))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }));
}

/** 從檔頭讀圖片寬高（png、jpg、webp、gif），看不懂回傳 null。 */
export function imageSize(buf) {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length >= 10 && buf.toString("latin1", 0, 3) === "GIF") return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.length >= 30 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
    const chunk = buf.toString("latin1", 12, 16);
    if (chunk === "VP8X") return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    if (chunk === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L") {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    // 一段一段往下找 SOF（C0–CF，扣掉 C4 霍夫曼表、C8、CC 算術編碼表）
    let i = 2;
    while (i + 9 <= buf.length) {
      if (buf[i] !== 0xff) return null;
      if (buf[i + 1] === 0xff) { i++; continue; } // marker 前面可以有填充的 0xFF
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** PDF 頁面等比例縮放到剛好放進 1920×1080（PDF 是向量圖，放大不會糊）。 */
export function fitBox(width, height) {
  const scale = Math.min(BOX[0] / width, BOX[1] / height);
  return { width: Math.round(width * scale), height: Math.round(height * scale), scale };
}

const pageName = (i, total, ext) => `page-${String(i + 1).padStart(Math.max(2, String(total).length), "0")}${ext}`;

/**
 * build 把每一頁寫進暫存資料夾、回傳頁面清單；全部成功才換掉 deck/ 裡上一次匯入的頁面。
 * 轉到一半失敗時舊的頁面還在；來源就是 deck/ 時也已經先複製出來，不會被刪掉。
 */
export async function replaceDeck(out, source, build) {
  await mkdir(out, { recursive: true });
  const tmp = await mkdtemp(path.join(out, ".deck-"));
  try {
    const pages = await build(tmp);
    const dir = path.join(out, "deck");
    await mkdir(dir, { recursive: true });
    // 清掉上一次的頁面，頁數變少時才不會留下舊的頁
    for (const name of await readdir(dir)) {
      if (/^page-\d+\.(png|jpe?g|webp|gif)$/i.test(name) || name === "pages.json") await rm(path.join(dir, name));
    }
    for (const p of pages) await rename(path.join(tmp, path.basename(p.file)), path.join(out, p.file));
    await writeFile(path.join(dir, "pages.json"), JSON.stringify({ source, pages }, null, 2) + "\n");
    return pages;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** 每頁一張圖：照順序複製成 deck/page-01.<原副檔名>，不重新壓縮。 */
export async function importImages(srcDir, out) {
  const names = orderImages(await readdir(srcDir));
  if (!names.length) throw new Error(`${srcDir} 資料夾裡沒有圖片（支援 ${IMAGE_EXT.map((e) => e.slice(1)).filter((e) => e !== "jpeg").join("、")}）`);
  const sized = [];
  for (const name of names) {
    const size = imageSize(await readFile(path.join(srcDir, name)));
    if (!size) throw new Error(`${name} 讀不出寬高，可能不是圖片或檔案壞了；重新匯出這一頁`);
    sized.push({ name, ...size });
  }
  return replaceDeck(out, path.basename(srcDir), async (tmp) => {
    const pages = [];
    for (const [i, { name, width, height }] of sized.entries()) {
      const file = pageName(i, sized.length, path.extname(name).toLowerCase());
      await copyFile(path.join(srcDir, name), path.join(tmp, file));
      pages.push({ file: `deck/${file}`, source: name, width, height, text: "" });
    }
    return pages;
  });
}

// pdf.js 的檔案（含中日韓字型對照表、標準字型）從 node_modules 供應給瀏覽器，不連外網。
// 用到 PDF 才找：套件沒裝好時 --images 照樣能用
const pdfjsRoot = () => path.dirname(path.dirname(fileURLToPath(import.meta.resolve("pdfjs-dist"))));
const ORIGIN = "http://deck.local";
const JS = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm" };

/** PDF：每一頁畫成一張 PNG（縮放到放進 1920×1080），並取出那一頁的字。 */
export async function importPdf(pdf, out, { browser } = {}) {
  if (!existsSync(pdf)) throw new Error(`找不到 ${pdf}`);
  const data = await readFile(pdf);
  let PDFJS;
  try {
    PDFJS = pdfjsRoot();
  } catch {
    throw new Error("找不到 pdfjs-dist：在本 skill 的資料夾跑 npm install --no-fund --no-audit 再試");
  }
  const own = !browser;
  browser ??= await launchBrowser();
  let page;
  try {
    page = await browser.newPage();
    await page.route(`${ORIGIN}/**`, async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><meta charset=utf-8>" });
      if (pathname === "/deck.pdf") return route.fulfill({ contentType: "application/pdf", body: data });
      const file = path.join(PDFJS, decodeURIComponent(pathname));
      if (!file.startsWith(PDFJS + path.sep) || !existsSync(file)) return route.fulfill({ status: 404, body: "" });
      return route.fulfill({ contentType: JS[path.extname(file)] || "application/octet-stream", body: await readFile(file) });
    });
    await page.goto(`${ORIGIN}/`);
    const opened = await page.evaluate(async () => {
      try {
        const pdfjs = await import("/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = "/build/pdf.worker.mjs";
        const doc = await pdfjs.getDocument({ url: "/deck.pdf", cMapUrl: "/cmaps/", cMapPacked: true, standardFontDataUrl: "/standard_fonts/", wasmUrl: "/wasm/" }).promise;
        window.deck = doc;
        return { pages: doc.numPages };
      } catch (err) {
        return { error: String(err?.message || err) };
      }
    });
    if (opened.error) throw new Error(`${path.basename(pdf)} 讀不出來，確認是 PDF 檔（${opened.error}）`);

    return await replaceDeck(out, path.basename(pdf), async (tmp) => {
      const pages = [];
      for (let n = 1; n <= opened.pages; n++) {
        const raw = await page.evaluate(async (n) => {
          const vp = (await window.deck.getPage(n)).getViewport({ scale: 1 });
          return { width: vp.width, height: vp.height };
        }, n);
        const { width, height, scale } = fitBox(raw.width, raw.height);
        const drawn = await page.evaluate(async ({ n, scale, width, height }) => {
          const p = await window.deck.getPage(n);
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          await p.render({ canvas, viewport: p.getViewport({ scale }), background: "#ffffff" }).promise;
          const items = (await p.getTextContent()).items.map((i) => ({ str: i.str ?? "", eol: Boolean(i.hasEOL), y: i.transform?.[5] ?? null }));
          return { png: canvas.toDataURL("image/png").split(",")[1], items };
        }, { n, scale, width, height });
        const file = pageName(n - 1, opened.pages, ".png");
        await writeFile(path.join(tmp, file), Buffer.from(drawn.png, "base64"));
        pages.push({ file: `deck/${file}`, source: `${path.basename(pdf)} 第 ${n} 頁`, width, height, text: cleanText(joinText(drawn.items)) });
      }
      return pages;
    });
  } finally {
    await page?.close();
    if (own) await browser.close();
  }
}

/** pdf.js 的字串項目接成文字：不是每一行都標 hasEOL，y 座標變了也換行，不同位置的字才不會黏在一起。 */
export function joinText(items) {
  let y = null;
  return items.map((i) => {
    const br = y != null && i.y != null && Math.abs(i.y - y) > 1 ? "\n" : "";
    if (i.y != null) y = i.y;
    return br + i.str + (i.eol ? "\n" : "");
  }).join("");
}

// 每行頭尾的空白拿掉、連續空白併成一個、空行拿掉。
// 不少 PDF 把「一」「頁」存成長得一樣的康熙部首（U+2F00 起），轉回一般漢字；不整段做 NFKC，全形標點才不會變半形
export const cleanText = (s) =>
  s.replace(/[\u2e80-\u2fdf]/g, (c) => c.normalize("NFKC")).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");

/** 比例跟 16:9 差超過 2% 時，影片畫面兩側或上下會補底色。 */
const offRatio = ({ width, height }) => Math.abs(width / height / (16 / 9) - 1) > 0.02;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out || !!args.pdf === !!args.images) {
    console.error("用法：node import-deck.mjs --pdf <簡報.pdf> --out <輸出資料夾>\n      node import-deck.mjs --images <圖片資料夾> --out <輸出資料夾>");
    process.exit(2);
  }
  const out = path.resolve(args.out);
  const pages = args.pdf ? await importPdf(path.resolve(args.pdf), out) : await importImages(path.resolve(args.images), out);
  for (const [i, p] of pages.entries()) {
    const note = offRatio(p) ? "，比例不是 16:9，畫面兩側或上下會補底色" : "";
    console.log(`第 ${i + 1} 頁 → ${p.file}（${p.width}×${p.height}${note}）`);
    if (p.text) console.log(p.text.split("\n").map((l) => `  ${l}`).join("\n"));
  }
  console.log(`簡報匯入完成：${pages.length} 頁，清單在 ${path.join(out, "deck", "pages.json")}。分鏡表每頁用 slide-image，image 寫上面的檔名。`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
