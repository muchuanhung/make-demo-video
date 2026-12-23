#!/usr/bin/env node
// README 用的動態 WebP：跟 GIF 一樣自動播放、循環，檔案大約少四成。GitHub 要整張下載完才顯示 GIF，太大時那裡會空白很久。
// 用法：node examples/webp.mjs <影片.mp4> [--fps 15] [--width 800] [--quality 70]（輸出同名的 .webp）
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { parseArgs } from "../skills/make-demo-video/scripts/lib.mjs";
const { default: ffmpegPath } = await import("../skills/make-demo-video/node_modules/ffmpeg-static/index.js");

export async function toWebp(input, output, { fps = 15, width = 800, quality = 70 } = {}) {
  const child = spawn(ffmpegPath, ["-y", "-loglevel", "error", "-i", input, "-vf", `fps=${fps},scale=${width}:-1:flags=lanczos`,
    "-c:v", "libwebp_anim", "-loop", "0", "-quality", String(quality), output], { stdio: ["ignore", "ignore", "inherit"] });
  const [code] = await once(child, "close");
  if (code !== 0) throw new Error(`轉 WebP 失敗：${input}`);
}

if (process.argv[1] === import.meta.filename) {
  const { _: [input], fps, width, quality } = parseArgs(process.argv.slice(2));
  if (!input?.endsWith(".mp4")) {
    console.error("用法：node examples/webp.mjs <影片.mp4> [--fps 15] [--width 800] [--quality 70]");
    process.exit(2);
  }
  const output = path.format({ ...path.parse(input), base: undefined, ext: ".webp" });
  await toWebp(input, output, { fps, width, quality });
  console.log(output);
}
