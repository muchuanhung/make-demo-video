// 匯入自己的簡報（import-deck.mjs）的測試：node --test scripts/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

import { orderImages, imageSize, fitBox, importImages, importPdf, cleanText, joinText, replaceDeck } from "./import-deck.mjs";
import { launchBrowser } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const png = (w, h) => PNG.sync.write(new PNG({ width: w, height: h }));

test("orderImages：只留圖片，照檔名裡的數字排（slide2 在 slide10 前面）", () => {
  assert.deepEqual(
    orderImages(["slide10.png", "notes.txt", "slide2.JPG", "slide1.webp", ".DS_Store", "cover.gif"]),
    ["cover.gif", "slide1.webp", "slide2.JPG", "slide10.png"],
  );
});

test("imageSize：讀 png、jpg、webp、gif 的寬高，看不懂回傳 null", async () => {
  assert.deepEqual(imageSize(png(40, 30)), { width: 40, height: 30 });
  // 最小的 JPEG：SOI、一段 APP0、SOF0（高 2、寬 3）
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x03, 0x01, 0x01, 0x11, 0x00]);
  assert.deepEqual(imageSize(jpg), { width: 3, height: 2 });
  // marker 前面可以有多個 0xFF 填充位元組
  const padded = Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x03, 0x01, 0x01, 0x11, 0x00]);
  assert.deepEqual(imageSize(padded), { width: 3, height: 2 });
  const gif = Buffer.from("GIF89a\x05\x00\x07\x00", "latin1");
  assert.deepEqual(imageSize(gif), { width: 5, height: 7 });
  // VP8X：寬高各存 24 位元、減 1
  const webp = Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBPVP8X", "latin1"), Buffer.alloc(8), Buffer.from([0x7f, 0x07, 0x00, 0x37, 0x04, 0x00])]);
  assert.deepEqual(imageSize(webp), { width: 1920, height: 1080 });
  assert.equal(imageSize(Buffer.from("not an image")), null);
});

test("fitBox：PDF 頁面等比例縮放到剛好放進 1920×1080（向量圖，放大不會糊）", () => {
  assert.deepEqual(fitBox(960, 540), { width: 1920, height: 1080, scale: 2 });
  assert.deepEqual(fitBox(1024, 768), { width: 1440, height: 1080, scale: 1080 / 768 });
  assert.deepEqual(fitBox(612, 792), { width: 835, height: 1080, scale: 1080 / 792 });
});

