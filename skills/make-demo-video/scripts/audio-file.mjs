// 讀使用者的錄音檔（m4a、mp3、wav… ffmpeg 讀得懂的都可以）：轉成單聲道再一塊一塊交出去，長錄音不會整段留在記憶體。
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";

/** 用 ffmpeg 把錄音轉成單聲道的指定取樣率與格式，輸出一塊一塊交給 onData。 */
export function decode(file, rate, args, onData) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ["-loglevel", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(rate), ...args, "pipe:1"]);
    const err = [];
    child.stdout.on("data", onData);
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`讀不了這個錄音檔（${path.basename(file)}）：${Buffer.concat(err).toString().trim().slice(0, 300)}`))));
  });
}

/** 只留錄音裡的這幾段（[{ from, to }]，秒），回傳每段的取樣（-1～1）；整個檔案只解一次。 */
export async function readRanges(file, rate, ranges) {
  const parts = ranges.map((r) => {
    const start = Math.round(r.from * rate) * 2;
    return { start, buf: Buffer.alloc(Math.max(0, Math.round(r.to * rate) * 2 - start)) };
  });
  let at = 0;
  await decode(file, rate, ["-f", "s16le"], (d) => {
    for (const p of parts) {
      const from = Math.max(at, p.start), to = Math.min(at + d.length, p.start + p.buf.length);
      if (from < to) d.copy(p.buf, from - p.start, from - at, to - at);
    }
    at += d.length;
  });
  return parts.map(({ buf }) => Float32Array.from({ length: buf.length / 2 }, (_, i) => buf.readInt16LE(i * 2) / 32768));
}

/** 檔案內容的指紋（sha256 前 16 碼）。 */
export async function fileId(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex").slice(0, 16);
}
