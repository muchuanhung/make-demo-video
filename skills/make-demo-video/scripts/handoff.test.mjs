// 換鏡頭交棒（#60 第 4 項）：真的截一個網頁、在瀏覽器裡畫，確認 stat 的數字、作品卡的 zoom、結尾的 iris 都從上一幕手機停住時的位置接下去。
// 網頁上要接的字塗成紅色方塊，位置從畫面的像素找，不靠播放器自己量的結果。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { launchBrowser, loadStoryboard, loadStyle, buildPlayer } from "./lib.mjs";

const run = promisify(execFile);
const CAPTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "capture.mjs");

let browserOk = false;
try {
  await (await launchBrowser()).close();
  browserOk = true;
} catch {
  // 沒有瀏覽器的機器跳過
}

// 第一段三行，數字在第二行中間：從整段的中心、或用整段的高度接都會差很多
const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>body{margin:0;font:24px/1.4 sans-serif;color:#333;background:#fff} h2{margin:0;padding:0 20px;font-size:24px} b{background:#f00;color:#f00} div{height:900px}</style>
<div></div><h2>資料庫都能連<br>現在有 <b>50+</b> 種資料來源<br>一套就夠</h2>
<div></div><h2><b>中間的段落</b></h2><div></div><h2><b>頁尾聯絡我們</b></h2><div></div>`;

test("換鏡頭交棒：stat 的數字從手機上那個數字放大飛到定位；作品卡往 to 衝進去；結尾的圓從 to 展開；沒有交棒的照舊", { skip: !browserOk && "找不到瀏覽器", timeout: 180000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-handoff-"));
  const server = createServer((_, res) => res.setHeader("content-type", "text/html").end(PAGE));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await launchBrowser();
  try {
    await run(process.execPath, [CAPTURE, `http://127.0.0.1:${server.address().port}/`, "--out", dir, "--mobile", "--full", "--shots", "0", "--name", "p"]);
    const file = path.join(dir, "storyboard.json");
    await writeFile(file, JSON.stringify({ scenes: [
      { shot: "feature", heading: "看", image: "p-full.png", to: "種資料來源" },
      { shot: "stat", heading: "種資料來源", value: "50+" },
      { shot: "feature", heading: "中間", image: "p-full.png", to: "中間的段落" },
      { shot: "card", heading: "作品", label: "A" },
      { shot: "cta", heading: "來用", image: "p-full.png", to: "頁尾聯絡我們" },
      { shot: "outro", heading: "結尾" },
      { shot: "stat", heading: "沒交棒", value: "12" },
    ] }));
    const board = await loadStoryboard(file);
    const near = (a, b, msg) => assert.ok(Math.abs(a.x - b.x) < 3 && Math.abs(a.y - b.y) < 3, `${msg}：${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

    // screenplay 的幕有內縮：圓心和衝進去的中心要照幕自己的大小換算
    // 手機轉 3.5 度，screenplay 的幕自己再轉 -0.8 度
    for (const [style, deg] of [["studio", 3.5], ["screenplay", 2.7]]) {
      const tilt = (deg * Math.PI) / 180;
      const html = path.join(dir, `${style}.html`);
      await writeFile(html, await buildPlayer(board, await loadStyle(style)));
      const open = async () => {
        const page = await browser.newPage({ viewport: { width: board.width, height: board.height } });
        await page.goto("file://" + html);
        await page.evaluate(() => window.ready);
        return page;
      };
      const page = await open();
      const at = (i, dt, p = page) => p.evaluate(([i, dt]) => window.seek(window.timeline[i].start + dt), [i, dt]);
      const scene = (i) => `#stage > section.scene:nth-of-type(${i + 1})`;
      // 上一幕最後一格，紅色方塊在畫面上的中心與高度（手機是斜的，從外接框換算回沒轉過的高度）
      const red = async (i) => {
        await at(i, board.scenes[i].seconds - 0.001);
        const png = PNG.sync.read(await page.screenshot());
        let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
        for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
          const o = (y * png.width + x) * 4;
          if (png.data[o] > 230 && png.data[o + 1] < 40 && png.data[o + 2] < 40) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
        }
        assert.ok(x1 > 0, `${style} 第 ${i + 1} 幕最後一格看得到紅色方塊`);
        const c = Math.cos(tilt), s = Math.sin(tilt);
        return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, h: ((y1 - y0) * c - (x1 - x0) * s) / (c * c - s * s) };
      };
      // 某一幕的 clip-path／transform-origin 百分比換成畫面上的點
      const point = (i, prop, dt, on = i) => at(on, dt).then(() => page.evaluate(([sel, prop]) => {
        const n = document.querySelector(sel);
        const [, x, y] = n.style[prop].match(/([\d.]+)% ([\d.]+)%\)?$/).map(Number);
        // 在幕裡同一個百分比的地方放一個點，量它在畫面上的位置（幕可能內縮、歪斜）；衝進去的縮放和它的中心先拿掉
        n.style.transform = n.style.transformOrigin = "";
        const dot = Object.assign(document.createElement("i"), { style: `position:absolute;left:${x}%;top:${y}%;width:0;height:0` });
        n.append(dot);
        const r = dot.getBoundingClientRect();
        dot.remove();
        return { x: r.left, y: r.top };
      }, [scene(i), prop]));
      const num = (i) => page.evaluate((sel) => {
        const n = document.querySelector(sel), range = document.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height, transform: n.style.transform, text: n.textContent };
      }, `${scene(i)} .num`);

      // stat：一開始蓋在手機上的「50+」、一樣高，0.6 秒後回到原位
      const n = await red(0);
      await at(1, 0);
      const first = await num(1);
      near(first, n, `${style}：數字一開始蓋在手機上那個數字`);
      assert.ok(Math.abs(first.h - n.h) < 1.5, `${style}：一樣高 ${first.h} vs ${n.h}`);
      near(await point(1, "clipPath", 0.1), n, `${style}：stat 的圓從那個數字展開`);
      await at(1, 0.7);
      const done = await num(1);
      assert.deepEqual([done.transform, done.text], ["", "50+"], "飛完停在原位，直接是最後的值");

      near(await point(2, "transformOrigin", 0.09, 3), await red(2), `${style}：作品卡往 to 衝進去`);
      near(await point(5, "clipPath", 0.1), await red(4), `${style}：結尾的圓從 to 展開`);

      // 沒有交棒的 stat（上一幕不是手機）：照原本從 0 跳
      await at(6, 0.3);
      assert.notEqual((await num(6)).text, "12", "沒交棒的數字照原本從 0 跳上來");

      // 重開一頁、直接跳到換幕之後：量完要把上一幕收起來；畫面縮成一半時位移要一樣
      const half = await open();
      await half.evaluate(() => { const s = document.querySelector("#stage"); s.style.transformOrigin = "0 0"; s.style.transform = "scale(0.5)"; });
      await at(1, 0.5, half);
      assert.equal(await half.evaluate((sel) => document.querySelector(sel).classList.contains("on"), scene(0)), false, "量完上一幕要收起來");
      const moves = (p) => p.evaluate((sel) => document.querySelector(sel).style.transform.match(/-?[\d.]+/g).map(Number), `${scene(1)} .num`);
      await at(1, 0.5);
      const [a, b] = [await moves(page), await moves(half)];
      assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 0.5), `畫面縮放時位移一樣：${a} vs ${b}`);
      await half.close();
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
