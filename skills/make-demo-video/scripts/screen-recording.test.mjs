// 螢幕錄影剪接（#66）：找剪接點用算出來的假資料測，整條流程用 ffmpeg 現做一段錄影測。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";
import { checkPlan, checkTimes, classify, commonColor, cutGraph, grab, HOLD, measure, outputSeconds, planCuts, probe, WAIT_MAX, WAIT_SPEED } from "./screen-recording.mjs";
import { launchBrowser } from "./lib.mjs";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./screen-recording.mjs", import.meta.url));
let browserOk = false;
try {
  await (await launchBrowser()).close();
  browserOk = true;
} catch {
  // 沒有瀏覽器的機器跳過
}

// 一秒 10 格的假資料：每段回傳「這一格變了哪些格子、變了多少」
const still = { cells: [], ratio: 0 };
const typing = (seconds, at = 100, step = 2) => Array.from({ length: seconds * 10 }, (_, i) => ({ cells: [at + Math.floor(i / step)], ratio: 0.001 }));
const spinner = (seconds) => Array.from({ length: seconds * 10 }, () => ({ cells: [900], ratio: 0.0002 }));
const cursor = (seconds) => Array.from({ length: seconds * 10 }, (_, i) => (i % 6 === 5 ? { cells: [50], ratio: 0.0004 } : still));
const result = [{ cells: Array.from({ length: 300 }, (_, i) => 300 + i), ratio: 0.12 }];
const plan = (...parts) => {
  const samples = parts.flat();
  return planCuts(samples, samples.length / 10);
};
const whys = (segments) => segments.map((s) => s.why);

test("打字照原速、等待加速、結果停住讓人讀，其餘閒置剪掉", () => {
  const cuts = plan(typing(3), spinner(12), result, cursor(20));
  assert.deepEqual(whys(cuts), ["動作", "等待", "動作", "停留"], "第二個動作是結果跳出來的那一下");
  const [act, wait, , hold] = cuts;
  assert.ok(act.from === 0 && Math.abs(act.to - 3) <= 1 && act.speed === 1, JSON.stringify(act));
  assert.equal(wait.speed, 6);
  assert.ok(Math.abs(wait.to - 15) <= 1);
  assert.equal(hold.to - hold.from, 5, "片尾停 5 秒，後面 15 秒剪掉");
});

test("閃爍的游標不算動作；中間的閒置看剛剛出現多少內容決定停多久", () => {
  assert.ok(classify(cursor(10)).every((k) => k === "idle"));
  const hold = (content) => plan(typing(3), content, cursor(20), typing(3, 500), cursor(2)).find((s) => s.why === "停留");
  const length = (s) => Math.round((s.to - s.from) * 10) / 10;
  assert.equal(length(hold(result)), 4);
  assert.equal(length(hold([still])), 1.5);
});

test("游標閃完後壓縮留下的一個像素不算數，靜止的畫面不會被當成動作", () => {
  // 真的錄影量到的樣子：每 0.6 秒閃一下，其中幾下後面跟著兩格只變一個像素的殘影
  const noisy = (seconds) => cursor(seconds).map((s, i) => (i > 30 && i < 60 && i % 6 < 2 ? { cells: [50], echo: [50], ratio: 0.00002 } : s));
  assert.ok(classify(noisy(10)).every((k) => k === "idle"));
  assert.deepEqual(whys(plan(typing(3), result, noisy(20))), ["動作", "停留"]);
});

test("轉圈的同時一直有新的位置在變（移動滑鼠）時，算動作", () => {
  const both = spinner(5).map((s, i) => ({ cells: [900, 100 + Math.floor(i / 2)], ratio: s.ratio }));
  assert.ok(classify(both).slice(5, -5).every((k) => k === "play"));
});

test("捲動時同一塊也一直在變，但面積大，算動作", () => {
  const scroll = Array.from({ length: 40 }, () => ({ cells: Array.from({ length: 200 }, (_, i) => i), ratio: 0.03 }));
  assert.ok(classify(scroll).every((k) => k === "play"));
});

test("新打的字蓋在提示文字上時，從第一個字開始留", () => {
  const wipe = { cells: Array.from({ length: 12 }, (_, i) => 100 + i), ratio: 0.004 };
  const cuts = plan(result, cursor(10), [wipe], typing(4), cursor(6));
  const act = cuts.findLast((s) => s.why === "動作");
  assert.ok(Math.abs(act.from - 10.1) <= 0.15, JSON.stringify(cuts));
});

