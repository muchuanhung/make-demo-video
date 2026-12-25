#!/usr/bin/env node
// 螢幕錄影 → 剪好的 MP4 與 GIF（#66）：等待加速、閒置剪掉、指定區域蓋上純色。只剪，不改畫面上的內容。
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { escapeHtml, launchBrowser, parseArgs, relativePath } from "./lib.mjs";
import { gifArgs, gifColorsOrExit, gifSourcePath, removeGifSource } from "./encode.mjs";
import { ffmpegError } from "./parallel.mjs";

const USAGE = `用法：
  node screen-recording.mjs plan <錄影檔> --out <資料夾>    找剪接點，寫 cut.json 與檢查圖
  node screen-recording.mjs frame <錄影檔> --at <秒>        存一格原尺寸的畫面，量要遮的位置用
  node screen-recording.mjs render <cut.json> [--width 1280（直式 720）] [--gif-width 640（直式 360）] [--gif-fps 12] [--gif-colors 128]`;

// 分析用的小圖：每秒 10 格、320 寬的灰階，切成 8×8 的格子（1280 寬的錄影裡約 32px，兩三個終端機的字）
const FPS = 10;
const WIDTH = 320;
const CELL = 8;
const GAP = 1.2 * FPS;
const PIXEL_DIFF = 12; // 灰階差多少才算變了，濾掉壓縮雜訊
const BLINK = 16; // 一格連同周圍變了幾個像素以上，才可能是游標整塊在閃；高解析度錄影裡的轉圈圖示縮小後只變幾個像素

export const WAIT_SPEED = 6;
export const WAIT_MAX = 4; // 一段等待加速後最多幾秒，再長就加更快
export const HOLD = { lead: 0.5, small: 1.5, large: 4, last: 5 }; // 閒置留幾秒：第一個動作前、小變化後、出了一大片結果後、片尾
const MOVING = 0.01; // 一格變了畫面的多少算大面積在動（捲動、拖視窗）；轉圈的圖示不到千分之二
const LARGE = 0.05; // 一次變了畫面的多少算「出了一大片結果」

const RENDER_FPS = 30;
const CHECK_EVEN = 16; // 檢查圖平均抽幾格
const CHECK_CHANGES = 48; // 有遮東西時，畫面變動的時刻最多再放幾格
const CHECK_NEAR = 0.002; // 遮住的前後一秒內，變了畫面的多少就要看：一行字移動約千分之四，打一個字不到千分之一
const CHECK_PAGE = 16; // 一張檢查圖放幾格，再多字會小到看不清楚

const round = (n) => Math.round(n * 100) / 100;
const most = (samples) => samples.reduce((max, s) => Math.max(max, s.ratio), 0);
/** 一秒固定幾格，第 n 格就是 n / fps 秒時畫面上的內容；錄影在畫面不動時常常不寫新的一格，最後一格一直延長。 */
const steady = (fps) => `fps=${fps}:start_time=0,tpad=stop_mode=clone:stop=-1`;

/** 跑 ffmpeg；onData 收 stdout。回傳 stderr（讀影片資訊用）。 */
function ffmpeg(args, { onData, anyExit = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ["-hide_banner", "-nostdin", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", (d) => onData?.(d));
    child.on("error", reject);
    child.on("close", (code, signal) => (code === 0 || anyExit ? resolve(err) : reject(ffmpegError(code, signal, err))));
  });
}

/** 影片的寬、高、長度；直著拍的影片照轉正後的寬高。 */
export async function probe(file) {
  if (!existsSync(file)) throw new Error(`找不到錄影檔 ${file}`);
  const info = await ffmpeg(["-i", file], { anyExit: true });
  const size = info.match(/Video:.*?[ ,](\d{2,5})x(\d{2,5})/);
  const time = info.match(/Duration: (\d+):(\d+):([\d.]+)/);
  if (!size || !time) throw new Error(`${file} 讀不出影片，請給 mp4、mov、webm 這類錄影檔`);
  const turned = /rotation of -?90/.test(info);
  const [w, h] = turned ? [size[2], size[1]] : [size[1], size[2]];
  return { width: Number(w), height: Number(h), duration: round(time[1] * 3600 + time[2] * 60 + Number(time[3])) };
}

