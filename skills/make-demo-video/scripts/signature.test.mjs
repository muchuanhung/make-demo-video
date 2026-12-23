// 招牌片檢查的測試：node --test scripts/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser } from "./lib.mjs";
import { staticProblems, signatureProblems, textProblems, parsePsnr, resultLook, clipCutProblems } from "./signature.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = "# 腳本\n\n1. 去哪吃好\n2. 宵夜吃什麼？\n3. 打開去哪吃好就知道。\n4. 1,534 個地點\n";
const sig = (over = {}) => ({ concept: "一個點，長成一頓飯", width: 720, height: 1280, duration: 15, beat: 0.5, lines: [{ text: "打開去哪吃好就知道。", from: 9, to: 11 }], ...over });

test("staticProblems：骨架本身沒有違規", async () => {
  assert.deepEqual(staticProblems(await readFile(path.join(here, "../cuts/signature/kit.html"), "utf8")), []);
});

test("staticProblems：擋下 CSS 動畫、計時器、亂數、時鐘", () => {
  assert.equal(staticProblems(".a { animation: spin 1s }").length, 1);
  assert.equal(staticProblems(".a { transition: opacity .2s }").length, 1);
  assert.equal(staticProblems("setTimeout(f, 10)").length, 1);
  assert.equal(staticProblems("x = Math.random()").length, 1);
  assert.equal(staticProblems("t = Date.now()").length, 1);
});

test("signatureProblems：寬高要是 1280×720、720×1280、1080×1080 其中一種（1080p 才不會算出奇數寬）", () => {
  for (const [width, height] of [[1280, 720], [720, 1280], [1080, 1080]]) assert.deepEqual(signatureProblems(sig({ width, height }), SCRIPT), []);
  for (const [width, height] of [[1280, 718], [1200, 700], [640, 360]]) assert.match(signatureProblems(sig({ width, height }), SCRIPT).join(), /SIGNATURE 的寬高要是 1280×720、720×1280、1080×1080 其中一種/);
});

test("signatureProblems：設定正確時沒有問題", () => {
  assert.deepEqual(signatureProblems(sig(), SCRIPT), []);
});

test("signatureProblems：概念沒寫、關鍵句不在腳本、停不夠讀完（0.5 秒＋每秒 6 個字）都擋下", () => {
  assert.match(signatureProblems(sig({ concept: "（一行概念）" }), SCRIPT)[0], /concept/);
  assert.match(signatureProblems(sig({ lines: [{ text: "打開就知道", from: 9, to: 10 }] }), SCRIPT).join(), /不在 script\.md/);
  assert.match(signatureProblems(sig({ lines: [{ text: "1,534 個地點", from: 9, to: 9.4 }] }), SCRIPT).join(), /完整出現只有 0\.40 秒，4 個字要停 1\.17 秒才讀得完/);
  assert.match(signatureProblems(sig({ lines: [{ text: "打開去哪吃好就知道。", from: 9, to: 10 }] }), SCRIPT).join(), /只有 1\.00 秒，9 個字要停 2\.00 秒/, "字多的關鍵句要停更久");
  assert.match(signatureProblems(sig({ lines: [] }), SCRIPT).join(), /lines 是空的/);
});

test("signatureProblems：長度要是半小節的整數倍", () => {
  assert.match(signatureProblems(sig({ duration: 14.2 }), SCRIPT).join(), /半小節/);
  assert.deepEqual(signatureProblems(sig({ duration: 15 }), SCRIPT), []);
});

test("textProblems：腳本裡的字、拆開的字、數字跳動的中間值都可以", () => {
  assert.deepEqual(textProblems(["去", "哪", "宵夜吃什", "1,382", "93.9%", "打開去哪吃好\n就知道。"], SCRIPT), []);
});

test("textProblems：自己加的字擋下，列在 extra 的可以", () => {
  assert.equal(textProblems(["晨光早午餐"], SCRIPT).length, 1);
  assert.deepEqual(textProblems(["example.com"], SCRIPT, ["example.com"]), []);
});

