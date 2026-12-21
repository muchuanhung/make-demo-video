// 算圖時交給 ffmpeg 的參數：render.mjs（一般剪法、口述簡報）和 signature.mjs（招牌片）共用。
// GIF 不從 MP4 轉：MP4 是有損壓縮，每格都會多出細微雜訊，GIF「只重畫有變的區塊」就省不了。
// 改成跟 MP4 同一個 ffmpeg、從截圖直接分一路縮成 GIF 的尺寸和張數，無損存成中間檔，再轉 GIF。

import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_COLORS = 128;

/** --gif-colors：沒寫是 128；寫了要是 4–256 的整數（palettegen 的範圍）。 */
export function gifColors(arg) {
  if (arg === undefined) return DEFAULT_COLORS;
  const n = Number(arg);
  if (arg === "" || !Number.isInteger(n) || n < 4 || n > 256) throw new Error(`--gif-colors 要是 4–256 的整數（GIF 用幾種顏色；少一點檔案小，但漸層的網點會變粗），現在是「${arg}」`);
  return n;
}

/** 給命令列用的 gifColors：寫錯時印訊息、以參數錯誤的結束碼 2 結束，在開瀏覽器之前就停。 */
export function gifColorsOrExit(arg) {
  try {
    return gifColors(arg);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}

/**
 * 從 stdin 收截圖、輸出 MP4 的 ffmpeg 參數。
 * 要 GIF 時截圖用 PNG（JPEG 的雜訊一樣會讓 GIF 變大），並同時輸出一份縮好的無損中間檔（ffv1）給 gifArgs；
 * 只出 MP4（--no-gif，例如風格縮圖、reel.mjs 的合輯片段）時照舊用 JPEG。截圖格式由呼叫的人用 frameFormat 決定一次，
 * 同一個值交給這裡和 shootFrames。
 * MP4 一律標成 BT.601（bt470bg）、有限範圍：轉 YUV 時 ffmpeg 預設就用 BT.601；JPEG 輸入會自己帶這個標記，PNG 不會，
 * 不標的話播放器可能當成 BT.709 解碼，顏色會偏。
 * @param {{ fps: number, sub: number, format: "jpeg" | "png", mp4: string, mp4Args: string[], audio?: string | null,
 *   gif?: { source: string, width: number, fps: number } | null }} o
 */
export function encodeArgs({ fps, sub, format, mp4, mp4Args, audio, gif }) {
  // 動態模糊：每 sub 張子格平均成一格（tmix），再只留每組的最後一張
  const blur = sub > 1 ? `tmix=frames=${sub},select='eq(mod(n\\,${sub})\\,${sub - 1})',setpts=N/(${fps}*TB)` : "null";
  const graph = gif
    ? `[0:v]${blur},split=2[v][g0];[g0]fps=${gif.fps},scale=${gif.width}:-1:flags=lanczos[g]`
    : `[0:v]${blur}[v]`;
  return [
    "-y", "-loglevel", "error",
    "-f", "image2pipe", "-framerate", String(fps * sub), "-c:v", format === "png" ? "png" : "mjpeg", "-i", "-",
    ...(audio ? ["-i", audio] : []),
    "-filter_complex", graph,
    "-map", "[v]", ...(audio ? ["-map", "1:a"] : []), "-r", String(fps), "-colorspace", "bt470bg", "-color_range", "tv", ...mp4Args, mp4,
    ...(gif ? ["-map", "[g]", "-c:v", "ffv1", gif.source] : []),
  ];
}

/** 截圖格式：要做 GIF 時用 PNG，只出 MP4 時照舊用 JPEG。 */
export const frameFormat = (wantGif) => (wantGif ? "png" : "jpeg");

/**
 * GIF 中間檔的路徑：放系統暫存資料夾，算到一半被強制結束（SIGKILL）也不會留在使用者的輸出資料夾。
 * 先開一個只有自己能讀寫、名字猜不到的資料夾再放進去：Linux 的 /tmp 是大家共用的，
 * 固定的檔名可能被別人先放一個連結，ffmpeg 加了 -y 會順著連結蓋掉別的檔案。
 */
export const gifSourcePath = async () => path.join(await mkdtemp(path.join(os.tmpdir(), "mdv-gif-")), "gif-source.mkv");

/** 刪掉中間檔和它的資料夾。 */
export const removeGifSource = (file) => rm(path.dirname(file), { recursive: true, force: true });

/**
 * 中間檔 → GIF。網點用最細的 bayer（bayer_scale=5）：調色盤裡本來就有的顏色不加網點，平面介面的色塊和字一樣乾淨，
 * 只有大片漸層會鋪一層很淡的網點，看不到一圈一圈的色階。完全不加網點會小 3–10%，但漸層會出現色階。
 * stats_mode=diff、diff_mode=rectangle：調色盤以會動的部分為主、每格只重畫有變的區塊。
 */
export function gifArgs(source, gif, { colors = DEFAULT_COLORS } = {}) {
  return [
    "-y", "-loglevel", "error", "-i", source,
    "-vf", `split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
    gif,
  ];
}
