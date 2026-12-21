import { test } from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { orderedPool, pageCount, shootFrames, explainPipeError, ffmpegError } from "./parallel.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("orderedPool：不管哪一格先算完，都照順序交出去", async () => {
  const out = [];
  // 偶數格故意算比較久，讓後面的格先算完
  await orderedPool({
    count: 10, workers: 3,
    run: async (w, i) => { await sleep(i % 2 ? 1 : 8); return `格${i}`; },
    emit: async (i, r) => { out.push([i, r]); },
  });
  assert.deepEqual(out, Array.from({ length: 10 }, (_, i) => [i, `格${i}`]));
});

test("orderedPool：同時在算的格數不超過 workers，也不會領先已交出的太多", async () => {
  let running = 0, maxRunning = 0, emitted = 0, maxAhead = 0;
  await orderedPool({
    count: 30, workers: 4, window: 6,
    run: async (w, i) => {
      running++; maxRunning = Math.max(maxRunning, running);
      maxAhead = Math.max(maxAhead, i - emitted);
      await sleep(1 + (i % 3));
      running--;
      return i;
    },
    emit: async () => { await sleep(2); emitted++; },
  });
  assert.equal(maxRunning, 4);
  assert.ok(maxAhead < 6, `最多領先 ${maxAhead} 格`);
});

test("orderedPool：第 i 格固定給第 i % workers 個 worker，一個 worker 同時只算一格", async () => {
  const busy = new Set();
  const seen = [];
  await orderedPool({
    count: 20, workers: 3,
    run: async (w, i) => {
      assert.ok(!busy.has(w), `worker ${w} 同時算兩格`);
      busy.add(w); seen.push([i, w]);
      await sleep(w === 0 ? 3 : 1); // worker 0 比較慢，別人也不能搶它的格
      busy.delete(w);
    },
    emit: async () => {},
  });
  for (const [i, w] of seen) assert.equal(w, i % 3, `第 ${i} 格給了 worker ${w}`);
  assert.equal(seen.length, 20);
});

test("orderedPool：格數比 workers 少時只用到需要的 worker", async () => {
  const used = new Set();
  await orderedPool({ count: 2, workers: 8, run: async (w) => { used.add(w); }, emit: async () => {} });
  assert.deepEqual([...used].sort(), [0, 1]);
});

test("orderedPool：workers 是 1 時照順序一格一格算；window 1 時算一格交一格", async () => {
  const runs = [];
  await orderedPool({ count: 5, workers: 1, run: async (w, i) => { runs.push(i); }, emit: async () => {} });
  assert.deepEqual(runs, [0, 1, 2, 3, 4]);

  const order = [];
  await orderedPool({ count: 3, workers: 1, window: 1, run: async (w, i) => { order.push(`算${i}`); }, emit: async (i) => { order.push(`交${i}`); } });
  assert.deepEqual(order, ["算0", "交0", "算1", "交1", "算2", "交2"]);
});

// 失敗後還在算的那幾格會跑完，但不能再開始新的格；window 開大，沒停下來的話會一直往後算
async function startedAfterFailure(opts) {
  const started = [];
  let atFailure = -1;
  await assert.rejects(orderedPool({
    count: 200, workers: 4, window: 100, ...opts,
    run: async (w, i) => { started.push(i); await opts.run(i); },
  }), opts.error);
  atFailure = started.length;
  await sleep(40);
  return started.length - atFailure;
}

test("orderedPool：有一格算失敗，丟出錯誤，其他 worker 不再開始新的格", async () => {
  const extra = await startedAfterFailure({
    run: async (i) => { await sleep(2); if (i === 5) throw new Error("第 5 格壞了"); },
    emit: async () => {},
    error: /第 5 格壞了/,
  });
  assert.equal(extra, 0, `失敗後又開始了 ${extra} 格`);
});

test("orderedPool：交出去失敗，丟出錯誤，worker 不再開始新的格", async () => {
  const extra = await startedAfterFailure({
    run: async () => { await sleep(2); },
    emit: async (i) => { if (i === 3) throw new Error("ffmpeg 斷了"); },
    error: /ffmpeg 斷了/,
  });
  assert.equal(extra, 0, `失敗後又開始了 ${extra} 格`);
});

test("orderedPool：0 格直接結束", async () => {
  await orderedPool({ count: 0, workers: 4, run: async () => assert.fail("不該算"), emit: async () => assert.fail("不該交") });
});

test("shootFrames：ffmpeg 先結束（寫入 EPIPE）時丟出錯誤，不卡住、不讓程式整個崩掉", async () => {
  const pages = Array.from({ length: 4 }, () => ({ evaluate: async () => {}, screenshot: async () => { await sleep(1); return Buffer.alloc(8); } }));
  // 緩衝很大，寫入都回 true；錯誤是之後才非同步冒出來，沒有人在等 drain
  const stdin = new Writable({ highWaterMark: 1 << 30, write(chunk, enc, cb) { setTimeout(() => cb(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })), 5); } });
  const err = await Promise.race([
    shootFrames({ pages, count: 300, sub: 1, fps: 1000, timeAt: () => 0, stdin }).then(() => null, (e) => e),
    sleep(2000).then(() => "卡住"),
  ]);
  assert.equal(err?.code, "EPIPE");
});

test("shootFrames：ffmpeg 結束時 stdin 被關掉、沒有錯誤事件，也不會卡在等 drain", async () => {
  const pages = Array.from({ length: 4 }, () => ({ evaluate: async () => {}, screenshot: async () => Buffer.alloc(64) }));
  // 緩衝很小、寫入永遠不完成，像 ffmpeg 不再讀；之後直接關掉，不發 error
  const stdin = new Writable({ highWaterMark: 16, write() {} });
  setTimeout(() => stdin.destroy(), 20);
  const err = await Promise.race([
    shootFrames({ pages, count: 300, sub: 1, fps: 1000, timeAt: () => 0, stdin }).then(() => null, (e) => e),
    sleep(2000).then(() => "卡住"),
  ]);
  assert.equal(err?.code, "EPIPE");
});