test("等待中間跳出一小段字時不切開；很長的等待加更快，最多剩 4 秒左右", () => {
  const blip = Array.from({ length: 9 }, (_, i) => ({ cells: i % 2 ? [900] : [900, 200 + i], ratio: 0.002 }));
  const cuts = plan(typing(2), spinner(30), blip, spinner(30), result, cursor(8));
  const waits = cuts.filter((s) => s.why === "等待");
  assert.equal(waits.length, 1);
  assert.ok((waits[0].to - waits[0].from) / waits[0].speed <= 4);
});

test("開頭的空白只留動作前的半秒", () => {
  const [first, act] = plan(cursor(6), typing(3), cursor(6));
  assert.deepEqual([first.why, Math.round((first.to - first.from) * 10) / 10, act.why], ["停留", 0.5, "動作"]);
  assert.equal(first.to, act.from);
});

test("完全沒動的錄影也留得下一段；剪完的長度照速度算", () => {
  assert.equal(plan(Array(100).fill(still)).length, 1);
  assert.equal(outputSeconds([{ from: 1, to: 4, speed: 1 }, { from: 4, to: 16, speed: 6 }]), 5);
});

const keeps = (cuts, from, to) => cuts.some((s) => s.speed === 1 && s.from <= from && s.to >= to);

test("沒有轉圈的等待：結果從出現的那一刻開始留，出現前的空等剪掉", () => {
  const cuts = plan(typing(3), cursor(9), result, cursor(14), typing(3, 700), cursor(3));
  assert.ok(keeps(cuts, 12, 15.9), JSON.stringify(cuts));
  assert.ok(!cuts.some((s) => s.from < 11 && s.to > 6), "空等只留一小段");
});

test("每 4 秒按鍵換一頁，每一頁都留得到，連第一頁也是", () => {
  const page = (n) => [{ cells: Array.from({ length: 300 }, (_, i) => i), ratio: 0.1 + n / 100 }, ...Array(39).fill(still)];
  const cuts = plan(Array(40).fill(still), page(1), page(2), page(3));
  for (const at of [4, 8, 12]) assert.ok(keeps(cuts, at, at + 3.5), at + " " + JSON.stringify(cuts));
  assert.ok(cuts[0].from >= 3.3, "開頭的空白只留換頁前的半秒");
});

test("最後一格才出現的結果也留得到", () => {
  const cuts = planCuts([...typing(3), ...cursor(9), ...result], 12.1);
  assert.ok(cuts.at(-1).to === 12.1, JSON.stringify(cuts));
});

test("連續幾小時不動的錄影不會出錯", () => {
  assert.equal(planCuts(Array(150000).fill(still), 15000).length, 1);
});

test("說明文件寫的秒數和倍數跟程式一樣", async () => {
  const doc = await readFile(new URL("../screen-recording.md", import.meta.url), "utf8");
  for (const part of [`${WAIT_SPEED} 倍速`, `超過 ${WAIT_SPEED * WAIT_MAX} 秒的加更快、最多剩 ${WAIT_MAX} 秒`, `出現一大片結果後留 ${HOLD.large} 秒`, `小變化後 ${HOLD.small} 秒`, `片尾 ${HOLD.last} 秒`]) assert.ok(doc.includes(part), part);
});

