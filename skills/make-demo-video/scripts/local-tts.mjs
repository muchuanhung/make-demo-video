#!/usr/bin/env node
// 本機語音（PrimeTTS）的安裝：看還缺什麼、要下載多少，問過使用者才加 --install 下載。
// 用法：node local-tts.mjs [--install] [--json]
//   不加參數只印出狀態；--json 印成一行 { dir, ready, missing, mb, diskMb }。
//   --install 下載模型與字表、用 npm 裝 onnxruntime-node 到快取資料夾（預設 ~/.cache/make-demo-video/local-tts）。
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "./lib.mjs";
import { installHint, installLocalTts, localTtsStatus } from "./local-tts/assets.mjs";

const npm = (args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`npm 結束碼 ${code}`))));
  });

async function main() {
  const args = parseArgs(process.argv.slice(2), ["install", "json"]);
  if (!args.install) {
    const s = localTtsStatus();
    console.log(args.json ? JSON.stringify(s) : installHint(s));
    return;
  }
  const started = Date.now();
  const s = await installLocalTts({ npm, readLocal: (f) => readFile(f), log: (m) => console.log(m) });
  // 面板（hooks/register.tsx）認「本機語音裝好了」這幾個字重估旁白（panel-lists.test.mjs 會對照）
  console.log(`本機語音裝好了（${s.dir}），花了 ${Math.round((Date.now() - started) / 1000)} 秒。`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
