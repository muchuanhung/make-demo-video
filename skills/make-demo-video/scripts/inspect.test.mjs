// 算出來的畫面檢查（inspect.mjs）：判斷用的純函式，以及真的開瀏覽器跑 frames.mjs／render.mjs 的整條流程
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { textProblems, lookProblems, inspectTimes, transitionTimes, whereOf, measureLook } from "./inspect.mjs";
import { launchBrowser, loadStoryboard, loadStyle, buildPlayer } from "./lib.mjs";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const frame = { left: 0, top: 0, right: 1280, bottom: 720 };
const rect = (left, top, right, bottom) => ({ left, top, right, bottom });

test("textProblems：字超出畫面、被外框切到才提醒；1.5px 內的誤差不算；同一幕的同一段字只提醒一次，別幕的照樣提醒", () => {
  const items = [
    { text: "在畫面裡", lines: [rect(100, 100, 300, 150)], clips: [] },
    { text: "差一點點", lines: [rect(-1, 100, 300, 150)], clips: [] },
    { text: "跑出上面", lines: [rect(100, -33, 900, 60)], clips: [] },
    { text: "被卡片切到", lines: [rect(100, 200, 500, 260)], clips: [rect(90, 190, 400, 300)] },
  ];
  const seen = new Set();
  const out = textProblems({ frame, items }, "第 2 幕（hook）1.00 秒", seen, { row: 1 });
  assert.equal(out.length, 2);
  assert.match(out[0], /^第 2 幕（hook）1\.00 秒：「跑出上面」跑出畫面上面 33px；字太多就刪字或拆成兩幕$/);
  assert.match(out[1], /「被卡片切到」被外框切掉右邊 100px/);
  assert.deepEqual(textProblems({ frame, items }, "同一幕的下一格", seen, { row: 1 }), [], "同一幕提醒過的字不再提醒");
  assert.equal(textProblems({ frame, items }, "第 5 幕", seen, { row: 4 }).length, 2, "別幕有一樣的字照樣提醒");
  assert.match(textProblems({ frame, items: [items[2]] }, "手機幕", new Set(), { row: 0, phone: true })[0], /手機太大就調 phoneScale 或換 layout/);
});