test("importImages：照順序複製成 deck/page-01…，寫 pages.json；舊的頁面先清掉", async () => {
  const src = await mkdtemp(path.join(tmpdir(), "deck-src-"));
  const out = await mkdtemp(path.join(tmpdir(), "deck-out-"));
  try {
    await writeFile(path.join(src, "slide10.png"), png(400, 300));
    await writeFile(path.join(src, "slide2.png"), png(1600, 900));
    await writeFile(path.join(src, "readme.txt"), "x");
    await mkdir(path.join(out, "deck"));
    await writeFile(path.join(out, "deck", "page-03.png"), png(1, 1));
    const pages = await importImages(src, out);
    assert.deepEqual(pages, [
      { file: "deck/page-01.png", source: "slide2.png", width: 1600, height: 900, text: "" },
      { file: "deck/page-02.png", source: "slide10.png", width: 400, height: 300, text: "" },
    ]);
    assert.deepEqual((await readdir(path.join(out, "deck"))).sort(), ["page-01.png", "page-02.png", "pages.json"]);
    assert.deepEqual(JSON.parse(await readFile(path.join(out, "deck", "pages.json"), "utf8")).pages, pages);
  } finally {
    await rm(src, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
});

test("importImages：資料夾裡沒有圖片、圖片讀不出寬高時說清楚", async () => {
  const src = await mkdtemp(path.join(tmpdir(), "deck-src-"));
  const out = await mkdtemp(path.join(tmpdir(), "deck-out-"));
  try {
    await writeFile(path.join(src, "notes.txt"), "x");
    await assert.rejects(importImages(src, out), /資料夾裡沒有圖片.*png、jpg、webp、gif/);
    await writeFile(path.join(src, "broken.png"), "不是 png");
    await assert.rejects(importImages(src, out), /broken\.png.*讀不出寬高/);
  } finally {
    await rm(src, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
});

test("importPdf：每一頁轉成一張圖，記下寬高與那一頁的字", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "deck-pdf-"));
  const browser = await launchBrowser();
  try {
    // 用瀏覽器印出一份 3 頁、16:9 的 PDF 當素材
    const page = await browser.newPage();
    // 頁尾用絕對定位：pdf.js 不會在它前面標換行，要靠 y 座標分行
    const slide = (t) => `<section style="position:relative;height:540px;page-break-after:always;font:40px sans-serif">${t}<div style="position:absolute;bottom:20px;font-size:16px">內部資料</div></section>`;
    await page.setContent(`<style>@page{size:960px 540px;margin:0}body{margin:0}</style>${slide("第一頁 Hello")}${slide("第二頁 營收")}${slide("第三頁 謝謝")}`);
    const pdf = path.join(dir, "deck.pdf");
    await writeFile(pdf, await page.pdf({ width: "960px", height: "540px", printBackground: true }));
    await page.close();

    const pages = await importPdf(pdf, dir, { browser });
    assert.deepEqual(pages.map((p) => [p.file, p.width, p.height]), [
      ["deck/page-01.png", 1920, 1080],
      ["deck/page-02.png", 1920, 1080],
      ["deck/page-03.png", 1920, 1080],
    ]);
    assert.deepEqual(pages.map((p) => p.text), ["第一頁 Hello\n內部資料", "第二頁 營收\n內部資料", "第三頁 謝謝\n內部資料"]);
    assert.deepEqual(imageSize(await readFile(path.join(dir, "deck", "page-02.png"))), { width: 1920, height: 1080 });
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("importPdf：檔案不是 PDF 時說清楚", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "deck-pdf-"));
  const browser = await launchBrowser();
  try {
    await copyFile(path.join(here, "../cuts/narrated-slides/thumb.png"), path.join(dir, "deck.pdf"));
    await assert.rejects(importPdf(path.join(dir, "deck.pdf"), dir, { browser }), /deck\.pdf.*讀不出來.*PDF/);
    await assert.rejects(importPdf(path.join(dir, "missing.pdf"), dir, { browser }), /找不到.*missing\.pdf/);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("cleanText：康熙部首轉回一般漢字，全形標點不動，空白與空行收掉", () => {
  assert.equal(cleanText("  第⼀⾴，營收   成長\n\n  ⼆成。 "), "第一頁，營收 成長\n二成。");
});

test("joinText：有標換行照換；沒標但 y 座標變了也換行，同一行的字不拆開", () => {
  const items = [
    { str: "新客戶 340 家", eol: false, y: 300 },
    { str: "ACME 季報", eol: false, y: 500 },
    { str: "2026", eol: false, y: 500.4 },
    { str: "內部資料", eol: true, y: 20 },
    { str: "", eol: false, y: null },
    { str: "下一行", eol: false, y: 10 },
  ];
  assert.equal(joinText(items), "新客戶 340 家\nACME 季報2026\n內部資料\n\n下一行");
});

test("importImages：從上一次匯入的 deck 資料夾重新匯入，不會先把來源刪掉", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "deck-out-"));
  try {
    await mkdir(path.join(out, "deck"));
    await writeFile(path.join(out, "deck", "page-01.png"), png(160, 90));
    await writeFile(path.join(out, "deck", "page-02.png"), png(40, 30));
    const pages = await importImages(path.join(out, "deck"), out);
    assert.deepEqual(pages.map((p) => [p.file, p.width]), [["deck/page-01.png", 160], ["deck/page-02.png", 40]]);
    assert.deepEqual(imageSize(await readFile(path.join(out, "deck", "page-02.png"))), { width: 40, height: 30 });
    assert.deepEqual((await readdir(out)).sort(), ["deck"], "暫存資料夾要清掉");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("replaceDeck：轉到一半失敗時，上一次匯入的頁面與 pages.json 原封不動", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "deck-out-"));
  try {
    await mkdir(path.join(out, "deck"));
    await writeFile(path.join(out, "deck", "page-01.png"), png(2, 2));
    await writeFile(path.join(out, "deck", "pages.json"), "{}");
    await assert.rejects(replaceDeck(out, "x.pdf", async (tmp) => {
      await writeFile(path.join(tmp, "page-01.png"), png(9, 9));
      throw new Error("第 2 頁畫不出來");
    }), /第 2 頁畫不出來/);
    assert.deepEqual((await readdir(path.join(out, "deck"))).sort(), ["page-01.png", "pages.json"]);
    assert.deepEqual(imageSize(await readFile(path.join(out, "deck", "page-01.png"))), { width: 2, height: 2 });
    assert.deepEqual((await readdir(out)).sort(), ["deck"], "暫存資料夾要清掉");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
