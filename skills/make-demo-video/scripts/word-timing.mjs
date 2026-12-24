#!/usr/bin/env node
// 逐字時間（SenseVoice 語音轉文字）的安裝：看還缺什麼、要下載多少，問過使用者才加 --install 下載。
// 用法：node word-timing.mjs [--install] [--json]
//   不加參數只印出狀態；--json 印成一行 { dir, ready, missing, mb, diskMb }。
//   --install 下載模型、簡繁字表與切段用的 VAD，用 npm 裝 sherpa-onnx-node 到快取資料夾（預設 ~/.cache/make-demo-video/word-timing）。
// 裝好後再跑一次 narrate.mjs：已經合成的旁白不重新合成，只補上逐字時間。
import path from "node:path";
import { pathToFileURL } from "node:url";
import { npm, run } from "./downloads.mjs";
import { parseArgs, relativePath } from "./lib.mjs";
import { installHint, installWordTiming, wordTimingStatus } from "./word-timing/assets.mjs";

/**
 * 解開 .tar.bz2。在那一包所在的資料夾裡跑、只給相對路徑：Windows 內建的 tar 打不開路徑裡系統語言以外的字
 * （例如英文 Windows 上的中文使用者名稱），Git Bash 的 GNU tar 會把 C: 當成遠端主機。
 */
export const untar = (archive, outDir, members) => {
  const dir = path.dirname(archive);
  return run("tar", ["-xjf", path.basename(archive), "-C", relativePath(dir, outDir), ...members], dir);
};

async function main() {
  const args = parseArgs(process.argv.slice(2), ["install", "json"]);
  if (!args.install) {
    const s = wordTimingStatus();
    console.log(args.json ? JSON.stringify(s) : installHint(s));
    return;
  }
  const started = Date.now();
  const s = await installWordTiming({ npm, untar, log: (m) => console.log(m) });
  console.log(`逐字時間裝好了（${s.dir}），花了 ${Math.round((Date.now() - started) / 1000)} 秒。再跑一次 narrate.mjs 補上逐字時間（已經合成的旁白不會重新合成）。`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
