// 逐字時間要下載的東西：語音轉文字模型（SenseVoice int8）、簡繁字表（OpenCC）、執行環境（sherpa-onnx-node），
// 還有錄音輸入在本機轉文字時切段用的 VAD（Silero）。
// 都放在快取資料夾（預設 ~/.cache/make-demo-video/word-timing，可用 MDV_WORD_TIMING_DIR 改），第一次用時問過使用者才下載。
// 每個檔案照 sha256 驗證，寫到 .part 驗過才改名，中斷了重跑只補缺的。
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { download, installRuntime, runtimeInstalled, save, verify } from "../downloads.mjs";

export { runtimeDir } from "../downloads.mjs";

// npm 只裝這台電腦平台的那一份：downloadMb、diskMb 取各平台最大的（2.0.4 量的：下載 9–12 MB，裝好 25–43 MB）
export const RUNTIME = { name: "sherpa-onnx-node", version: "2.0.4", downloadMb: 12, diskMb: 43 };

/** 模型的名字：存在 words.model，換模型時舊的逐字時間會重做。 */
export const MODEL = "sense-voice-zh-en-ja-ko-yue-int8-2024-07-17";

// SenseVoice（FunASR 模型授權，見 THIRD_PARTY_NOTICES）由 sherpa-onnx 轉成 ONNX，放在 GitHub release；一包裡只取模型與 tokens.txt
export const ARCHIVE = {
  name: `sherpa-onnx-${MODEL}.tar.bz2`,
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-${MODEL}.tar.bz2`,
  size: 163002883,
  sha256: "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e",
  files: [
    { name: "model.int8.onnx", size: 239233841, sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51" },
    { name: "tokens.txt", size: 315894, sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc" },
  ],
};

// OpenCC（Apache-2.0）的簡繁字表，釘在 e527f74 這個版本：SenseVoice 認出來的是簡體字，對齊時照它算跟繁體一樣
export const VARIANTS = {
  name: "STCharacters.txt",
  url: "https://raw.githubusercontent.com/BYVoid/OpenCC/e527f74fb3074be6e3ef7b3ccf79ce0153ccd00d/data/dictionary/STCharacters.txt",
  size: 36026,
  sha256: "a0ca1601c70648cf48b33c3c6210ccbecc5c7eead4b4c3daf76587ba2c03582b",
};

// Silero VAD（MIT）：錄音輸入在本機轉文字時，先照有沒有人在講話切成一段一段（SenseVoice 一次處理約 30 秒內的音檔最準）
export const VAD = {
  name: "silero_vad.onnx",
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
  size: 643854,
  sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
};

export const wordTimingDir = (env = process.env) => env.MDV_WORD_TIMING_DIR || path.join(os.homedir(), ".cache", "make-demo-video", "word-timing");
// 模型解開後才寫這個檔，內容是 MODEL：換模型（檔名一樣）時會重新下載，不會拿舊模型標成新模型的名字
const MODEL_MARK = "model.txt";
const missingModel = (dir) => {
  const mark = path.join(dir, MODEL_MARK);
  return !existsSync(mark) || readFileSync(mark, "utf8").trim() !== MODEL || ARCHIVE.files.some((f) => !existsSync(path.join(dir, f.name)));
};

/**
 * 還缺哪些東西；mb 是還要下載多少，diskMb 是這些裝好後佔多少空間（--install 一律連 VAD 一起裝，所以都算進去）。
 * ready 看逐字時間用得到的；vad 為 true 時（錄音輸入在本機轉文字）也要有 VAD。
 */
export function wordTimingStatus(env = process.env, { vad: needVad = false } = {}) {
  const dir = wordTimingDir(env);
  const model = missingModel(dir);
  const variants = !existsSync(path.join(dir, VARIANTS.name));
  const vad = !existsSync(path.join(dir, VAD.name));
  const runtime = !runtimeInstalled(dir, RUNTIME);
  // 簡繁字表與 VAD 直接存，下載多大就佔多大
  const plain = (variants ? VARIANTS.size : 0) + (vad ? VAD.size : 0);
  const mb = ((model ? ARCHIVE.size : 0) + plain) / 1e6 + (runtime ? RUNTIME.downloadMb : 0);
  const diskMb = ((model ? ARCHIVE.files.reduce((n, f) => n + f.size, 0) : 0) + plain) / 1e6 + (runtime ? RUNTIME.diskMb : 0);
  return {
    dir,
    ready: !model && !variants && !runtime && !(needVad && vad),
    missing: [...(runtime ? [RUNTIME.name] : []), ...(model ? ARCHIVE.files.map((f) => f.name) : []), ...(variants ? [VARIANTS.name] : []), ...(vad ? [VAD.name] : [])],
    mb: Math.round(mb),
    diskMb: Math.round(diskMb),
  };
}

/** 逐字時間的狀態說明：narrate.mjs 合成完、word-timing.mjs 不加參數時印這段。 */
export function installHint(s) {
  if (s.ready) return `逐字時間已經裝好（${s.dir}）。`;
  return [
    `逐字時間還沒裝，字幕與條列的時間照字數估：裝了之後，合成好的旁白會在這台電腦上做一次語音轉文字，照每個字實際念到的時間排（不用錢，聲音不會送出去）。`,
    `第一次要下載約 ${s.mb} MB（SenseVoice 模型、簡繁字表、切段用的 VAD、sherpa-onnx-node），裝好後佔約 ${s.diskMb} MB，放在 ${s.dir}。問過使用者後跑 node scripts/word-timing.mjs --install，再跑一次 narrate.mjs（已經合成的旁白不會重新合成）。`,
  ].join("\n");
}

/**
 * 下載缺的東西並驗證：模型那一包解開只留模型與 tokens.txt，簡繁字表、VAD 直接存，再用 npm 裝 sherpa-onnx-node。
 * fetch、untar、npm 可以換成假的（測試用）；untar(archive, outDir, members)、npm(args, cwd) 回傳 Promise。
 */
export async function installWordTiming({ env = process.env, fetch = globalThis.fetch, untar, npm, log = () => {} } = {}) {
  const dir = wordTimingDir(env);
  await mkdir(dir, { recursive: true });
  if (missingModel(dir)) {
    const archive = path.join(dir, ARCHIVE.name + ".part");
    const tmp = path.join(dir, "unpack.part");
    await writeFile(archive, await download(fetch, ARCHIVE, log));
    try {
      await rm(tmp, { recursive: true, force: true });
      await mkdir(tmp, { recursive: true });
      const folder = ARCHIVE.name.replace(/\.tar\.bz2$/, "");
      await untar(archive, tmp, ARCHIVE.files.map((f) => `${folder}/${f.name}`));
      for (const f of ARCHIVE.files) {
        const from = path.join(tmp, folder, f.name);
        verify(await readFile(from), f);
        await rename(from, path.join(dir, f.name));
      }
      await writeFile(path.join(dir, MODEL_MARK), MODEL + "\n");
    } finally {
      await rm(tmp, { recursive: true, force: true });
      await rm(archive, { force: true });
    }
  }
  for (const item of [VARIANTS, VAD]) {
    const target = path.join(dir, item.name);
    if (!existsSync(target)) await save(target, await download(fetch, item, log));
  }
  await installRuntime(dir, RUNTIME, npm, log);
  return wordTimingStatus(env);
}