test("lookProblems：to 的字露出不到九成時說是捲過頭、還沒捲到、還是手機超出畫面；被標題蓋住也提醒", () => {
  const screen = rect(800, 40, 1200, 680);
  const where = { text: "定價方案", where: "第 3 幕（cta）5.00 秒" };
  const at = (look, extra = {}) => lookProblems({ look, screen, frame, covers: [], ...extra }, where);
  assert.deepEqual(at(rect(820, 200, 1000, 230)), [], "整段在螢幕裡");
  assert.match(at(rect(820, -10, 1000, 20))[0], /只露出 0%，字在手機螢幕上方（捲過頭了）/);
  assert.match(at(rect(820, 670, 1000, 700))[0], /只露出 33%，字在手機螢幕下方（還沒捲到）/);
  assert.match(at(rect(820, 650, 1000, 690))[0], /只露出 75%，字在手機螢幕下方/, "露出七成五也算看不清楚");
  const tall = rect(800, 100, 1200, 960);
  assert.match(at(rect(820, 800, 1000, 830), { screen: tall })[0], /只露出 0%，手機超出畫面下面，字在畫面外；調小 phoneScale 或換 layout/);
  // 藏在左右兩邊看錨點在截圖上的位置（x 超出 0–1），不看螢幕上的框
  const off = lookProblems({ look: rect(600, 200, 790, 230), screen, frame, covers: [] }, { ...where, box: [-0.6, 0.15, -0.1, 0.16] });
  assert.match(off[0], /只露出 0%，這段字在網頁左右兩邊的畫面外.*to 換一段看得到的字/);
  assert.match(lookProblems({ look: rect(1100, -40, 1210, -10), screen, frame, covers: [] }, { ...where, box: [0.5, 0.4, 0.98, 0.41] })[0], /捲過頭了/, "靠右的字捲過頭，不說成左右藏起來");
  assert.match(at(rect(820, 200, 1000, 230), { covers: [rect(810, 180, 900, 260)] })[0], /有 44% 被畫面上的字蓋住/);
  // 動態島不跟著 phoneScale 縮：手機縮很小時，停在螢幕上方的字會被它蓋住
  assert.match(at(rect(820, 50, 1000, 80), { island: rect(900, 45, 1000, 70) })[0], /有 37% 被手機的動態島蓋住；調大 phoneScale 或換 layout/);
  assert.deepEqual(at(rect(820, 50, 1000, 80), { island: rect(900, 45, 1000, 52) }), [], "只碰到一點點不算");
  // 字太小：一行的高度低於 14px 就提醒（只提醒，不擋）；換行的字用行數換算一行多高
  assert.match(at(rect(820, 200, 1000, 211))[0], /to「定價方案」在畫面上一行只有 11px 高，看不清楚；layout 改 big 推近、調大 phoneScale，或 to 換成大一點的字/);
  assert.deepEqual(at(rect(820, 200, 1000, 214)), [], "14px 剛好可以");
  assert.match(at(rect(820, 200, 1000, 213.8))[0], /一行只有 13px 高/, "差一點點也不要印成 14px，看起來像 14 也被擋");
  assert.match(lookProblems({ look: rect(820, 200, 1000, 224), screen, frame, covers: [] }, { ...where, lines: 2 })[0], /一行只有 12px 高/);
  assert.match(at(rect(820, -10, 1000, 2))[0], /捲過頭了/, "看不到時先說看不到，不說字小");
  assert.deepEqual(lookProblems(null, where), [], "量不到（截圖沒載好）時不提醒");
});

test("inspectTimes：每一幕最後一格量字，旁白頁加每句字幕的中間；手機幕在到達 to（加上動畫晚開始的 delay、至少等進場停好）與最後一格量 look", () => {
  const timeline = [{ start: 0, dur: 2 }, { start: 2, dur: 4 }, { start: 6, dur: 3, delay: 0.12, trDur: 0.2 }];
  const scenes = [{}, { subs: [{ at: 0.5, end: 1.5 }, { at: 3.6, end: 4 }] }, { look: { at: 0.45 } }];
  assert.deepEqual(inspectTimes(timeline, scenes).map((p) => [p.index, +p.t.toFixed(3), p.texts ? "字" : "look"]), [
    [0, 1.95, "字"], [1, 3, "字"], [1, 5.8, "字"], [1, 5.95, "字"], [2, 7.47, "look"], [2, 8.95, "字"], [2, 8.95, "look"],
  ]);
  // toggle 的 look.at 是 0：等轉場和進場停好（0.5 秒）再量，不量在手機滑進來的中間
  const toggle = inspectTimes([{ start: 4, dur: 2, delay: 0.12, trDur: 0.2 }], [{ look: { at: 0 } }]).filter((p) => p.look);
  assert.deepEqual(toggle.map((p) => +p.t.toFixed(3)), [4.62, 5.95]);
});

test("transitionTimes：每個換幕取前 0.1 秒、轉場中間、轉場和進場停好之後（加上 delay），不超出那一幕和影片", () => {
  const timeline = [{ start: 0, dur: 2, tr: "cut", trDur: 0 }, { start: 2, dur: 2, tr: "wipe", trDur: 0.4 }, { start: 4, dur: 2, tr: "blur", trDur: 0.2, delay: 0.12 }, { start: 6, dur: 0.1, tr: "cut", trDur: 0 }];
  assert.deepEqual(transitionTimes(timeline, 6.1).map((x) => [x.index, x.tr, x.times.map((t) => +t.toFixed(3))]), [
    [1, "wipe", [1.9, 2.2, 2.5]],
    [2, "blur", [3.9, 4.1, 4.62]],
    [3, "cut", [5.9, 6, 6.05]],
  ]);
  assert.equal(whereOf({ row: 4, shot: "toggle" }, 6, 3.456), "第 5 幕（toggle）3.46 秒");
});