/**
 * 每一格跟前一格比：變了的格子（cells）、其中只是殘影的（echo）與變了畫面的多少（ratio）。
 * 殘影：游標閃完後兩格內，同一塊又變一個像素，是影片壓縮留下的。
 * @returns {Promise<{ cells: number[], echo: number[], ratio: number }[]>}
 */
export async function measure(file, { width, height, duration }, fps = FPS) {
  const h = Math.max(CELL, Math.round((WIDTH * height) / width / 2) * 2);
  const size = WIDTH * h, cols = Math.ceil(WIDTH / CELL);
  const samples = [];
  const blinked = new Map(); // 格子 → 上次整塊在閃是第幾格
  let prev = null, rest = Buffer.alloc(0);
  await ffmpeg(["-v", "error", "-i", file, "-an", "-vf", `${steady(fps)},scale=${WIDTH}:${h}:flags=area,format=gray`, "-frames:v", String(Math.max(1, Math.floor(duration * fps))), "-f", "rawvideo", "-"], {
    onData(chunk) {
      rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      for (; rest.length >= size; rest = rest.subarray(size)) {
        const now = rest.subarray(0, size);
        const cells = new Map(); // 格子 → 變了幾個像素
        let changed = 0;
        for (let i = 0; prev && i < size; i++) {
          if (Math.abs(now[i] - prev[i]) <= PIXEL_DIFF) continue;
          changed++;
          const c = Math.floor(i / WIDTH / CELL) * cols + Math.floor((i % WIDTH) / CELL);
          cells.set(c, (cells.get(c) ?? 0) + 1);
        }
        const echo = [];
        for (const [c, n] of cells) {
          // 游標常常跨在兩三格上，連周圍一起算
          const around = [-1, 0, 1].reduce((sum, row) => sum + [-1, 0, 1].reduce((t, col) => t + (cells.get(c + row * cols + col) ?? 0), 0), 0);
          if (around >= BLINK) blinked.set(c, samples.length);
          else if (n === 1 && samples.length - blinked.get(c) <= 2) echo.push(c);
        }
        samples.push({ cells: [...cells.keys()], echo, ratio: changed / size });
        prev = Buffer.from(now);
      }
    },
  });
  return samples;
}

/** 每一格有沒有變到新的位置：1.2 秒內沒變過的格子才算新的，轉圈、計秒和閃爍的游標一直在同一格，間隔都比這短。 */
function freshness(samples) {
  const last = new Map();
  return samples.map(({ cells }, i) => {
    const isNew = cells.some((c) => i - (last.get(c) ?? -Infinity) > GAP);
    for (const c of cells) last.set(c, i);
    return isNew;
  });
}

/**
 * 每一格是哪一種：
 * play：新的位置一直在變（打字、移動滑鼠、捲動）；wait：同一塊一直在變（轉圈、計秒）；idle：不動，或只有游標在閃。
 * @param {{ cells: number[], echo?: number[], ratio: number }[]} samples
 */
