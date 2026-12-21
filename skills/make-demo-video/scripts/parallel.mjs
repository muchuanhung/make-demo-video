// 多分頁平行算圖：同一個瀏覽器開好幾個分頁一起截圖，再照順序交給 ffmpeg。
// 截圖大多在等瀏覽器的下一次畫面更新，多開分頁就能把等待疊起來。為什麼固定分配、速度實測見 docs/architecture.md。
import os from "node:os";

const MAX_PAGES = 16;
const DEFAULT_MAX = 8;

/**
 * --pages 的值：沒指定時照 CPU 核心數，最多 8 個（再多實測已經不會更快）；指定時要是 1–16 的整數。
 * @param {string | undefined} arg
 * @param {number} [cpus]
 */
export function pageCount(arg, cpus = os.availableParallelism()) {
  if (arg === undefined) return Math.max(1, Math.min(DEFAULT_MAX, cpus));
  const n = Number(arg);
  if (arg === "" || !Number.isInteger(n) || n < 1 || n > MAX_PAGES) throw new Error(`--pages 要是 1–${MAX_PAGES} 的整數（同時開幾個分頁算圖；1 就是一格一格算），現在是「${arg}」`);
  return n;
}

/** 給命令列用的 pageCount：寫錯時印訊息、以參數錯誤的結束碼 2 結束，在開瀏覽器之前就停。 */
export function pageCountOrExit(arg) {
  try {
    return pageCount(arg);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}

/**
 * 算 count 格，最多 workers 格同時在算，但一定照 0、1、2… 的順序呼叫 emit。
 * 第 i 格固定交給第 i % workers 個 worker，先算完的 worker 不會去搶別人的格（理由見 docs/architecture.md「多分頁平行算圖」）。
 * 已算好、還沒交出去的格數最多 window 格，避免 ffmpeg 慢的時候截圖堆在記憶體裡。
 * 任何一格 run 或 emit 失敗就丟出那個錯誤，其他 worker 不再開始新的格。
 * @template T
 * @param {{ count: number, workers: number, window?: number,
 *   run: (worker: number, index: number) => Promise<T>,
 *   emit: (index: number, result: T) => Promise<void> }} opts
 */
export async function orderedPool({ count, workers, window = workers * 2, run, emit }) {
  const slots = Array.from({ length: count }, () => {
    const slot = {};
    slot.promise = new Promise((resolve, reject) => Object.assign(slot, { resolve, reject }));
    slot.promise.catch(() => {}); // 失敗時由 Promise.all 回報，這裡只是避免沒人等時變成未處理的錯誤
    return slot;
  });
  const n = Math.max(1, Math.min(workers, count));
  let emitted = 0, failed = false;
  let waiting = [];
  const wake = () => { const w = waiting; waiting = []; w.forEach((f) => f()); };
  const stop = (err) => { failed = true; wake(); throw err; };

  async function worker(w) {
    for (let i = w; i < count && !failed; i += n) {
      while (i >= emitted + window && !failed) await new Promise((r) => waiting.push(r));
      if (failed) return;
      try {
        slots[i].resolve(await run(w, i));
      } catch (err) {
        slots[i].reject(err);
        stop(err);
      }
    }
  }

  async function emitter() {
    try {
      for (let i = 0; i < count; i++) {
        const result = await slots[i].promise;
        slots[i] = null; // 交出去就放掉，截圖不留在記憶體
        await emit(i, result);
        emitted = i + 1;
        wake();
      }
    } catch (err) {
      stop(err);
    }
  }

  await Promise.all([emitter(), ...Array.from({ length: n }, (_, w) => worker(w))]);
}

/** 算圖進度印在同一行（render.mjs、signature.mjs 共用）。 */
export const printProgress = (percent) => process.stdout.write(`\r算圖中 ${percent}%`);

/**
 * 用 pages 這幾個分頁算 count 格、每格 sub 張子格，照順序把截圖寫進 stdin（ffmpeg）。
 * format 預設 JPEG；要做 GIF 時用 PNG（見 encode.mjs）。PNG 走 CDP 的 optimizeForSpeed：壓縮得鬆一點、像素跟一般 PNG 相同，
 * 截得比 Playwright 的 PNG 和 JPEG 都快（實測見 docs/architecture.md）。
 * CDP 截圖要帶 clip：分頁開好後才改尺寸時（招牌片），不帶 clip 會截到視窗實際的大小，不是設定的尺寸。
 * clip 的 scale 要照分頁的像素密度（輸出 1080p 時 1.5）：寫死 1 會截回 CSS 尺寸。
 * timeAt(i, j) 是第 i 格第 j 張子格要 seek 到的秒數；每個剪法的快門規則不同，由呼叫的人決定。
 * onProgress(percent) 每算完一秒的畫面呼叫一次；印不印、印到哪裡由呼叫的人決定。
 * @param {{ pages: import("playwright-core").Page[], count: number, sub: number, fps: number,
 *   timeAt: (i: number, j: number) => number, stdin: import("node:stream").Writable,
 *   onProgress?: (percent: number) => void, format?: "jpeg" | "png" }} opts
 */
export async function shootFrames({ pages, count, sub, fps, timeAt, stdin, onProgress = () => {}, format = "jpeg" }) {
  // ffmpeg 先結束時，stdin 可能晚一點才冒出 EPIPE（沒人接會讓程式整個崩掉），也可能直接被關掉、什麼錯誤都沒有。
  // 錯誤先記下來，下一次寫入前丟出；監聽一直掛著，算完之後才冒出來的錯誤由呼叫的人看 ffmpeg 結束碼回報。
  let broken = null;
  stdin.on("error", (err) => { broken ??= err; });
  const gone = () => broken ?? Object.assign(new Error("ffmpeg 已經結束，不再接收畫面"), { code: "EPIPE" });
  // 等緩衝消化完；stdin 被關掉時也要醒來，不然會一直等下去
  const drained = () => new Promise((resolve) => {
    const done = () => { stdin.off("drain", done); stdin.off("close", done); resolve(); };
    stdin.on("drain", done);
    stdin.on("close", done);
  });
  const shoot = await Promise.all(pages.map(async (page) => {
    if (format !== "png") return () => page.screenshot({ type: "jpeg", quality: 92 });
    const cdp = await page.context().newCDPSession(page);
    const clip = { x: 0, y: 0, ...page.viewportSize(), scale: await page.evaluate(() => devicePixelRatio) };
    return async () => Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true, clip })).data, "base64");
  }));
  await orderedPool({
    count, workers: pages.length,
    run: async (w, i) => {
      const shots = [];
      for (let j = 0; j < sub; j++) {
        await pages[w].evaluate((t) => window.seek(t), timeAt(i, j));
        shots.push(await shoot[w]());
      }
      return shots;
    },
    emit: async (i, shots) => {
      for (const shot of shots) {
        if (broken || stdin.destroyed) throw gone();
        if (!stdin.write(shot) && !stdin.destroyed) await drained();
      }
      if (i % fps === 0) onProgress(Math.round((i / count) * 100));
    },
  });
}

/** ffmpeg 結束碼不是 0 時要丟的錯誤：附上 stderr 最後 800 字；stderr 是空的（例如被系統砍掉）就寫訊號或結束碼。 */
export function ffmpegError(code, signal, stderr) {
  const tail = stderr.trim().slice(-800);
  return new Error("ffmpeg 失敗：" + (tail ? "\n" + tail : signal ? `被 ${signal} 結束` : `結束碼 ${code}`));
}

/**
 * ffmpeg 先結束時，寫進它的 stdin 會失敗（EPIPE），訊息看不出原因：等它結束，改丟 ffmpeg 自己的錯誤。
 * ffmpeg 正常結束（例如 -shortest 提早收尾）就不算失敗，照常往下。其他錯誤照原樣丟出。
 */
export async function explainPipeError(err, closed, stderr) {
  if (err?.code !== "EPIPE") throw err;
  const [code, signal] = await closed;
  if (code !== 0) throw ffmpegError(code, signal, stderr());
}