let browserOk = false;
try {
  await (await launchBrowser()).close();
  browserOk = true;
} catch {
  // 沒有瀏覽器的機器跳過
}
const opts = { skip: !browserOk && "找不到瀏覽器", timeout: 180000 };

/** 一張 390×h 的長截圖和它的錨點檔（字的位置用比例寫在 anchors）。 */
async function fakePage(dir, name, h, anchors) {
  const png = new PNG({ width: 390, height: h });
  png.data.fill(240);
  await writeFile(path.join(dir, `${name}.png`), PNG.sync.write(png));
  const list = anchors.map(([text, y]) => ({ text, y: Math.round((y / h) * 10000) / 10000, box: [20, Math.round(y), 200, 30] }));
  await writeFile(path.join(dir, `${name}.json`), JSON.stringify({ width: 390, height: h, scale: 1, anchors: list }));
}

test("frames.mjs：算出來的畫面有問題時併進 lint.json，幕號照分鏡表；捲到頁尾的 cta 不誤報；另存轉場總表；render.mjs 算圖前也印出來", opts, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-inspect-"));
  try {
    // 很長的手機截圖（390×12000）：toggle 切換後停住不動，to 的字到最後一格還在螢幕裡（#76）；頁尾的字給 cta
    await fakePage(dir, "long", 12000, [["中間的段落", 6000], ["頁尾聯絡我們", 11000]]);
    await fakePage(dir, "page", 4000, [["中間的段落", 2000]]);
    // 藏在網頁左邊外面的字（輪播的上一張）
    const hidden = JSON.parse(await readFile(path.join(dir, "page.json"), "utf8"));
    hidden.anchors.push({ text: "藏在左邊的字", y: 0.3, box: [-300, 1200, 200, 30] });
    // 排成兩行的字：框有 30px 高，一行只剩一半，縮進手機後太小
    hidden.anchors.push({ text: "排成兩行的段落", y: 0.6, box: [20, 2400, 200, 30], lines: 2 });
    await writeFile(path.join(dir, "page.json"), JSON.stringify(hidden));
    const board = path.join(dir, "storyboard.json");
    await writeFile(board, JSON.stringify({ scenes: [
      { shot: "hook", heading: "開場" },
      // toggle 展開成兩個半幕：後面每一幕的 row 跟展開後的位置差一格
      { shot: "toggle", heading: "切換", image: "long.png", after: "long.png", to: "中間的段落" },
      { shot: "feature", heading: "看中間", image: "page.png", to: "中間的段落", beats: 6 }, // 6 拍：停在 to 的時間夠讀，這一幕不該有任何提醒
      // cta 預設 blur 轉場、手機比畫面高：捲到頁尾的途中會經過畫面外，停好之後字在畫面裡，不能提醒
      { shot: "cta", heading: "聯絡我們", image: "long.png", to: "頁尾聯絡我們", beats: 6 },
      { shot: "feature", heading: "看藏起來的字", image: "page.png", to: "藏在左邊的字" },
      // 兩個半幕都看不到 to 的字：同一幕只提醒一次
      { shot: "toggle", heading: "切換藏起來的字", image: "page.png", after: "page.png", to: "藏在左邊的字" },
      { shot: "hook", heading: "很長的標語第一行\n第二行\n第三行\n第四行\n第五行\n第六行\n第七行\n第八行\n第九行" },
      // 終端機視窗名稱很長：text-overflow: ellipsis 是刻意截斷，不提醒
      { kind: "terminal", seconds: 1, name: "一個非常非常長的終端機視窗名稱".repeat(6), lines: [{ text: "npm test" }] },
      { shot: "feature", heading: "兩行的字", image: "page.png", to: "排成兩行的段落" },
    ] }));
    const out = path.join(dir, "frames");
    const { stdout } = await run("node", [path.join(here, "frames.mjs"), "--storyboard", board, "--style", "studio", "--out", out]);
    const lint = JSON.parse(await readFile(path.join(out, "lint.json"), "utf8"));
    const msgs = lint.map((w) => w.message);
    const all = msgs.join("\n");
    assert.ok(!msgs.some((m) => /to「中間的段落」/.test(m)), "很長的截圖用 toggle，切換後那半幕到最後一格 to 還在螢幕裡：" + all);
    assert.ok(lint.some((w) => w.row === 4 && /^第 5 幕（feature）.*to「藏在左邊的字」只露出 0%，這段字在網頁左右兩邊/.test(w.message)), all);
    assert.equal(lint.filter((w) => w.row === 5 && /to「藏在左邊的字」/.test(w.message)).length, 1, "toggle 兩個半幕都看不到時只提醒一次：" + all);
    assert.ok(lint.some((w) => w.row === 6 && /^第 7 幕（hook）.*「很長的標語第一行」跑出畫面上面/.test(w.message)), all);
    assert.ok(lint.some((w) => w.row === 8 && /^第 9 幕（feature）.*to「排成兩行的段落」在畫面上一行只有 1\dpx 高/.test(w.message)), "錨點記了幾行，一行的高度要除下去：" + all);
    assert.ok(!msgs.some((m) => /一行只有/.test(m) && !/排成兩行的段落/.test(m)), "一行的字夠大時不提醒：" + all);
    assert.ok(!msgs.some((m) => /頁尾聯絡我們|終端機視窗名稱|第 3 幕/.test(m)), "cta 停好後看得到、ellipsis、停在螢幕上方 22% 的字都不提醒：" + all);
    assert.match(stdout, /這段字在網頁左右兩邊/);
    const sheet = PNG.sync.read(readFileSync(path.join(out, "transitions.png")));
    assert.ok(sheet.width > 1000 && sheet.height > 8 * 180, `轉場總表 ${sheet.width}×${sheet.height}：九個換幕各一列`);

    const r = await run("node", [path.join(here, "render.mjs"), "--storyboard", board, "--style", "studio", "--out", dir, "--fps", "5", "--pages", "1", "--no-gif", "--no-open"]);
    assert.match(r.stdout, /這段字在網頁左右兩邊/);
    assert.match(r.stdout, /跑出畫面上面/);
    assert.ok((await stat(path.join(dir, "demo.mp4"))).size > 0, "提醒不擋算圖");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("快速導覽的手機停住時不動：toggle 切換後、沒有關鍵格的手機幕都不捲，最後一格 to 的字還在螢幕裡、沒被動態島蓋住；to 在頁面最頂端時提醒動態島，手機縮很小時提醒字太小", opts, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-toggle-"));
  const browser = await launchBrowser();
  try {
    await fakePage(dir, "long", 12000, [["頂端的標誌", 4], ["中間的段落", 6000]]);
    await fakePage(dir, "short", 3000, [["中間的段落", 1500]]);
    const file = path.join(dir, "storyboard.json");
    await writeFile(file, JSON.stringify({ scenes: [
      { shot: "toggle", heading: "長的", image: "long.png", after: "long.png", to: "中間的段落" },
      { shot: "toggle", heading: "短的", image: "short.png", after: "short.png", to: "中間的段落" },
      { shot: "toggle", heading: "小手機", image: "long.png", after: "long.png", to: "中間的段落", phoneScale: 0.5 },
      // 直接寫 kind: phone、沒有關鍵格：播放器預設也停在原地
      { kind: "phone", seconds: 2, image: "long.png" },
      // 頁面最頂端的字捲不上去，停在螢幕最上面，被動態島蓋住
      { shot: "feature", heading: "頂端", image: "long.png", to: "頂端的標誌" },
    ] }));
    const board = await loadStoryboard(file);
    await writeFile(path.join(dir, "p.html"), await buildPlayer(board, await loadStyle("studio")));
    const page = await browser.newPage({ viewport: { width: board.width, height: board.height } });
    await page.goto("file://" + path.join(dir, "p.html"));
    await page.evaluate(() => window.ready);
    // 切換後的半幕（展開後第 2、4 幕）：開頭和最後一格的捲動量，換算成幾個螢幕高度
    const scrolled = (index) => page.evaluate(async (i) => {
      const { start, dur } = window.timeline[i];
      const scene = document.querySelectorAll("#stage > section.scene")[i];
      const screen = scene.querySelector(".screen"), img = screen.querySelector("img");
      const ty = async (t) => { await window.seek(t); return new DOMMatrix(getComputedStyle(img).transform).m42; };
      return (await ty(start) - await ty(start + dur - 0.001)) / screen.clientHeight;
    }, index);
    // 最後一格量 to：用畫面檢查同一套量法
    const endLook = async (index) => {
      const { start, dur } = await page.evaluate((i) => window.timeline[i], index);
      await page.evaluate((t) => window.seek(t), start + dur - 0.05);
      const { box, text } = board.scenes[index].look;
      return lookProblems(await page.evaluate(measureLook, { index, box }), { text, where: `第 ${index} 幕`, box });
    };
    for (const [index, name] of [[1, "12000 高"], [3, "3000 高"]]) {
      const d = await scrolled(index);
      assert.ok(Math.abs(d) < 0.001, `${name}：切換後捲了 ${d.toFixed(3)} 個螢幕高度，停住時要完全不動`);
      assert.deepEqual(await endLook(index), [], `${name}：最後一格 to 的字要整段露出`);
    }
    assert.match((await endLook(5))[0] ?? "", /一行只有 \d+px 高，看不清楚/, "phoneScale 0.5：截圖縮成一半，字太小要提醒");
    assert.match((await endLook(7))[0] ?? "", /被手機的動態島蓋住/, "頁面最頂端的字停在動態島底下，要提醒");
    const plain = await scrolled(6);
    assert.ok(Math.abs(plain) < 0.001, `沒有關鍵格的手機幕捲了 ${plain.toFixed(3)} 個螢幕高度，停住時要完全不動`);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("measureLook：量的時候拿掉手機的轉角（轉過的外接框會把露出比例算高），量完放回去", opts, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-look-"));
  const browser = await launchBrowser();
  try {
    await fakePage(dir, "page", 4000, [["中間的段落", 2000]]);
    const file = path.join(dir, "storyboard.json");
    await writeFile(file, JSON.stringify({ scenes: [{ shot: "feature", heading: "看中間", image: "page.png", to: "中間的段落" }] }));
    const board = await loadStoryboard(file);
    await writeFile(path.join(dir, "p.html"), await buildPlayer(board, await loadStyle("studio")));
    const page = await browser.newPage({ viewport: { width: board.width, height: board.height } });
    await page.goto("file://" + path.join(dir, "p.html"));
    await page.evaluate(() => window.ready);
    await page.evaluate((t) => window.seek(t), board.duration - 0.05);
    const { box } = board.scenes[0].look;
    const m = await page.evaluate(measureLook, { index: 0, box });
    const sw = m.screen.right - m.screen.left;
    // 沒轉角時方塊的寬就是錨點佔截圖的寬 × 螢幕寬；轉 3.5 度的外接框會寬出好幾 px
    assert.ok(Math.abs(m.look.right - m.look.left - (box[2] - box[0]) * sw) < 0.5, JSON.stringify(m));
    assert.equal(await page.evaluate(() => document.querySelector(".phone").style.rotate), "3.5deg");
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});
