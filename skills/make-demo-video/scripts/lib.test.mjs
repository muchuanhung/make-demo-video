// 分鏡表讀取與欄位檢查（loadStoryboard）、長圖切段、算完圖打開結果頁（openFile）的測試：node --test scripts/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, copyFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadStoryboard, fullPageSlices, openCommand, openFile } from "./lib.mjs";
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
