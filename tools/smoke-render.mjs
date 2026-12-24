#!/usr/bin/env node
// 把範例實際算成影片，檢查 MP4、GIF 真的做得出來。CI 在 Linux、Windows 各跑一次。
//
// 用法：node tools/smoke-render.mjs [--out smoke-out]
//
// 範例先複製到名稱有空白、中文、# 的資料夾再算：使用者的資料夾常常長這樣。
// 檢查尺寸、長度、聲音，每一幕各取一格看是不是空白、跟前一幕一不一樣。
// 字型與版面對不對、有沒有少字，要看抽出來的 *-N.jpg（每一幕一張）。

import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadStoryboard } from "../skills/make-demo-video/scripts/lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = path.join(ROOT, "skills", "make-demo-video");
const ffmpeg = createRequire(path.join(SKILL, "package.json"))("ffmpeg-static");

const CASES = [
  { id: "weather-board", style: "studio", audio: false },
  { id: "weekly-report", style: "style.json", audio: true },
];
const MIN_CONTRAST = 100; // 一格裡最亮與最暗至少差這麼多（0–255）；空白的畫面是 0
const MIN_CHANGE = 0.5; // 相鄰兩幕平均每個像素至少差這麼多；同一格重複是 0

const { values } = parseArgs({ options: { out: { type: "string", default: "smoke-out" } } });
const out = path.resolve(values.out);
mkdirSync(out, { recursive: true });

function ff(args, encoding = "utf8") {
  const r = spawnSync(ffmpeg, ["-hide_banner", "-nostdin", "-y", ...args], { encoding, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`ffmpeg 結束碼 ${r.status}：${String(r.stderr).slice(-400)}`);
  return r;
}

/** 讀一支影片：尺寸、解碼得出來的長度、最大音量（沒有聲音是 null）。 */
function probe(file) {
  const text = ff(["-i", file, "-af", "volumedetect", "-f", "null", "-"]).stderr;
  const time = [...text.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].at(-1);
  return {
    size: /Video: .*?, (\d{2,5}x\d{2,5})/.exec(text)?.[1],
    seconds: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 0,
    volume: /max_volume: (-?[\d.]+) dB/.exec(text)?.[1] ?? null,
  };
}

/** 影片在 t 秒那一格，縮成 320×180 的灰階。 */
const gray = (file, t) => ff(["-loglevel", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "scale=320:180,format=gray", "-f", "rawvideo", "-"], "buffer").stdout;
const contrast = (buf) => buf.reduce((m, v) => Math.max(m, v), 0) - buf.reduce((m, v) => Math.min(m, v), 255);
const change = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

/** 每一幕取 85% 的時間點（進場都結束了、還沒換幕）：不能是空白，也不能跟前一幕一樣。 */
function sceneProblems(file, label, times) {
  const frames = times.map((t) => gray(file, t));
  return frames.flatMap((f, i) => {
    if (!f.length) return [`${label}：第 ${i + 1} 幕（${times[i].toFixed(1)} 秒）讀不到畫面`];
    const found = [];
    if (contrast(f) < MIN_CONTRAST) found.push(`${label}：第 ${i + 1} 幕（${times[i].toFixed(1)} 秒）幾乎是空白（亮度差 ${contrast(f)}）`);
    if (i && change(f, frames[i - 1]) < MIN_CHANGE) found.push(`${label}：第 ${i + 1} 幕跟前一幕的畫面一樣（平均只差 ${change(f, frames[i - 1]).toFixed(2)}）`);
    return found;
  });
}

async function smoke({ id, style, audio }, dir) {
  const work = path.join(dir, id);
  // 不用 cpSync：Node 22 在 Windows 上會把路徑裡的中文弄壞
  await cp(path.join(ROOT, "examples", id), work, { recursive: true });
  const dest = path.join(work, "輸出"), storyboard = path.join(work, "storyboard.json");
  mkdirSync(dest);
  const { duration, scenes } = await loadStoryboard(storyboard);
  let start = 0;
  const times = scenes.map(({ seconds }) => (start += seconds) - seconds * 0.15);
  const started = Date.now();
  const r = spawnSync(process.execPath, [
    path.join(SKILL, "scripts", "render.mjs"), "--storyboard", storyboard,
    "--style", style.endsWith(".json") ? path.join(work, style) : style, "--out", dest, "--no-open",
  ], { stdio: "inherit" });
  if (r.status !== 0) return [`${id}：render.mjs 結束碼 ${r.status}`];
  const problems = [];
  for (const [name, size] of [["demo.mp4", "1280x720"], ["demo.gif", "640x360"]]) {
    const file = path.join(dest, name), label = `${id}/${name}`;
    if (!existsSync(file)) { problems.push(`沒有 ${label}`); continue; }
    copyFileSync(file, path.join(out, `${id}${path.extname(name)}`));
    const p = probe(file);
    console.log(`${label}：${p.size}、${p.seconds.toFixed(1)} 秒、${(statSync(file).size / 1e6).toFixed(1)} MB、最大音量 ${p.volume ?? "無聲"}`);
    if (p.size !== size) problems.push(`${label}：尺寸是 ${p.size}，應該是 ${size}`);
    if (Math.abs(p.seconds - duration) > 0.5) problems.push(`${label}：長度 ${p.seconds} 秒，應該是 ${duration} 秒左右`);
    if (name === "demo.mp4" && audio !== (p.volume !== null && Number(p.volume) > -30)) problems.push(`${label}：${audio ? "應該有旁白" : "不該有聲音"}，最大音量是 ${p.volume}`);
    problems.push(...sceneProblems(file, label, times));
    if (name === "demo.mp4") times.forEach((t, i) => ff(["-loglevel", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-q:v", "3", path.join(out, `${id}-${i + 1}.jpg`)]));
  }
  if (!existsSync(path.join(dest, "demo.html"))) problems.push(`${id}：沒有結果頁 demo.html`);
  console.log(`${id}：花了 ${Math.round((Date.now() - started) / 1000)} 秒\n`);
  return problems;
}

const dir = mkdtempSync(path.join(tmpdir(), "mdv 示範 影片 #1-"));
try {
  const problems = [];
  for (const c of CASES) problems.push(...(await smoke(c, dir)));
  if (problems.length) {
    console.error(problems.map((p) => `- ${p}`).join("\n"));
    process.exitCode = 1;
  } else console.log(`${process.platform}：${CASES.length} 支範例都算得出來。成片與畫面在 ${out}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
