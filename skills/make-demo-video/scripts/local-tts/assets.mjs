// 本機語音要下載的東西：ONNX 執行環境（onnxruntime-node）、PrimeTTS 與 g2pW 模型、字表。
// 都放在快取資料夾（預設 ~/.cache/make-demo-video/local-tts，可用 MDV_LOCAL_TTS_DIR 改），第一次用時問過使用者才下載。
// 每個檔案照 sha256 驗證，下載到 .part 驗過才改名，中斷了重跑只補缺的。
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { download, installRuntime, runtimeInstalled, save, verify } from "../downloads.mjs";

export { runtimeDir } from "../downloads.mjs";

// downloadMb 是 npm 下載的壓縮檔，diskMb 是裝好後的大小（裡面三個平台的執行檔各一份）
export const RUNTIME = { name: "onnxruntime-node", version: "1.31.1", downloadMb: 115, diskMb: 296 };

// PrimeTTS（Apache-2.0）釘在 7c47a46 這個版本
const PRIMETTS = "https://huggingface.co/Luigi/PrimeTTS/resolve/7c47a46121d7006b2fc3cf7c49349fe5a86a9c5d";
// 字表與 g2p_en 權重整理成一包放在 Hugging Face（來源與授權見 THIRD_PARTY_NOTICES），釘在 3e86597 這個版本；開發時可以用 MDV_LOCAL_TTS_DATA 指到本機資料夾
export const DATA_URL = "https://huggingface.co/datasets/muchuanhung/make-demo-video-local-tts/resolve/3e86597b67faf1c590b9d4e1aea433690ed31f27";

export const FILES = [
  { name: "primetts_v2_xinran.onnx", from: `${PRIMETTS}/v2_mbistft_16k/primetts_v2_xinran.onnx`, size: 110422467, sha256: "1c679ef219ac0fd675c24eab8175f48b7fcd43cfe55e9cb88f7ff8fb3eaf1579" },
  { name: "g2pw_int8.onnx", from: `${PRIMETTS}/g2pw_int8/g2pw_int8.onnx`, size: 159708997, sha256: "17336326863533531945c17b6085806b74cf7b9f302b896613e99cbe89266d9b" },
  ...[
    ["vocab.txt", 109540, "45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c"],
    ["POLYPHONIC_CHARS.txt", 102449, "b63cd02d842dbaea32ca55b3fbbdef986a617854967cc2fb9ec1f2126715b747"],
    ["MONOPHONIC_CHARS.txt", 120779, "e46c9190330e95757573159eef921a577849426728e72c0e6a427f9e4c00b31e"],
    ["char_bopomofo_dict.json", 1851164, "fbde8d392453612c814bb6728c6d5f52a1f9d38135a602ef98f821fa22d7f005"],
    ["cmudict-first.txt", 3254213, "d38e0c7feefd022e4dcc6fdf13ff193d760aec93f4a6af2b899f21cc009b336c"],
    ["homographs.json", 21012, "48b8140a9aeb3361561cd3354cc006397cfed8fd23afec4e330e2225753e84f5"],
    ["g2p-en.bin", 3339560, "028acca3290525a217256384254024cfb7e89942c545716a2e5d23e235bd6064"],
    ["g2p-en.json", 586, "cf832351881edd64537fb31bb4d828235bc2d2ec545621f8b4671b9c12daa854"],
  ].map(([name, size, sha256]) => ({ name, data: true, size, sha256 })),
];

export const localTtsDir = (env = process.env) => env.MDV_LOCAL_TTS_DIR || path.join(os.homedir(), ".cache", "make-demo-video", "local-tts");

/** 還缺哪些東西；mb 是還要下載多少，diskMb 是這些裝好後佔多少空間。 */
export function localTtsStatus(env = process.env) {
  const dir = localTtsDir(env);
  const files = FILES.filter((f) => !existsSync(path.join(dir, f.name)));
  const runtime = !runtimeInstalled(dir, RUNTIME);
  const fileMb = files.reduce((n, f) => n + f.size, 0) / 1e6;
  return {
    dir,
    ready: !files.length && !runtime,
    missing: [...(runtime ? [RUNTIME.name] : []), ...files.map((f) => f.name)],
    mb: Math.round(fileMb + (runtime ? RUNTIME.downloadMb : 0)),
    diskMb: Math.round(fileMb + (runtime ? RUNTIME.diskMb : 0)),
  };
}

/** 本機語音的狀態說明：narrate.mjs 挑不到聲音時、local-tts.mjs 不加參數時都印這段。 */
export function installHint(s) {
  if (s.ready) return `本機語音已經裝好（${s.dir}）。`;
  return [
    `本機語音還沒裝：第一次要下載約 ${s.mb} MB（PrimeTTS 與 g2pW 模型、字表、onnxruntime-node），裝好後佔約 ${s.diskMb} MB，放在 ${s.dir}。`,
    "問過使用者後跑 node scripts/local-tts.mjs --install；不想下載的話，設定 GEMINI_API_KEY 改用 Gemini（到 Google AI Studio 申請）。",
  ].join("\n");
}

/**
 * 下載缺的檔案並驗證，再用 npm 裝 onnxruntime-node。
 * fetch、npm 可以換成假的（測試用）；npm(args, cwd) 回傳 Promise。
 */
export async function installLocalTts({ env = process.env, fetch = globalThis.fetch, npm, readLocal, log = () => {} } = {}) {
  const dir = localTtsDir(env);
  await mkdir(dir, { recursive: true });
  for (const f of FILES) {
    const target = path.join(dir, f.name);
    if (existsSync(target)) continue;
    const buf =
      f.data && env.MDV_LOCAL_TTS_DATA
        ? verify(await readLocal(path.join(env.MDV_LOCAL_TTS_DATA, f.name)), f)
        : await download(fetch, { ...f, url: f.data ? `${DATA_URL}/${f.name}` : f.from }, log);
    await save(target, buf);
  }
  await installRuntime(dir, RUNTIME, npm, log);
  return localTtsStatus(env);
}