export function classify(samples, fresh = freshness(samples)) {
  const around = (i, half) => [Math.max(0, i - half), Math.min(samples.length, i + half + 1)];
  const solid = samples.map(({ cells, echo }) => (echo?.length ? cells.filter((c) => !echo.includes(c)) : cells));
  const spinning = samples.map((_, i) => {
    const [a, b] = around(i, FPS);
    const count = new Map();
    for (let k = a; k < b; k++) for (const c of solid[k]) count.set(c, (count.get(c) ?? 0) + 1);
    // 游標一秒閃兩下以內，佔不到兩成；連殘影一起算會超過門檻
    return Math.max(0, ...count.values()) / (b - a) >= 0.35;
  });
  const kinds = samples.map((_, i) => {
    if (!spinning[i]) return "idle";
    const [a, b] = around(i, FPS / 2);
    const moving = samples.slice(a, b).filter((s, k) => fresh[a + k] || s.ratio >= MOVING).length;
    return moving / (b - a) >= 0.4 ? "play" : "wait";
  });
  // 沒有東西在轉時，新的位置隔不到 1.2 秒就接著變，算同一段動作；半秒內就結束的（一次跳出來的結果）不算
  let start = -1, end = -1;
  const mark = () => {
    // 新打的字蓋在提示文字的位置上時，頭幾個字不算新的位置：往回接到畫面開始連續在變的地方
    for (let k = start - 1; k >= 0 && start - k <= 3; k--) if (samples[k].cells.length) start = k;
    if (start >= 0 && end - start >= FPS / 2) for (let i = start; i <= end; i++) if (!spinning[i]) kinds[i] = "play";
  };
  fresh.forEach((isNew, i) => {
    if (!isNew) return;
    if (start < 0 || i - end > GAP) {
      mark();
      start = i;
    }
    end = i;
  });
  mark();
  return kinds;
}

/** 連續同一種的合成一段；不到 0.6 秒的閒置併進隔壁，不到 1.5 秒的等待當成動作，
 * 兩段等待之間不到 0.6 秒的動作當成等待，免得剪得太碎、忽快忽慢。 */
function tidy(kinds) {
  const group = (list) => list.reduce((runs, { kind, start, end }) => {
    if (runs.at(-1)?.kind === kind) runs.at(-1).end = end;
    else runs.push({ kind, start, end });
    return runs;
  }, []);
  let runs = group(kinds.map((kind, i) => ({ kind, start: i, end: i + 1 })));
  runs = group(runs.map((r) => (r.kind === "wait" && r.end - r.start < 1.5 * FPS ? { ...r, kind: "play" } : r)));
  const short = (r) => r.end - r.start < 0.6 * FPS;
  runs = group(runs.map((r, i) => (r.kind === "play" && short(r) && runs[i - 1]?.kind === "wait" && runs[i + 1]?.kind === "wait" ? { ...r, kind: "wait" } : r)));
  return group(runs.map((r, i) => (r.kind === "idle" && short(r) ? { ...r, kind: (runs[i + 1] ?? runs[i - 1] ?? r).kind } : r)));
}

/**
 * 剪接點：動作照原速、等待加速、閒置只留讀得完的時間，其餘不列（不列就是剪掉）。時間是原本錄影裡的秒數。
 * @returns {{ from: number, to: number, speed: number, why: string }[]}
 */
export function planCuts(samples, duration) {
  const fresh = freshness(samples);
  const runs = tidy(classify(samples, fresh));
  // 倒著看也是新的，就是變了以後沒再動：內容出現後會留著，游標會接著閃
  const settled = freshness(samples.toReversed()).reverse();
  const segments = [];
  const add = (from, to, speed, why) => {
    const prev = segments.at(-1);
    if (to - from < 0.05) return;
    if (prev && prev.to === from && prev.speed === speed && prev.why === why) prev.to = to;
    else segments.push({ from, to, speed, why });
  };
  runs.forEach((run, r) => {
    const from = round(run.start / FPS), to = r === runs.length - 1 ? duration : round(run.end / FPS);
    if (run.kind === "play") return add(from, to, 1, "動作");
    if (run.kind === "wait") return add(from, to, Math.ceil(Math.max(WAIT_SPEED, (to - from) / WAIT_MAX)), "等待");
    // 閒置中途跳出新內容（沒有轉圈的等待、按鍵換頁）就從那一刻切開，每一塊各留讀得完的時間
    const starts = [run.start];
    let last = r === 0 ? -Infinity : run.start;
    for (let i = run.start + 1; i < run.end; i++) {
      if (!settled[i] || (!fresh[i] && samples[i].ratio < MOVING)) continue;
      if (i - last >= FPS / 2) starts.push(i);
      last = i;
    }
    starts.forEach((start, k) => {
      const next = starts[k + 1] ?? run.end;
      // 第一格取樣時內容可能已經出現，往前多留一格
      const a = k ? round((start - 1) / FPS) : from, b = k === starts.length - 1 ? to : round((next - 1) / FPS);
      // 開頭留最後面，接著就是第一個動作或內容
      if (r === 0 && k === 0 && b < duration) return add(round(Math.max(a, b - HOLD.lead)), b, 1, "停留");
      // 停下來之前兩秒內出現的內容，也是這時候要讀的
      const large = most(samples.slice(k ? start : Math.max(0, start - 2 * FPS), next)) >= LARGE;
      const hold = b === duration ? HOLD.last : large ? HOLD.large : HOLD.small;
      add(a, round(Math.min(b, a + hold)), 1, "停留");
    });
  });
  return segments;
}

