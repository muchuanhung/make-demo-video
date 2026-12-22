// 點一下（#60 第 3 項的簡化版）：在瀏覽器裡量，確認觸控點蓋在 to 上、按下去有光圈、最後一格收乾淨。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { launchBrowser, loadStoryboard, loadStyle, buildPlayer } from "./lib.mjs";

let browserOk = false;
try {
  await (await launchBrowser()).close();
  browserOk = true;
} catch {
  // 沒有瀏覽器的機器跳過
}

test("點一下：觸控點在 to 那段字的右下角，按下去有光圈，捲動時與最後一格都看不到", { skip: !browserOk && "找不到瀏覽器", timeout: 60000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-tap-"));
  const browser = await launchBrowser();
  try {
    // 要點的按鈕塗成紅色，位置從畫面像素找，不靠播放器自己算的座標
    const [x, y, w, h] = [220, 1500, 120, 40];
    const png = new PNG({ width: 390, height: 3000 });
    png.data.fill(255);
    for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) { const o = (r * 390 + c) * 4; png.data[o + 1] = png.data[o + 2] = 0; }
    await writeFile(path.join(dir, "p.png"), PNG.sync.write(png));
    await writeFile(path.join(dir, "p.json"), JSON.stringify({ width: 390, height: 3000, scale: 1, anchors: [{ text: "立即下載", y: y / 3000, box: [x, y, w, h], click: true }] }));
    const file = path.join(dir, "storyboard.json");
    await writeFile(file, JSON.stringify({ scenes: [{ shot: "hook", heading: "開場" }, { shot: "feature", heading: "下載", image: "p.png", to: "立即下載" }] }));
    const board = await loadStoryboard(file);
    await writeFile(path.join(dir, "p.html"), await buildPlayer(board, await loadStyle("studio")));
    const page = await browser.newPage({ viewport: { width: board.width, height: board.height } });
    await page.goto("file://" + path.join(dir, "p.html"));
    await page.evaluate(() => window.ready);
    const at = (lt) => page.evaluate((lt) => {
      const s = window.timeline[1];
      window.seek(lt == null ? s.start + s.dur - 0.001 : s.start + s.delay + lt);
      const get = (sel) => { const n = document.querySelector(sel), r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, opacity: Number(getComputedStyle(n).opacity) }; };
      return { dot: get(".tap-dot"), ring: get(".tap-ring") };
    }, lt);
    const t = board.scenes[1].tap.at;

    const press = await at(t + 0.05);
    assert.ok(press.dot.opacity === 1 && press.ring.opacity > 0.5, "按下去：點和光圈都看得到");
    const before = await at(t - 0.01);
    assert.ok(press.dot.w < before.dot.w * 0.9, "按下去時觸控點縮小");
    const moving = await at(t - 0.3);
    assert.deepEqual([moving.dot.opacity, moving.ring.opacity], [0, 0], "還在捲的時候不出現");
    assert.ok((await at(t + 0.3)).ring.w > press.ring.w * 1.3, "光圈往外放大");
    assert.equal((await at(t + 0.33)).dot.opacity, 0, "觸控點 0.33 秒內淡掉，字露出來");
    assert.equal((await at(t + 0.5)).ring.opacity, 0, "0.5 秒後收乾淨");
    const end = await at(null);
    assert.deepEqual([end.dot.opacity, end.ring.opacity], [0, 0], "最後一格收乾淨（交棒從這一格接）");

    const shot = PNG.sync.read(await page.screenshot());
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let r = 0; r < shot.height; r++) for (let c = 0; c < shot.width; c++) {
      const o = (r * shot.width + c) * 4;
      if (shot.data[o] > 230 && shot.data[o + 1] < 40 && shot.data[o + 2] < 40) { x0 = Math.min(x0, c); x1 = Math.max(x1, c + 1); y0 = Math.min(y0, r); y1 = Math.max(y1, r + 1); }
    }
    assert.ok(x1 > 0, "最後一格看得到按鈕");
    // 手機轉 3.5 度：從外接框換算回沒轉過的寬高，右下角再轉回畫面上
    const c = Math.cos((3.5 * Math.PI) / 180), s = Math.sin((3.5 * Math.PI) / 180), W = x1 - x0, H = y1 - y0, d = c * c - s * s;
    const bw = (W * c - H * s) / d, bh = (H * c - W * s) / d;
    const corner = { x: (x0 + x1) / 2 + (bw * c - bh * s) / 2, y: (y0 + y1) / 2 + (bw * s + bh * c) / 2 };
    for (const n of [press.dot, press.ring]) assert.ok(Math.abs(n.x - corner.x) < 2 && Math.abs(n.y - corner.y) < 2, `點在字的右下角：${n.x},${n.y} vs ${corner.x},${corner.y}`);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});