test("shootFrames：進度交給 onProgress，不直接寫 stdout（node --test 用 stdout 回傳結果，混進去會解析失敗）", async () => {
  const pages = Array.from({ length: 2 }, () => ({ evaluate: async () => {}, screenshot: async () => Buffer.alloc(8) }));
  const sink = () => new Writable({ write(chunk, enc, cb) { cb(); } });
  const write = process.stdout.write;
  let wrote = 0;
  // 測試執行器自己也會寫 stdout，只數進度那一行
  process.stdout.write = (...a) => { if (String(a[0]).includes("算圖中")) wrote++; return write.apply(process.stdout, a); };
  const seen = [];
  try {
    await shootFrames({ pages, count: 4, sub: 1, fps: 2, timeAt: () => 0, stdin: sink() });
    await shootFrames({ pages, count: 4, sub: 1, fps: 2, timeAt: () => 0, stdin: sink(), onProgress: (p) => seen.push(p) });
  } finally {
    process.stdout.write = write;
  }
  assert.equal(wrote, 0, "沒有傳 onProgress 時不能寫 stdout");
  assert.deepEqual(seen, [0, 50]);
});

test("shootFrames：預設截 JPEG（品質 92）；format: \"png\" 時用 Chrome 的快速 PNG（optimizeForSpeed），照分頁設定的尺寸裁切、照像素密度放大（輸出 1080p）", async () => {
  const written = [];
  const sink = () => new Writable({ write(chunk, enc, cb) { written.push(chunk.toString()); cb(); } });
  const seen = [];
  const cdp = { send: async (method, o) => { seen.push([method, o]); return { data: Buffer.from("png!").toString("base64") }; } };
  // 招牌片先開分頁再改尺寸：不帶 clip 時 CDP 會截到視窗實際大小（例如 720×1193），所以照 viewportSize 裁
  // 分頁的像素密度 1.5（--size 1080）：clip 照 CSS 尺寸，scale 給 1.5，截出來才是 1080×1920；evaluate 不帶參數的那次是讀 devicePixelRatio
  const pages = [{ evaluate: async (fn, arg) => (arg === undefined ? 1.5 : undefined), screenshot: async (o) => { seen.push(o); return Buffer.from("jpg!"); }, viewportSize: () => ({ width: 720, height: 1280 }), context: () => ({ newCDPSession: async () => cdp }) }];
  await shootFrames({ pages, count: 1, sub: 1, fps: 1, timeAt: () => 0, stdin: sink() });
  await shootFrames({ pages, count: 2, sub: 1, fps: 1, timeAt: () => 0, stdin: sink(), format: "png" });
  assert.deepEqual(seen, [
    { type: "jpeg", quality: 92 },
    ["Page.captureScreenshot", { format: "png", optimizeForSpeed: true, clip: { x: 0, y: 0, width: 720, height: 1280, scale: 1.5 } }],
    ["Page.captureScreenshot", { format: "png", optimizeForSpeed: true, clip: { x: 0, y: 0, width: 720, height: 1280, scale: 1.5 } }],
  ]);
  assert.deepEqual(written, ["jpg!", "png!", "png!"]);
});

test("explainPipeError：EPIPE 時等 ffmpeg 結束，改丟 ffmpeg 自己的錯誤訊息", async () => {
  const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  await assert.rejects(explainPipeError(epipe, Promise.resolve([1, null]), () => "x/demo.mp4: Is a directory\n"), /^Error: ffmpeg 失敗：\nx\/demo\.mp4: Is a directory/);
  const other = new Error("播放器出錯：boom");
  await assert.rejects(explainPipeError(other, new Promise(() => {}), () => ""), (e) => e === other);
});

test("explainPipeError：ffmpeg 正常結束（結束碼 0，例如 -shortest 提早收尾）時不算失敗", async () => {
  const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  assert.equal(await explainPipeError(epipe, Promise.resolve([0, null]), () => ""), undefined);
});

test("ffmpegError：附上 stderr 最後一段；stderr 是空的就寫訊號或結束碼", () => {
  assert.equal(ffmpegError(1, null, "前面\nx: Is a directory\n").message, "ffmpeg 失敗：\n前面\nx: Is a directory");
  assert.equal(ffmpegError(null, "SIGKILL", "").message, "ffmpeg 失敗：被 SIGKILL 結束");
  assert.equal(ffmpegError(255, null, "  \n").message, "ffmpeg 失敗：結束碼 255");
  assert.equal(ffmpegError(1, null, "a".repeat(900)).message.length, "ffmpeg 失敗：\n".length + 800);
});

test("pageCount：沒指定時照 CPU 核心數，最多 8 個", () => {
  assert.equal(pageCount(undefined, 12), 8);
  assert.equal(pageCount(undefined, 4), 4);
  assert.equal(pageCount(undefined, 1), 1);
});

test("pageCount：--pages 指定 1–16 的整數就照用", () => {
  assert.equal(pageCount("1", 12), 1);
  assert.equal(pageCount("16", 4), 16);
});

test("pageCount：--pages 寫錯時說清楚", () => {
  for (const bad of ["0", "17", "2.5", "abc", ""]) {
    assert.throws(() => pageCount(bad, 8), /--pages 要是 1–16 的整數/, `「${bad}」應該被擋`);
  }
});