export const outputSeconds = (segments) => round(segments.reduce((sum, s) => sum + (s.to - s.from) / s.speed, 0));

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const KEYS = { plan: ["video", "output", "covers", "segments"], cover: ["box", "color", "from", "to", "why"], segment: ["from", "to", "speed", "why"] };

/** 檢查 cut.json（人會改）；回傳補好預設值的內容，有問題就丟出全部問題。 */
export function checkPlan(plan, { width, height, duration }) {
  const problems = [];
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  // 欄位拼錯時要停下來：covers 寫成 cover 若照樣出片，該遮的就露出來了
  const known = (value, keys, where) => {
    if (!isObject(value)) return problems.push(`${where}：要是 { … }`), {};
    const extra = Object.keys(value).filter((k) => !keys.includes(k));
    if (extra.length) problems.push(`${where}：不認得 ${extra.join("、")}，可以寫的有 ${keys.join("、")}`);
    return value;
  };
  const listOf = (value, name) => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) problems.push(`${name} 要是 [ … ]`);
    return Array.isArray(value) ? value : [];
  };
  plan = known(plan, KEYS.plan, "最外層");
  const { output } = plan;
  if (typeof output !== "string" || !output || /[/\\]/.test(output)) problems.push("output 要是輸出的檔名（不含副檔名和資料夾），例如 demo-cut");
  const segments = listOf(plan.segments, "segments").map((s, i) => ({ speed: 1, ...known(s, KEYS.segment, `第 ${i + 1} 段`) }));
  if (!segments.length) problems.push("segments 是空的，至少要留一段");
  segments.forEach((s, i) => {
    const where = `第 ${i + 1} 段`;
    if (!num(s.from) || !num(s.to) || s.from < 0 || s.to <= s.from) problems.push(`${where}：from、to 要是秒數，而且 to 比 from 大`);
    else if (s.to > duration + 0.05) problems.push(`${where}：to 是 ${s.to}，超過錄影長度 ${duration} 秒`);
    else if (i && s.from < segments[i - 1].to) problems.push(`${where}：從 ${s.from} 開始，跟前一段重疊；要照時間順序排`);
    if (!num(s.speed) || s.speed < 0.5 || s.speed > 100) problems.push(`${where}：speed 要是 0.5–100 的數字（1 是原速）`);
  });
  const covers = listOf(plan.covers, "covers").map((c, i) => {
    const where = `第 ${i + 1} 個遮住的區域`;
    c = known(c, KEYS.cover, where);
    const [x, y, w, h] = Array.isArray(c.box) && c.box.length === 4 && c.box.every(num) ? c.box : [];
    if (!(w > 0 && h > 0)) problems.push(`${where}：box 要是 [x, y, 寬, 高]（原本錄影的像素）`);
    else if (x < 0 || y < 0 || x + w > width || y + h > height) problems.push(`${where}：box 超出畫面（錄影是 ${width}×${height}）`);
    if (c.color !== undefined && !(typeof c.color === "string" && /^#[0-9a-f]{6}$/i.test(c.color))) problems.push(`${where}：color 要寫成 #rrggbb；不寫就取這一塊最多的顏色`);
    if ((c.from !== undefined && !num(c.from)) || (c.to !== undefined && !num(c.to)) || c.to <= c.from) problems.push(`${where}：from、to 要是秒數，而且 to 比 from 大；不寫就整支都遮`);
    // 影片的顏色兩個像素存一格，邊界往外對齊到偶數，邊緣才不會透出底下的顏色
    const left = Math.floor(x / 2) * 2, top = Math.floor(y / 2) * 2;
    return { ...c, box: [left, top, Math.min(width, Math.ceil((x + w) / 2) * 2) - left, Math.min(height, Math.ceil((y + h) / 2) * 2) - top] };
  });
  if (problems.length) throw new Error("cut.json 有問題：\n- " + problems.join("\n- "));
  return { output, segments, covers };
}

/** 遮住（照原本的時間）→ 剪出每一段、調速度 → 接起來。輸出是 [cut]。 */
export function cutGraph({ segments, covers, duration }) {
  const boxes = covers.map(({ box: [x, y, w, h], color, from, to }) => {
    // 轉成固定格數時，畫面會挪到最近的一格，可能早一點或晚一點出現：前後各多遮 0.05 秒（一格多）
    const when = from === undefined && to === undefined ? "" : `:enable='between(t,${round((from ?? 0) - 0.05)},${round((to ?? 1e6) + 0.05)})'`;
    return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${color.replace("#", "0x")}:t=fill${when}`;
  });
  const n = segments.length;
  return [
    `[0:v]${[steady(RENDER_FPS), `trim=end=${duration}`, ...boxes].join(",")},split=${n}${segments.map((_, i) => `[s${i}]`).join("")}`,
    ...segments.map((s, i) => `[s${i}]trim=${s.from}:${s.to},setpts=(PTS-STARTPTS)/${s.speed}[c${i}]`),
    `${segments.map((_, i) => `[c${i}]`).join("")}concat=n=${n},fps=${RENDER_FPS}[cut]`,
  ].join(";");
}

/** rgb24 畫面裡最多的顏色，通常就是底色。 */
export function commonColor(rgb) {
  const count = new Map();
  let best = "000000";
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const hex = rgb.toString("hex", i, i + 3);
    count.set(hex, (count.get(hex) ?? 0) + 1);
    if (count.get(hex) > (count.get(best) ?? 0)) best = hex;
  }
  return "#" + best;
}

/** 從頭讀一次影片，取出這幾秒時畫面上的內容（跟算圖用同一種取格方式）；format 是輸出格式的參數。 */
async function stills(file, times, filter, format) {
  const frames = times.map((t) => Math.round(Math.max(0, t) * RENDER_FPS));
  const wanted = [...new Set(frames)].sort((a, b) => a - b), parts = [];
  await ffmpeg([
    "-v", "error", "-i", file, "-an", "-vf", `${steady(RENDER_FPS)},select='${wanted.map((n) => `eq(n,${n})`).join("+")}',${filter}`,
    "-fps_mode", "passthrough", "-frames:v", String(wanted.length), ...format, "-",
  ], { onData: (d) => parts.push(d) });
  return { data: Buffer.concat(parts), order: frames.map((n) => wanted.indexOf(n)) };
}

const PNG_END = Buffer.from("49454e44ae426082", "hex"); // IEND 與它的檢查碼

/** 影片這幾秒的 PNG，順序跟 times 一樣。 */
export async function grab(file, times, filter = "null") {
  const { data, order } = await stills(file, times, filter, ["-c:v", "png", "-f", "image2pipe"]);
  const pngs = [];
  for (let from = 0, end; (end = data.indexOf(PNG_END, from)) >= 0; from = end + PNG_END.length) pngs.push(data.subarray(from, end + PNG_END.length));
  return order.map((k, i) => pngs[k] ?? (() => { throw new Error(`${file} 在 ${round(times[i])} 秒沒有畫面`); })());
}

/** 原本錄影的第 t 秒在剪好的影片裡是第幾秒；剪掉的時間算到下一段開頭。 */
function cutTime(segments, t) {
  let at = 0;
  for (const { from, to, speed } of segments) {
    if (t < to) return at + Math.max(0, t - from) / speed;
    at += (to - from) / speed;
  }
  return at;
}

/**
 * 檢查圖要抽剪好的影片的哪幾秒：平均 16 格；有遮東西時再加上每個遮蓋起訖的前後，和畫面變動的時刻（samples，每秒 RENDER_FPS 格），
 * 因為起訖寫錯，或畫面一捲動，遮住的內容就會露出來，常常不到半秒。skipped 是放不下的格數。
 */
export function checkTimes(total, { samples = [], covers = [], segments = [] } = {}) {
  const last = Math.max(0, Math.floor((total - 0.05) * RENDER_FPS));
  const frame = (t) => Math.min(last, Math.max(0, Math.round(t * RENDER_FPS)));
  const frames = new Set(Array.from({ length: CHECK_EVEN }, (_, i) => frame((i * (total - 0.15)) / (CHECK_EVEN - 1))));
  const spans = covers.map(({ from, to }) => [from === undefined ? 0 : cutTime(segments, from), to === undefined ? total : cutTime(segments, to)]);
  // 加速的段落裡露出來的時間更短，所以緊接的一格和隔幾格都看
  covers.forEach(({ from, to }, i) => {
    if (from !== undefined) for (const n of [4, 2]) frames.add(frame(spans[i][0] - n / RENDER_FPS));
    if (to !== undefined) for (const n of [2, 4]) frames.add(frame(spans[i][1] + n / RENDER_FPS));
  });
  const near = (t) => spans.some(([from, to]) => t >= from - 1 && t <= to + 1);
  const changes = samples.flatMap(({ ratio }, i) => (i <= last && !frames.has(i) && (ratio >= MOVING || (ratio >= CHECK_NEAR && near(i / RENDER_FPS))) ? [i] : []));
  const count = Math.min(changes.length, CHECK_CHANGES);
  for (let i = 0; i < count; i++) frames.add(changes[Math.round((i * (changes.length - 1)) / Math.max(1, count - 1))]);
  return { times: [...frames].sort((a, b) => a - b).map((n) => n / RENDER_FPS), skipped: changes.length - count };
}

/** 還沒遮的畫面放系統暫存資料夾：<out> 通常會一起 commit，不能留在那裡。 */
const privateDir = () => mkdtemp(path.join(os.tmpdir(), "mdv-recording-"));

/** 檢查圖：一格格畫面配說明，排成一張。 */
async function sheet(out, cells, portrait) {
  const width = portrait ? 220 : 380;
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;padding:16px;width:${(width + 12) * 4}px;background:#fff;color:#111;font:14px/1.5 "PingFang TC","Noto Sans TC",sans-serif;display:flex;flex-wrap:wrap;gap:12px}
    figure{margin:0;width:${width}px}img{width:100%;display:block;border:1px solid #ccc}</style>${cells
    .map((c) => `<figure><img src="data:image/png;base64,${c.png.toString("base64")}"><figcaption>${escapeHtml(c.label)}</figcaption></figure>`).join("")}`;
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: (width + 12) * 4 + 32, height: 400 } });
    await page.setContent(html);
    await page.screenshot({ path: out, fullPage: true });
  } finally {
    await browser.close();
  }
}