test("cut.json 的欄位拼錯或形狀不對時停下來，不會照樣出片卻沒遮", () => {
  const info = { width: 1280, height: 720, duration: 10 };
  const good = { output: "demo-cut", segments: [{ from: 0, to: 5 }], covers: [{ box: [0, 0, 10, 10] }] };
  checkPlan(good, info);
  for (const [change, message] of [
    [{ cover: good.covers }, /最外層：不認得 cover/],
    [{ covers: [{ ...good.covers[0], form: 3 }] }, /第 1 個遮住的區域：不認得 form/],
    [{ segments: [{ from: 0, to: 5, sped: 2 }] }, /第 1 段：不認得 sped/],
    [{ covers: good.covers[0] }, /covers 要是/],
    [{ covers: [null] }, /第 1 個遮住的區域：要是/],
    [{ covers: [{ ...good.covers[0], color: ["#ffffff"] }] }, /#rrggbb/],
    [{ output: "../demo" }, /output 要是/],
    [{ output: undefined }, /output 要是/],
  ]) assert.throws(() => checkPlan({ ...good, ...change }, info), message);
  assert.throws(() => checkPlan(null, info), /cut.json 有問題/);
});

test("cut.json 寫錯時一次列出全部問題；遮住的區域往外對齊到偶數", () => {
  const info = { width: 1280, height: 720, duration: 10 };
  const bad = { segments: [{ from: 3, to: 2 }, { from: 0, to: 5 }, { from: 4, to: 12, speed: 0 }], covers: [{ box: [1200, 0, 100, 20] }, { box: [0, 0, 5] }, { box: [0, 0, 5, 5], color: "red", from: 3, to: 1 }] };
  assert.throws(() => checkPlan(bad, info), (err) => {
    for (const part of ["第 1 段：from、to", "超過錄影長度 10 秒", "speed 要是", "超出畫面（錄影是 1280×720）", "第 2 個遮住的區域：box", "#rrggbb", "整支都遮"]) assert.ok(err.message.includes(part), part + "\n" + err.message);
    return true;
  });
  assert.throws(() => checkPlan({ output: "a", segments: [{ from: 0, to: 5 }, { from: 4, to: 6 }] }, info), /重疊/);
  assert.throws(() => checkPlan({ output: "a", segments: [] }, info), /至少要留一段/);
  const { segments, covers } = checkPlan({ output: "a", segments: [{ from: 0, to: 5 }], covers: [{ box: [11, 21, 10, 10] }] }, info);
  assert.equal(segments[0].speed, 1);
  assert.deepEqual(covers[0].box, [10, 20, 12, 12]);
});

test("先遮再剪：遮住的時間照原本的錄影算", () => {
  const graph = cutGraph({ segments: [{ from: 2, to: 4, speed: 1 }, { from: 5, to: 11, speed: 6 }], covers: [{ box: [0, 0, 10, 10], color: "#1e1f29", to: 9 }], duration: 20 });
  assert.ok(graph.indexOf("drawbox") < graph.indexOf("trim=2:4"));
  assert.match(graph, /color=0x1e1f29:t=fill:enable='between\(t,-0.05,9.05\)'/);
  assert.match(graph, /trim=5:11,setpts=\(PTS-STARTPTS\)\/6/);
});

test("有遮東西時，檢查圖多抽遮蓋的起訖前後，和畫面變動的每一刻", () => {
  const samples = Array.from({ length: 600 }, () => still); // 每秒 30 格，20 秒
  samples[100] = { cells: [1], ratio: 0.004 }; // 遮住時移動一行
  samples[106] = { cells: [1], ratio: 0.0005 }; // 打一個字
  samples[400] = { cells: [1], ratio: 0.004 }; // 離遮住的時間很遠
  samples[500] = { cells: [1], ratio: 0.06 };
  const { times, skipped } = checkTimes(20, { samples, covers: [{ from: 2, to: 16 }], segments: [{ from: 0, to: 4, speed: 1 }, { from: 4, to: 100, speed: 6 }] });
  const frames = times.map((t) => Math.round(t * 30));
  assert.equal(skipped, 0);
  for (const n of [100, 500, 56, 58, 182, 184]) assert.ok(frames.includes(n), `${n}：${frames}`); // 16 秒是 6 倍速那段的第 12 秒，剪完在第 6 秒
  for (const n of [106, 400]) assert.ok(!frames.includes(n), `${n} 不用看`);
  assert.deepEqual(times, times.toSorted((a, b) => a - b));
  assert.equal(checkTimes(20).times.length, 16, "沒遮就照原本的 16 格");
});

test("一直在捲動時檢查圖有上限：頭、中間、最後都抽得到，沒放進去的格數要說出來", () => {
  const samples = Array.from({ length: 600 }, (_, i) => (i >= 200 && i < 500 ? { cells: [1], ratio: 0.06 } : still));
  const { times, skipped } = checkTimes(20, { samples });
  assert.ok(times.length <= 64 && skipped >= 240, `${times.length} ${skipped}`);
  const inside = times.map((t) => Math.round(t * 30)).filter((n) => n >= 200 && n < 500);
  assert.ok(inside.includes(499), "捲動停下來的那一格");
  assert.ok(inside.every((n, i) => !i || n - inside[i - 1] <= 10), "平均抽，中間不留大空隙");
});

test("遮住用的顏色取最多的那個", () => {
  assert.equal(commonColor(Buffer.from("ffffff1e1f291e1f29000000", "hex")), "#1e1f29");
});

/** 做一段 640×400、10 fps 的錄影：打字 2 秒 → 轉圈 6 秒 → 出結果 → 不動 8 秒；左上角有一塊紅色的「帳號」，帶聲音和地點。 */
async function record(file) {
  const W = 640, H = 400;
  const child = spawn(ffmpegPath, [
    "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${W}x${H}`, "-r", "10", "-i", "-", "-f", "lavfi", "-i", "sine=duration=16.5",
    "-vf", "format=yuv444p,drawbox=x=21:y=11:w=81:h=21:color=red:t=fill", "-metadata", "location=+25.0330+121.5654/", "-metadata", "title=secret-account",
    "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv444p", file,
  ], { stdio: ["pipe", "inherit", "inherit"] });
  const buf = Buffer.alloc(W * H, 30);
  const block = (x, y, w, h, v) => { for (let r = y; r < y + h; r++) buf.fill(v, r * W + x, r * W + x + w); };
  for (let i = 0; i < 160; i++) {
    if (i < 20) block(40 + i * 16, 360, 12, 16, 230);
    else if (i < 80) block(40, 300, 16, 16, i % 2 ? 230 : 30);
    else if (i === 80) for (let r = 0; r < 8; r++) block(40, 80 + r * 24, 500, 12, 200);
    child.stdin.write(Buffer.from(buf));
  }
  child.stdin.end();
  assert.equal((await once(child, "close"))[0], 0);
}

/** 在自己的資料夾裡跑指令；系統暫存資料夾也指到裡面的 tmp，跑完一起刪掉。 */
async function inDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-rec-")), tmp = path.join(dir, "tmp");
  await mkdir(tmp);
  try {
    await fn(dir, (...args) => run("node", [SCRIPT, ...args], { env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp } }), tmp);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const skip = !browserOk && "找不到瀏覽器";

/** 用 draw(i, block) 一格一格畫出 640×400 的無失真錄影；block(x, y, 寬, 高, [r, g, b])。 */
async function draw(file, fps, count, each) {
  const W = 640, H = 400, buf = Buffer.alloc(W * H * 3);
  const child = spawn(ffmpegPath, ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-r", String(fps), "-i", "-", "-c:v", "libx264rgb", "-preset", "ultrafast", "-qp", "0", file], { stdio: ["pipe", "inherit", "inherit"] });
  const block = (x, y, w, h, rgb) => { for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) buf.set(rgb, (r * W + c) * 3); };
  for (let i = 0; i < count; i++) {
    buf.fill(30);
    each(i, block);
    if (!child.stdin.write(Buffer.from(buf))) await once(child.stdin, "drain");
  }
  child.stdin.end();
  assert.equal((await once(child, "close"))[0], 0);
}
const WHITE = [230, 230, 230], RED = [230, 30, 30];

test("真的影片：游標閃完的一點殘影不算動作，一次只變一個像素的小轉圈還是等待", { timeout: 60000 }, () => inDir(async (dir) => {
  const typed = (i, block) => { for (let k = 0; k <= Math.min(i, 24); k++) block(40 + k * 16, 40, 12, 16, WHITE); };
  const blinking = path.join(dir, "blink.mkv"), spinning = path.join(dir, "spin.mkv");
  await Promise.all([
    draw(blinking, 10, 200, (i, block) => {
      typed(i, block);
      const phase = Math.floor(i / 6) % 2;
      if (i > 24 && phase) block(40, 200, 12, 28, WHITE);
      // 閃完後連兩格，同一個位置各變一個像素（縮小後）
      if (i > 60 && i < 120 && i % 6 === 1) block(42, 204, 2, 2, phase ? [90, 90, 90] : WHITE);
    }),
    draw(spinning, 10, 150, (i, block) => {
      typed(i, block);
      // 五個點輪流亮、輪流暗，每一格只有一個點在變
      if (i > 24) for (let k = 0; k < 5; k++) if (Math.floor((i + k) / 5) % 2) block(50 + k * 2, 210, 2, 2, WHITE);
    }),
  ]);
  const cuts = async (file) => { const info = await probe(file); return planCuts(await measure(file, info), info.duration); };
  assert.deepEqual(whys(await cuts(blinking)), ["動作", "停留"]);
  const wait = (await cuts(spinning)).find((s) => s.why === "等待");
  assert.ok(wait && wait.to - wait.from > 10, JSON.stringify(await cuts(spinning)));
}));

test("遮住的內容只露出 0.3 秒，檢查圖也看得到；放不下時提醒，舊的檢查圖會清掉", { skip, timeout: 90000 }, () => inDir(async (dir, cli) => {
  const render = async (name, count, each, covers) => {
    const file = path.join(dir, `${name}.json`);
    if (each) await draw(path.join(dir, `${name}.mkv`), 30, count, each);
    await writeFile(file, JSON.stringify({ video: `${name}.mkv`, output: name + "-cut", covers, segments: [{ from: 0, to: count / 30 }] }));
    return (await cli("render", file)).stdout;
  };
  const red = async (name) => {
    const { stdout } = await ff("-i", path.join(dir, `${name}-cut-check.png`), "-vf", "format=rgb24", "-f", "rawvideo", "-");
    let n = 0;
    for (let i = 0; i < stdout.length; i += 3) if (stdout[i] - stdout[i + 1] > 100) n++;
    return n;
  };
  const page = (name) => path.join(dir, `${name}-cut-check-2.png`);
  const [moved] = await Promise.all([
    // 5.1 秒移到別的位置，5.4 秒消失：只變了畫面的千分之五左右
    render("move", 360, (i, block) => { if (i < 162) block(...(i < 153 ? [40, 40] : [300, 200]), 60, 12, RED); }, [{ box: [30, 30, 90, 32] }]),
    // to 早了 0.3 秒；內容很小，變動量看不出來
    render("early", 360, (i, block) => { if (i < 162) block(40, 40, 24, 6, RED); }, [{ box: [30, 30, 90, 32], to: 5.05 }]),
    render("safe", 360, (i, block) => { if (i < 162) block(40, 40, 60, 12, RED); }, [{ box: [30, 30, 90, 32], to: 5.5 }]),
  ]);
  assert.ok(await red("move") > 20, "移到別的位置");
  assert.ok(await red("early") > 5, "遮蓋太早結束");
  assert.equal(await red("safe"), 0, "遮好的看不到");
  assert.match(moved, /很小的移動可能沒抽到/);
  assert.doesNotMatch(moved, /放不下/);

  const scroll = (i, block) => { for (let k = 0; k < 6; k++) block(40, (i * 7 + k * 60) % 380, 400, 12, WHITE); };
  assert.match(await render("scroll", 150, scroll, [{ box: [500, 10, 40, 20] }]), /還有 \d+ 格放不下/);
  assert.ok(existsSync(page("scroll")), "超過 16 格分成好幾張");
  await render("scroll", 150, null, []);
  assert.ok(!existsSync(page("scroll")), "沒遮的只有一張，上次的第二張要清掉");
}));

test("整條流程：找剪接點、遮住、算出 MP4 與 GIF；不帶出地點與聲音，不蓋掉原有的檔案", { skip, timeout: 90000 }, () => inDir(async (dir, cli) => {
  const video = path.join(dir, "my take.mp4"), out = path.join(dir, "out"), planFile = path.join(out, "cut.json");
  await record(video);
  await cli("plan", video, "--out", out);
  const raw = JSON.parse(await readFile(planFile, "utf8"));
  assert.equal(raw.video, "../my take.mp4");
  assert.deepEqual(whys(raw.segments), ["動作", "等待", "停留"], JSON.stringify(raw.segments));
  await assert.rejects(cli("plan", video, "--out", out), /不覆蓋/);

  await writeFile(planFile, JSON.stringify({ ...raw, covers: [{ box: [19, 9, 85, 25], color: "#1e1e1e" }] }));
  await writeFile(path.join(out, "demo.gif"), "原有的檔案");
  const { stdout } = await cli("render", planFile, "--gif-width", "320");
  assert.match(stdout, /等待的部分加速了，最多 6 倍/);
  assert.equal(await readFile(path.join(out, "demo.gif"), "utf8"), "原有的檔案");
  assert.ok(existsSync(path.join(out, "my take-cut-check.png")));

  const mp4 = path.join(out, "my take-cut.mp4"), gif = path.join(out, "my take-cut.gif");
  const info = await probe(mp4);
  assert.deepEqual([info.width, info.height], [640, 400], "不放大");
  assert.ok(Math.abs(info.duration - outputSeconds(raw.segments)) < 0.2, `${info.duration} ${outputSeconds(raw.segments)}`);
  assert.equal((await probe(gif)).width, 320);
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", mp4]).catch((err) => err);
  assert.doesNotMatch(stderr, /Audio|location|secret/);
  for (const file of [mp4, gif]) {
    const raw = await run(ffmpegPath, ["-v", "error", "-i", file, "-vf", "scale=160:-2:flags=area,format=rgb24", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1e9 });
    let red = 0;
    for (let i = 0; i < raw.stdout.length; i += 3) if (raw.stdout[i] - raw.stdout[i + 1] > 25) red++;
    assert.equal(red, 0, `${path.basename(file)} 每一格都看不到遮住的紅色`);
  }
}));

const ff = (...args) => run(ffmpegPath, ["-y", "-v", "error", ...args], { encoding: "buffer", maxBuffer: 1e9 });
/** 每一格裡 [x, y, 寬, 高] 這一塊的平均顏色。 */
async function colors(file, [x, y, w, h]) {
  const { stdout } = await ff("-i", file, "-vf", `format=rgb24,crop=${w}:${h}:${x}:${y},scale=1:1:flags=area`, "-f", "rawvideo", "-");
  return Array.from({ length: stdout.length / 3 }, (_, i) => [...stdout.subarray(i * 3, i * 3 + 3)]);
}
const near = (a, b, d = 2) => a.every((v, i) => Math.abs(v - b[i]) <= d);

test("有寫 from 的遮蓋：各種幀率都不會早一格露出來；自動取的顏色跟底色一樣", { skip, timeout: 90000 }, () => inDir(async (dir, cli) => {
  // 藍底，3.04 秒前是別的畫面（綠底），之後出現紅色的帳號
  await Promise.all([24, 25, 30, 50].map(async (fps) => {
    const video = path.join(dir, `v${fps}.mp4`), file = path.join(dir, `cut${fps}.json`);
    await ff("-f", "lavfi", "-i", `color=0x045eca:s=320x200:r=${fps}:d=6`, "-vf",
      "drawbox=x=0:y=0:w=320:h=200:color=0x20a040:t=fill:enable='lt(t,3.035)',drawbox=x=40:y=40:w=40:h=20:color=red:t=fill:enable='gte(t,3.035)',scale=out_color_matrix=bt709,format=yuv420p",
      "-colorspace", "bt709", "-crf", "5", video);
    await writeFile(file, JSON.stringify({ video: path.basename(video), output: `v${fps}-cut`, segments: [{ from: 0, to: 6 }], covers: [{ box: [30, 30, 80, 40], from: 3.04 }] }));
    await cli("render", file);
    const inside = await colors(path.join(dir, `v${fps}-cut.mp4`), [44, 44, 30, 12]);
    const base = await colors(path.join(dir, `v${fps}-cut.mp4`), [200, 100, 30, 12]);
    assert.ok(inside.every(([red]) => red < 120), `${fps} fps 每一格都沒有紅色`);
    assert.ok(near(inside.at(-1), base.at(-1)), `${fps} fps：${inside.at(-1)} 要跟底色 ${base.at(-1)} 一樣`);
    assert.ok(inside[60][1] > 130, "遮蓋開始前照原本的畫面");
  }));
}));

test("畫面不動時沒有新的一格：frame 存到那一秒真正看得到的畫面，最後一格延長到檔案結束", { skip, timeout: 60000 }, () => inDir(async (dir, cli, tmp) => {
  // 只有三格：0 秒黑、3 秒紅（一直到 12 秒）、12 秒藍；聲音到 15 秒
  const video = path.join(dir, "vfr.mkv");
  await ff("-f", "lavfi", "-i", "color=black:s=320x200:r=1:d=13", "-f", "lavfi", "-i", "sine=duration=15",
    "-vf", "drawbox=color=red:t=fill:enable='between(t,3,11)',drawbox=color=blue:t=fill:enable='gte(t,12)',select='eq(n,0)+eq(n,3)+eq(n,12)'", "-fps_mode", "vfr", "-c:v", "ffv1", video);
  const frames = await grab(video, [14, 5, 1, 5], "scale=1:1,format=rgb24");
  const seen = await Promise.all(frames.map(async (png, i) => {
    const file = path.join(dir, `${i}.png`);
    await writeFile(file, png);
    return (await colors(file, [0, 0, 1, 1]))[0].map((v) => (v > 128 ? 1 : 0)).join("");
  }));
  assert.deepEqual(seen, ["001", "100", "000", "100"]);

  const shown = (await cli("frame", video, "--at", "5")).stdout.trim();
  assert.ok(shown.startsWith(tmp), "還沒遮的畫面不放在錄影或輸出的資料夾");
  assert.ok((await colors(shown, [0, 0, 320, 200]))[0][0] > 200);

  const out = path.join(dir, "out");
  const { stdout } = await cli("plan", video, "--out", out);
  assert.deepEqual(await readdir(out), ["cut.json"], "沒遮的檢查圖不放在輸出的資料夾");
  assert.ok(existsSync(stdout.match(/檢查圖 (.*?cut-check\.png)/)[1]));
  const { segments } = JSON.parse(await readFile(path.join(out, "cut.json"), "utf8"));
  assert.ok(keeps(segments, 12, 14.9), JSON.stringify(segments));
  await cli("render", path.join(out, "cut.json"));
  assert.ok((await colors(path.join(out, "vfr-cut.mp4"), [0, 0, 320, 200])).at(-1)[2] > 200);
}));

test("使用者自己的 -cut 檔案不會被蓋掉；重新算圖只換掉自己的", { skip, timeout: 60000 }, () => inDir(async (dir, cli) => {
  const video = path.join(dir, "demo.mp4"), mine = path.join(dir, "demo-cut.mp4"), file = path.join(dir, "cut.json");
  await ff("-f", "lavfi", "-i", "testsrc=s=320x200:r=10:d=3", video);
  await writeFile(mine, "自己剪的");
  await cli("plan", video, "--out", dir);
  const raw = JSON.parse(await readFile(file, "utf8"));
  assert.equal(raw.output, "demo-cut-2");
  await cli("render", file);
  await cli("render", file);
  assert.equal(await readFile(mine, "utf8"), "自己剪的");
  assert.ok(existsSync(path.join(dir, "demo-cut-2.gif")));
  await writeFile(file, JSON.stringify({ ...raw, output: "demo" }));
  await assert.rejects(cli("render", file), /會蓋掉錄影檔/);
}));

test("直著拍的錄影照轉正後的寬高；自動取色看遮蓋開始的那一刻", { skip, timeout: 60000 }, () => inDir(async (dir, cli) => {
  const flat = path.join(dir, "flat.mp4"), video = path.join(dir, "phone.mp4"), file = path.join(dir, "cut.json");
  // 前 2 秒綠色，之後白色
  await ff("-f", "lavfi", "-i", "color=white:s=320x200:r=30:d=4", "-vf", "drawbox=color=green:t=fill:enable='lt(t,2)',format=yuv420p", flat);
  await ff("-display_rotation", "90", "-i", flat, "-c", "copy", video);
  const info = await probe(video);
  assert.deepEqual([info.width, info.height], [200, 320]);
  await writeFile(file, JSON.stringify({ video: "phone.mp4", output: "phone-cut", segments: [{ from: 0, to: 4 }], covers: [{ box: [20, 220, 60, 60], from: 3 }] }));
  await cli("render", file);
  assert.ok(near((await colors(path.join(dir, "phone-cut.mp4"), [30, 230, 40, 40])).at(-1), [255, 255, 255], 6));
}));

test("用法不對、檔案不是影片時說明原因", async () => {
  await assert.rejects(run("node", [SCRIPT, "plan", "a.mp4"]), /用法/);
  await assert.rejects(run("node", [SCRIPT, "plan", "沒有這個檔.mp4", "--out", "x"]), /找不到錄影檔/);
  await assert.rejects(run("node", [SCRIPT, "plan", SCRIPT, "--out", "x"]), /讀不出影片/);
});
