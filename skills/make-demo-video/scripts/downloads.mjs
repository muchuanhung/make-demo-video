// 第一次用時才下載的東西（本機語音、逐字時間）共用的部分：照 sha256 驗證、寫到 .part 驗過才改名、用 npm 裝執行環境。
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** 內容跟 item.sha256 不一樣就丟錯（不存檔）。 */
export function verify(buf, item) {
  if (sha256(buf) !== item.sha256) throw new Error(`${item.name} 的內容跟預期的不一樣（sha256 不符），沒有存檔；可能下載到一半或來源被改過。`);
  return buf;
}

/** 下載 item（{ name, url, size, sha256 }）並驗證。 */
export async function download(fetch, item, log) {
  log(`下載 ${item.name}（${Math.round(item.size / 1e6) || "<1"} MB）`);
  const res = await fetch(item.url);
  if (!res.ok) throw new Error(`下載 ${item.name} 失敗：HTTP ${res.status}（${item.url}）`);
  return verify(Buffer.from(await res.arrayBuffer()), item);
}

/** 先寫到 .part 再改名：寫到一半中斷時不會被當成已經有了。 */
export async function save(target, buf) {
  await writeFile(target + ".part", buf);
  await rename(target + ".part", target);
}

export const runtimeDir = (dir) => path.join(dir, "runtime");
// npm 裝完才寫這個檔，內容是裝的版本：裝到一半被中斷（Ctrl-C）時不會被當成裝好了，升版後也會重裝
const INSTALLED = ".installed";
const tag = (runtime) => `${runtime.name}@${runtime.version}`;
/** 某個版本有沒有裝好（照 .installed 寫的版本比）。 */
export function runtimeInstalled(dir, runtime) {
  const file = path.join(runtimeDir(dir), INSTALLED);
  return existsSync(file) && readFileSync(file, "utf8").trim() === tag(runtime);
}

/** 用 npm 把 runtime（{ name, version, downloadMb }）裝到 dir/runtime；裝過就跳過。 */
export async function installRuntime(dir, runtime, npm, log) {
  if (runtimeInstalled(dir, runtime)) return;
  log(`安裝 ${runtime.name} ${runtime.version}（下載約 ${runtime.downloadMb} MB）`);
  const rt = runtimeDir(dir);
  await mkdir(rt, { recursive: true });
  await writeFile(path.join(rt, "package.json"), JSON.stringify({ private: true }) + "\n");
  try {
    await npm(["install", "--no-audit", "--no-fund", "--omit=dev", "--ignore-scripts", tag(runtime)], rt);
    await writeFile(path.join(rt, INSTALLED), tag(runtime) + "\n");
  } catch (err) {
    await rm(path.join(rt, "node_modules"), { recursive: true, force: true });
    throw new Error(`安裝 ${runtime.name} 失敗：${err.message}`);
  }
}

/** 跑一個指令、輸出直接印出來；結束碼不是 0 就丟錯。shell 只給 npm 用：經過 shell 時參數不加引號，路徑有空白會被切開。 */
export const run = (cmd, args, cwd, { shell = false } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: "inherit", shell });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} 結束碼 ${code}`))));
  });

const WIN = process.platform === "win32";
// Windows 的 npm 是 .cmd，不經過 shell 跑不起來；參數裡沒有路徑（資料夾走 cwd），不怕空白
export const npm = (args, cwd) => run(WIN ? "npm.cmd" : "npm", args, cwd, { shell: WIN });