const list = (segments) => segments.map((s, i) => `  ${i + 1}. ${s.from}–${s.to} 秒 ${s.why ?? ""}${s.speed === 1 ? "" : `（${s.speed} 倍速）`}`).join("\n");

/** 輸出的檔案：MP4、GIF、檢查圖（超過一張時，後面的加 -2、-3）。 */
const outputs = (base) => [base + ".mp4", base + ".gif", base + "-check.png"];

async function plan(video, args) {
  const out = path.resolve(args.out), file = path.join(out, "cut.json");
  if (existsSync(file)) throw new Error(`${file} 已經有了，裡面可能有手動改過的剪接點，不覆蓋；要重找就先移走它，或換一個 --out`);
  const info = await probe(video);
  const samples = await measure(video, info);
  const segments = planCuts(samples, info.duration);
  if (!segments.length) throw new Error(`錄影只有 ${info.duration} 秒，太短了，沒有東西可以剪`);
  // 每一段的頭尾各一格：看得出有沒有剪在動作中間、有沒有要遮的東西
  const at = segments.flatMap((s, i) => [[i, s, s.from, "開始"], [i, s, Math.max(s.from, s.to - 0.1), "結束"]]);
  const pngs = await grab(video, at.map(([, , t]) => t), `scale=${info.height > info.width ? 440 : 760}:-2`);
  const check = path.join(await privateDir(), "cut-check.png");
  await sheet(check, at.map(([i, s, t, edge], k) => ({
    png: pngs[k], label: `第 ${i + 1} 段${edge}｜${round(t)} 秒｜${s.why}${s.speed === 1 ? "" : ` ${s.speed} 倍速`}`,
  })), info.height > info.width);
  // 輸出的檔名在這裡就挑好沒人用的，重新算圖時只會換掉自己的檔案
  const name = path.parse(video).name + "-cut";
  const taken = (base) => outputs(path.join(out, base)).some((f) => existsSync(f));
  let output = name;
  for (let n = 2; taken(output); n++) output = `${name}-${n}`;
  await mkdir(out, { recursive: true });
  await writeFile(file, `{
  "video": ${JSON.stringify(relativePath(out, path.resolve(video)))},
  "output": ${JSON.stringify(output)},
  "covers": [],
  "segments": [
${segments.map((s) => "    " + JSON.stringify(s)).join(",\n")}
  ]
}
`);
  console.log(`${info.duration} 秒 → ${outputSeconds(segments)} 秒，留 ${segments.length} 段（錄影 ${info.width}×${info.height}）\n${list(segments)}`);
  console.log(`剪接點 ${file}\n檢查圖 ${check}（每一段的頭尾，還沒遮；看過再算圖）`);
}