test("clipCutProblems：clip-path 那一邊是 0、字形卻超出文字框時提醒（粗體中文字的頂端被切平）", () => {
  // 100px 的字、line-height 1：字形上緣在框外 6px，下緣在框外 3px
  const cut = { text: "每種資料庫都要另裝一套？", width: 1100, height: 100, inset: { top: 0, right: 0, bottom: 0, left: 0 }, ink: { top: -6, bottom: 103, left: 2, right: 1090 } };
  const out = clipCutProblems([cut], "第 3 拍（1.30 秒）");
  assert.equal(out.length, 1);
  assert.match(out[0], /第 3 拍（1\.30 秒）：「每種資料庫都要另裝一套？」被 clip-path 切到字的上緣、下緣/);
  assert.match(out[0], /padding/);
});

test("clipCutProblems：揭示中那一邊本來就在切、或字形在框內、或差不到 1px，都不提醒", () => {
  const base = { text: "料", width: 100, height: 100, inset: { top: 0, right: 0, bottom: 0, left: 0 }, ink: { top: 4, bottom: 96, left: 2, right: 98 } };
  assert.deepEqual(clipCutProblems([base], "x"), []);
  assert.deepEqual(clipCutProblems([{ ...base, inset: { ...base.inset, top: 40 }, ink: { ...base.ink, top: -6 } }], "x"), []);
  assert.deepEqual(clipCutProblems([{ ...base, ink: { ...base.ink, top: -0.6 } }], "x"), []);
});

test("clipCutProblems：左右也看；同一段字只提醒一次", () => {
  const e = { text: "庫", width: 100, height: 140, inset: { top: 0, right: 0, bottom: 0, left: 0 }, ink: { top: 10, bottom: 130, left: -3, right: 104 } };
  const out = clipCutProblems([e, e], "x");
  assert.equal(out.length, 1);
  assert.match(out[0], /左緣、右緣/);
});

test("clipCutProblems：負的 inset 往外放寬了切的邊，扣掉放寬的部分還超出 1px 才提醒，報的是扣完的數字", () => {
  const base = { text: "/make-demo-video", width: 400, height: 50, inset: { top: -5, right: 0, bottom: -15, left: 0 }, ink: { top: -5.9, bottom: 60, left: 2, right: 398 } };
  const out = clipCutProblems([base], "x");
  assert.equal(out.length, 0);
  const out2 = clipCutProblems([{ ...base, ink: { ...base.ink, top: -8 } }], "x");
  assert.equal(out2.length, 1);
  assert.match(out2[0], /上緣（字形超出切的邊 3\.0px）/);
});

test("clipCutProblems：傳同一個 seen 進來就跨拍去重；句子有換行也照樣比對", () => {
  const e = { text: "素材怎麼\n變成影片？", width: 400, height: 80, inset: { top: 0, right: 0, bottom: 0, left: 0 }, ink: { top: -5, bottom: 80, left: 2, right: 398 } };
  const seen = new Set();
  assert.equal(clipCutProblems([e], "第 1 拍", seen).length, 1);
  assert.equal(clipCutProblems([{ ...e, ink: { ...e.ink, top: -7 } }], "第 2 拍", seen).length, 0);
});

test("parsePsnr：讀出平均值，完全一樣是 Infinity", () => {
  assert.equal(parsePsnr("[Parsed_psnr_0] PSNR y:40.1 u:41 v:42 average:41.23 min:39 max:43"), 41.23);
  assert.equal(parsePsnr("PSNR y:inf u:inf v:inf average:inf min:inf max:inf"), Infinity);
  assert.equal(parsePsnr("nothing"), null);
});

test("resultLook：結果頁標題是腳本第一句、網址取 extra、顏色取 reel.html 的 COL，拍數取代幕數", () => {
  const sig = { concept: "一條線", width: 720, height: 1280, duration: 15, beat: 0.5, extra: ["kinutabi.jp"] };
  const look = { col: { bg: "#F2EEE4", ink: "#23392F", accent: "#A64036", white: "#ffffff" }, font: '"Noto Sans TC"', fontUrl: "https://fonts.googleapis.com/css2?family=Noto+Sans+TC" };
  const { board, style } = resultLook(sig, look, "# 腳本\n1. KINU TABI\n2. 第一次穿和服？\n");
  assert.equal(board.title, "KINU TABI");
  assert.equal(board.url, "https://kinutabi.jp");
  assert.equal(board.beatCount, 30);
  assert.equal(board.portrait, true);
  assert.equal(style.colors.bg, "#F2EEE4");
  assert.equal(style.colors.text, "#23392F");
  assert.equal(style.colors.accent, "#A64036");
  // 拿不到 COL 時用預設色，結果頁照樣產生
  assert.equal(resultLook(sig, null, "").style.colors.bg, "#f3efe6");
  assert.equal(resultLook({ ...sig, extra: [] }, null, "").board.url, undefined);
});

