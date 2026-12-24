// 分鏡表讀取與欄位檢查（loadStoryboard）、長圖切段、算完圖打開結果頁（openFile）的測試：node --test scripts/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadStoryboard, cutDefaultBeat, fullPageSlices, openCommand, openFile, outputSize, relativePath } from "./lib.mjs";
import { EventEmitter } from "node:events";

const here = path.dirname(fileURLToPath(import.meta.url));

/** 在暫存資料夾寫一份只有一幕手機鏡頭的分鏡表（截圖借用剪法縮圖），回傳分鏡表路徑。 */
async function phoneBoard(phoneScale) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mdv-lib-"));
  await copyFile(path.join(here, "../cuts/fast-tour/thumb.png"), path.join(dir, "shot.png"));
  const file = path.join(dir, "storyboard.json");
  const scene = { kind: "phone", seconds: 2, heading: "標題", image: "shot.png", ...(phoneScale === undefined ? {} : { phoneScale }) };
  await writeFile(file, JSON.stringify({ aspect: "9:16", scenes: [scene] }));
  return { file, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test("phoneScale：0.4–1.2 的數字可以用，沒寫也可以", async () => {
  for (const value of [undefined, 0.4, 0.85, 1.2]) {
    const { file, cleanup } = await phoneBoard(value);
    try {
      const board = await loadStoryboard(file);
      assert.equal(board.scenes[0].phoneScale, value);
    } finally {
      await cleanup();
    }
  }
});

test("phoneScale：超出範圍或不是數字時擋下，並說明範圍", async () => {
  for (const value of [0.3, 1.5, "0.8"]) {
    const { file, cleanup } = await phoneBoard(value);
    try {
      await assert.rejects(loadStoryboard(file), /phoneScale 要是 0\.4–1\.2 的數字/);
    } finally {
      await cleanup();
    }
  }
});

test("seconds：拒絕字串秒數，避免把 2 秒和 3 秒串成 23 秒", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mdv-seconds-"));
  const file = path.join(dir, "storyboard.json");
  const scenes = [
    { kind: "title", seconds: 2, heading: "開頭" },
    { kind: "title", seconds: 3, heading: "結尾" },
  ];
  try {
    await writeFile(file, JSON.stringify({ scenes }));
    const board = await loadStoryboard(file);
    assert.equal(board.duration, 5);
    assert.equal(board.rows[1].start, 2);

    scenes[0].seconds = "2";
    await writeFile(file, JSON.stringify({ scenes }));
    await assert.rejects(loadStoryboard(file), /第 1 幕.*seconds 要是.*數字/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** 口述簡報的分鏡表：每一頁一張簡報圖（slide-image），旁白還沒合成也讀得出來。 */
async function deckBoard(images) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mdv-deck-"));
  await copyFile(path.join(here, "../cuts/narrated-slides/thumb.png"), path.join(dir, "page-01.png"));
  await writeFile(path.join(dir, "notes.txt"), "不是圖");
  const file = path.join(dir, "storyboard.json");
  const scenes = images.map((image, i) => ({ shot: "slide-image", heading: `第 ${i + 1} 頁`, image, narration: `這是第 ${i + 1} 頁。` }));
  await writeFile(file, JSON.stringify({ aspect: "16:9", scenes }));
  return { file, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test("slide-image：簡報圖嵌進分鏡表，同一張圖只嵌一次", async () => {
  const { file, cleanup } = await deckBoard(["page-01.png", "page-01.png"]);
  try {
    const board = await loadStoryboard(file);
    assert.deepEqual(board.scenes.map((s) => s.kind), ["image", "image"]);
    assert.deepEqual(Object.keys(board.images), ["page-01.png"]);
    assert.match(board.images["page-01.png"], /^data:image\/png;base64,/);
  } finally {
    await cleanup();
  }
});

test("slide-image：圖片找不到或不是圖片時擋下，說是哪一頁", async () => {
  const { file, cleanup } = await deckBoard(["page-01.png", "page-09.png", "notes.txt"]);
  try {
    await assert.rejects(loadStoryboard(file), (err) => {
      assert.match(err.message, /第 2 幕（slide-image）：找不到 image「page-09\.png」/);
      assert.match(err.message, /第 3 幕（slide-image）：image 只支援 png、jpg、webp、gif/);
      return true;
    });
  } finally {
    await cleanup();
  }
});

test("旁白頁的長度跟著旁白走，不套一幕最多 30 秒的上限（講稿長的簡報頁）", async () => {
  const { file, cleanup } = await deckBoard(["page-01.png"]);
  try {
    const board = JSON.parse(await readFile(file, "utf8"));
    board.scenes[0].narration = "這一頁的講稿很長。".repeat(25); // 225 字，照每秒 6 字估約 38 秒
    await writeFile(file, JSON.stringify(board));
    const loaded = await loadStoryboard(file);
    assert.ok(loaded.scenes[0].seconds > 30);
  } finally {
    await cleanup();
  }
});

test("beat：沒寫時照剪法 meta.json 的 defaults.beat，沒有剪法時用 0.4；寫了就照寫的", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mdv-beat-"));
  const file = path.join(dir, "storyboard.json");
  const scenes = [{ shot: "hook", heading: "開場" }];
  const load = async (extra) => {
    await writeFile(file, JSON.stringify({ scenes, ...extra }));
    return loadStoryboard(file);
  };
  try {
    assert.equal((await load({})).beat, 0.4);
    assert.equal((await load({ cut: "fast-tour" })).beat, 0.4);
    const walk = await load({ cut: "walkthrough" });
    assert.equal(walk.beat, 0.5);
    assert.equal(walk.duration, 2.5); // hook 5 拍 × 0.5
    assert.equal((await load({ cut: "walkthrough", beat: 0.4 })).beat, 0.4);
    assert.equal((await load({ cut: "no-such-cut" })).beat, 0.4); // 名字合法、但 cuts/ 底下沒有這包
    assert.equal((await load({ cut: "../walkthrough" })).beat, 0.4); // 不讀剪法資料夾以外的檔案
    await assert.rejects(load({ cut: "walkthrough", beat: null }), /beat 要是大於 0 的有限數字.*現在是 null/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cutDefaultBeat：分鏡表沒寫 beat、剪法 meta.json 的 defaults.beat 寫錯時，報一條指到 meta.json 的錯，beat 先用 0.4 繼續檢查", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mdv-cuts-"));
  const meta = async (id, defaults) => {
    await mkdir(path.join(dir, id), { recursive: true });
    await writeFile(path.join(dir, id, "meta.json"), JSON.stringify({ id, defaults }));
  };
  try {
    await meta("ok", { beat: 0.5 });
    await meta("none", { aspect: "16:9" });
    await meta("odd", "16:9"); // defaults 不是物件
    for (const [id, beat] of [["zero", 0], ["neg", -1], ["text", "0.4"], ["nul", null]]) await meta(id, { beat });
    const opts = { cutsDir: dir };
    const of = (cut, extra = {}) => cutDefaultBeat({ cut, ...extra }, opts);
    assert.deepEqual(await of("ok"), { beat: 0.5, problem: null });
    assert.deepEqual(await of("none"), { beat: 0.4, problem: null });
    assert.deepEqual(await of("odd"), { beat: 0.4, problem: null });
    assert.deepEqual(await of("missing"), { beat: 0.4, problem: null });
    assert.deepEqual(await of(undefined), { beat: 0.4, problem: null });
    for (const [id, shown] of [["zero", "0"], ["neg", "-1"], ["text", '"0.4"'], ["nul", "null"]]) {
      const { beat, problem } = await of(id);
      assert.equal(beat, 0.4);
      assert.equal(problem, `剪法 ${id} 的 meta.json：defaults.beat 要是大於 0 的有限數字（一拍幾秒），現在是 ${shown}`);
      // 分鏡表自己寫了 beat 就用不到剪法的預設，不擋
      assert.equal((await of(id, { beat: 0.4 })).problem, null);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("分鏡表有問題時的錯誤格式：「分鏡表有問題：」換行後一條一條列「- …」（面板 hooks/register.tsx 的 errorLine 靠這個格式接上第一條）", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mdv-problems-"));
  const file = path.join(dir, "storyboard.json");
  try {
    await writeFile(file, JSON.stringify({ beat: 0, scenes: [{ kind: "title", seconds: 2 }] }));
    await assert.rejects(loadStoryboard(file), (err) => {
      assert.match(err.message, /^分鏡表有問題：\n- beat 要是大於 0 的有限數字.*\n- 第 1 幕（title）：少了 heading$/);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fullPageSlices：長圖在瀏覽器的單張上限內就一次截完", () => {
  assert.deepEqual(fullPageSlices(5821, 1), [{ y: 0, height: 5821 }]);
  assert.deepEqual(fullPageSlices(8000, 2), [{ y: 0, height: 8000 }]);
});

test("fullPageSlices：超過上限（手機 2 倍圖 8524 高）時分段，每段乘上倍率不超過上限，接起來剛好是整頁", () => {
  const slices = fullPageSlices(8524, 2);
  assert.ok(slices.length > 1);
  for (const s of slices) assert.ok(s.height * 2 <= 16000, `一段 ${s.height} 太高`);
  assert.equal(slices[0].y, 0);
  for (let i = 1; i < slices.length; i++) assert.equal(slices[i].y, slices[i - 1].y + slices[i - 1].height);
  const last = slices.at(-1);
  assert.equal(last.y + last.height, 8524);
});

// 算完圖打開結果頁：三個平台各用自己的指令，其他平台不打開
test("openCommand：macOS 用 open、Windows 用 explorer、Linux 用 xdg-open，其他平台不打開", () => {
  const file = "/tmp/out dir/demo.html";
  assert.deepEqual(openCommand("darwin", file), { cmd: "open", args: [file] });
  assert.deepEqual(openCommand("win32", "C:\\out dir\\demo.html"), { cmd: "explorer.exe", args: ["C:\\out dir\\demo.html"] });
  assert.deepEqual(openCommand("linux", file), { cmd: "xdg-open", args: [file] });
  assert.equal(openCommand("aix", file), null);
});

// 假的 spawn：記下呼叫，回傳一個可以觸發 error 事件的子程序
function fakeSpawn() {
  const calls = [];
  const children = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.unref = () => { child.unrefed = true; };
    children.push(child);
    return child;
  };
  return { spawn, calls, children };
}

test("openFile：照平台呼叫對應的指令，不等它結束", () => {
  const { spawn, calls, children } = fakeSpawn();
  assert.equal(openFile("/tmp/demo.html", { platform: "linux", spawn, warn: () => {} }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "xdg-open");
  assert.deepEqual(calls[0].args, ["/tmp/demo.html"]);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(children[0].unrefed, true);
});

test("openFile：找不到指令（例如沒裝 xdg-open）只印提醒，不讓程式當掉", () => {
  const { spawn, children } = fakeSpawn();
  const warned = [];
  openFile("/tmp/demo.html", { platform: "linux", spawn, warn: (m) => warned.push(m) });
  // 沒有接住 error 事件時，emit 會直接丟出例外
  assert.doesNotThrow(() => children[0].emit("error", Object.assign(new Error("spawn xdg-open ENOENT"), { code: "ENOENT" })));
  assert.equal(warned.length, 1);
  assert.match(warned[0], /xdg-open/);
  assert.match(warned[0], /\/tmp\/demo\.html/);
});

test("openFile：spawn 當場丟出例外也不讓程式當掉", () => {
  const warned = [];
  const spawn = () => { throw new Error("EACCES"); };
  assert.equal(openFile("/tmp/demo.html", { platform: "darwin", spawn, warn: (m) => warned.push(m) }), false);
  assert.equal(warned.length, 1);
});

test("openFile：不支援的平台不呼叫任何指令", () => {
  const { spawn, calls } = fakeSpawn();
  assert.equal(openFile("/tmp/demo.html", { platform: "aix", spawn, warn: () => {} }), false);
  assert.equal(calls.length, 0);
});

test("outputSize：預設 720 照版面尺寸；1080 時把短邊放大到 1080，版面不變只調像素密度", () => {
  const wide = { width: 1280, height: 720 }, tall = { width: 720, height: 1280 }, square = { width: 1080, height: 1080 };
  assert.deepEqual(outputSize(undefined, wide), { size: 720, scale: 1, width: 1280, height: 720 });
  assert.deepEqual(outputSize("1080", wide), { size: 1080, scale: 1.5, width: 1920, height: 1080 });
  assert.deepEqual(outputSize(undefined, tall, 1080), { size: 1080, scale: 1.5, width: 1080, height: 1920 });
  // 1:1 本來就是 1080×1080，兩種一樣
  assert.deepEqual(outputSize(1080, square), { size: 1080, scale: 1, width: 1080, height: 1080 });
  assert.deepEqual(outputSize(720, square), { size: 720, scale: 1, width: 1080, height: 1080 });
});

test("outputSize：命令列優先於分鏡表；不是 720／1080 時擋下並說明", () => {
  const wide = { width: 1280, height: 720 };
  assert.equal(outputSize("720", wide, 1080).scale, 1);
  assert.equal(outputSize(undefined, wide, 1080).scale, 1.5);
  for (const bad of ["4k", "", 480, 1440, "1080p"]) assert.throws(() => outputSize(bad, wide), /size 只能是 720 或 1080/);
});

test("分鏡表的 size：寫 1080 可以讀出來，寫錯時讀分鏡表就擋下", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mdv-size-"));
  try {
    const file = path.join(dir, "storyboard.json");
    const scenes = [{ kind: "title", seconds: 2, heading: "標題" }];
    await writeFile(file, JSON.stringify({ size: 1080, scenes }));
    assert.equal((await loadStoryboard(file)).size, 1080);
    await writeFile(file, JSON.stringify({ size: "4k", scenes }));
    await assert.rejects(loadStoryboard(file), /size 只能是 720 或 1080/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("relativePath：寫進檔案的相對路徑在 Windows 也用 /", () => {
  assert.equal(relativePath("/a/out", "/a/my take.mp4", path.posix), "../my take.mp4");
  assert.equal(relativePath("C:\\a\\out", "C:\\a\\影片\\x.mp4", path.win32), "../影片/x.mp4");
});