async function frame(video, args) {
  const at = Number(args.at);
  const info = await probe(video);
  if (args.at === undefined || !(at >= 0 && at < info.duration)) throw new Error(`--at 要是 0 到 ${info.duration} 之間的秒數`);
  const file = path.join(await privateDir(), `frame-${at}.png`);
  await writeFile(file, (await grab(video, [at]))[0]);
  console.log(file);
}

async function render(planFile, args) {
  const colors = gifColorsOrExit(args["gif-colors"]);
  const dir = path.dirname(path.resolve(planFile));
  const raw = JSON.parse(await readFile(planFile, "utf8"));
  if (typeof raw?.video !== "string") throw new Error("cut.json 少了 video（錄影檔的路徑，相對於 cut.json）");
  const video = path.resolve(dir, raw.video);
  const info = await probe(video);
  const { output, segments, covers } = checkPlan(raw, info);
  for (const c of covers) {
    if (c.color) continue;
    const [x, y, w, h] = c.box;
    // drawbox 一律用 bt601 換算顏色，取色也用同一種，蓋上去才會跟底色一樣
    // 晚一點點取：剛好在 from 那一刻，拿到的可能還是前一個畫面
    const { data } = await stills(video, [(c.from ?? segments[0].from) + 0.05], `scale=in_color_matrix=bt601:in_range=tv,format=rgb24,crop=${w}:${h}:${x}:${y}`, ["-f", "rawvideo"]);
    c.color = commonColor(data);
  }

  const portrait = info.height > info.width;
  const size = (arg, fallback, label) => {
    const n = Number(arg ?? fallback);
    if (!Number.isInteger(n) || n < 100) throw new Error(`${label} 要是 100 以上的整數`);
    return Math.floor(Math.min(info.width, n) / 2) * 2;
  };
  const width = size(args.width, portrait ? 720 : 1280, "--width");
  const gifWidth = size(args["gif-width"], portrait ? 360 : 640, "--gif-width");
  const gifFps = Number(args["gif-fps"] ?? 12);
  if (!(gifFps >= 1 && gifFps <= 30)) throw new Error("--gif-fps 要是 1–30 的數字");

  const [mp4, gif, check] = outputs(path.join(dir, output));
  if ([mp4, gif].some((f) => existsSync(f) && realpathSync(f) === realpathSync(video))) throw new Error(`output 是 ${output}，會蓋掉錄影檔，請換一個名字`);
  const source = await gifSourcePath();
  try {
    // 螢幕錄影和手機錄影會帶地點、裝置、日期，-map_metadata -1 全部拿掉；聲音也不留
    await ffmpeg([
      "-y", "-v", "error", "-i", video,
      "-filter_complex", `${cutGraph({ segments, covers, duration: info.duration })};[cut]split=2[a][b];[a]scale=${width}:-2:flags=lanczos,format=yuv420p[v];[b]fps=${gifFps},scale=${gifWidth}:-2:flags=lanczos[g]`,
      "-map", "[v]", "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", mp4,
      "-map", "[g]", "-c:v", "ffv1", source,
    ]);
    await ffmpeg(gifArgs(source, gif, { colors }));
  } finally {
    await removeGifSource(source);
  }

  // 抽剪好的影片：遮的東西會跟著畫面捲走，只看剪接點看不出來
  const cut = await probe(mp4), total = cut.duration;
  const { times, skipped } = checkTimes(total, covers.length ? { samples: await measure(mp4, cut, RENDER_FPS), covers, segments } : {});
  const pngs = await grab(mp4, times, "scale=760:-2");
  const cells = times.map((t, i) => ({ png: pngs[i], label: `${round(t)} 秒` }));
  const page = (n) => (n === 1 ? check : check.replace(/\.png$/, `-${n}.png`));
  const checks = [];
  for (let i = 0; i < cells.length; i += CHECK_PAGE) {
    checks.push(page(checks.length + 1));
    await sheet(checks.at(-1), cells.slice(i, i + CHECK_PAGE), portrait);
  }
  // 上次算圖留下的後幾張已經不是這支影片的，不清掉會看錯
  for (let n = checks.length + 1; existsSync(page(n)); n++) await rm(page(n));

  const mb = (await stat(gif)).size / 1048576;
  console.log(`完成：${info.duration} 秒 → ${total} 秒，遮住 ${covers.length} 個區域\nMP4   ${mp4}\nGIF   ${gif}（${gifWidth} 寬、${mb.toFixed(1)} MB）\n檢查圖 ${checks.join("\n       ")}\n（公開前每一張都要看過：有沒有帳號、信箱、金鑰）`);
  if (covers.length) console.log("提醒：檢查圖抽了遮蓋起訖和畫面變動的時刻，但很小的移動可能沒抽到；遮住的內容移動過，就要逐格看過 MP4");
  if (skipped) console.log(`提醒：畫面一直在變，檢查圖還有 ${skipped} 格放不下，請逐格看過 MP4`);
  if (mb > 5) console.log("提醒：GIF 超過 5 MB，放 README 偏大；加 --gif-colors 64 --gif-fps 10，或剪短一點");
  const fastest = Math.max(...segments.map((s) => s.speed));
  if (fastest > 1) console.log(`放進 README 或 PR 時請照實寫：等待的部分加速了，最多 ${fastest} 倍`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command, file] = args._;
  const run = { plan, frame, render }[command];
  if (!run || !file || (command === "plan" && !args.out)) {
    console.error(USAGE);
    process.exit(2);
  }
  await run(file, args);
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