test("resultLook：深底的招牌片沒指定卡片色時，卡片用比底色稍亮的深色，字才看得到", async () => {
  const { contrast } = await import("./result-page.mjs");
  const sig = { duration: 20, beat: 0.5, width: 720, height: 1280, concept: "c", extra: [] };
  const dark = resultLook(sig, { col: { bg: "#1f1b1a", ink: "#fcfaf7", accent: "#e2694a" } }, "").style.colors;
  assert.notEqual(dark.surface.toLowerCase(), "#ffffff");
  assert.ok(contrast(dark.text, dark.surface) >= 4.5, `字與卡片對比只有 ${contrast(dark.text, dark.surface).toFixed(2)}`);
  // 淺底照舊用白卡；有指定 white 時用指定的
  assert.equal(resultLook(sig, { col: { bg: "#f1efe9", ink: "#0b0b0b" } }, "").style.colors.surface, "#ffffff");
  assert.equal(resultLook(sig, { col: { bg: "#f1efe9", ink: "#0b0b0b", white: "#f8f6f1" } }, "").style.colors.surface, "#f8f6f1");
});

test("signature.mjs render：--pages 寫錯時在開瀏覽器前結束，結束碼 2（跟 render.mjs 一樣）", () => {
  const r = spawnSync("node", [path.join(here, "signature.mjs"), "render", path.join(here, "沒有這個檔.html"), "--pages", "0"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--pages 要是 1–16 的整數/);
});

const hasBrowser = await launchBrowser().then((b) => b.close().then(() => true), () => false);
const needBrowser = { skip: hasBrowser ? false : "找不到瀏覽器", timeout: 60000 };

/** 把 files 寫進暫存資料夾、跑 beats，回傳印出來的檢查結果。沒寫 SIGNATURE 的不會往下逐拍截圖。 */
async function beatsOutput(files) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mdv-sig-test-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), text);
    }
    return spawnSync("node", [path.join(here, "signature.mjs"), "beats", path.join(dir, "reel.html")], { encoding: "utf8" }).stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("signature.mjs beats：拆出去的 JS、CSS 也做靜態檢查，提醒寫出是哪個檔", needBrowser, async () => {
  const out = await beatsOutput({
    "reel.html": '<link rel="stylesheet" href="css/reel.css?v=1"><script src="動態 1.js"></script><script src="clean.js"></script><script>window.ready = true;</script>',
    "css/reel.css": '@import "more.css"; .a { transition: opacity .2s }',
    "css/more.css": ".b { animation: spin 1s }",
    "動態 1.js": "const a = () => Math.random(), b = () => Date.now();",
    "clean.js": "const c = 1;",
  });
  assert.match(out, /css\/reel\.css：用了 CSS 動畫/);
  assert.match(out, /css\/more\.css：用了 CSS 動畫/);
  assert.match(out, /動態 1\.js：用了 Math\.random/);
  assert.match(out, /動態 1\.js：讀了時鐘/);
  assert.doesNotMatch(out, /clean\.js/);
});

test("signature.mjs beats：引用的本機檔不存在時寫出檔名", needBrowser, async () => {
  const out = await beatsOutput({ "reel.html": '<link rel="stylesheet" href="reel.css"><script>window.ready = true;</script>' });
  assert.match(out, /reel\.css：讀不到這個檔/);
});

test("signature.mjs beats：seek 途中才載入的檔也檢查，同一項只報一次", needBrowser, async () => {
  const out = await beatsOutput({
    "script.md": "1. 去哪吃好\n",
    "reel.html": `<div id="stage">去哪吃好</div><script src="early.js"></script><script>
      window.SIGNATURE = { concept: "測試", width: 720, height: 1280, duration: 2, beat: 0.5, lines: [{ text: "去哪吃好", from: 0, to: 2 }] };
      window.seek = (t) => { if (t > 0.5 && !window.late) { window.late = document.body.appendChild(Object.assign(document.createElement("script"), { src: "late.js" })); } };
      window.ready = true;
    </script>`,
    "early.js": "const a = () => Math.random();",
    "late.js": "const b = () => Date.now();",
  });
  assert.match(out, /late\.js：讀了時鐘/);
  assert.equal(out.match(/early\.js/g)?.length, 1);
});
