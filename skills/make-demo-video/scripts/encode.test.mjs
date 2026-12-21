import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeArgs, gifArgs, gifColors } from "./encode.mjs";

const after = (args, flag) => args[args.indexOf(flag) + 1];

test("encodeArgs：要 GIF 時收 PNG，同一個 ffmpeg 另外輸出縮好尺寸、張數的無損中間檔（ffv1），不從 MP4 轉", () => {
  const args = encodeArgs({ fps: 30, sub: 1, format: "png", mp4: "demo.mp4", mp4Args: ["-c:v", "libx264"], gif: { source: "g.mkv", width: 640, fps: 12 } });
  assert.equal(after(args, "-i"), "-");
  assert.equal(args[args.indexOf("-i") - 1], "png");
  assert.match(after(args, "-filter_complex"), /split=2\[v\]\[g0\];\[g0\]fps=12,scale=640:-1:flags=lanczos\[g\]/);
  // MP4 在前、中間檔在後，各自 map 自己的那一路
  assert.deepEqual(args.slice(args.indexOf("[g]") - 1), ["-map", "[g]", "-c:v", "ffv1", "g.mkv"]);
  assert.ok(args.indexOf("demo.mp4") < args.indexOf("g.mkv"));
});

test("encodeArgs：只出 MP4 時收 JPEG（截得快），沒有 split 也沒有中間檔", () => {
  const args = encodeArgs({ fps: 30, sub: 1, format: "jpeg", mp4: "demo.mp4", mp4Args: [] });
  assert.equal(args[args.indexOf("-i") - 1], "mjpeg");
  assert.doesNotMatch(after(args, "-filter_complex"), /split/);
  assert.ok(!args.includes("ffv1"));
  assert.equal(args.at(-1), "demo.mp4");
});

test("encodeArgs：動態模糊先平均子格再分成 MP4 和 GIF 兩路；旁白只進 MP4", () => {
  const args = encodeArgs({ fps: 30, sub: 6, format: "png", mp4: "demo.mp4", mp4Args: ["-c:a", "aac"], audio: "n.wav", gif: { source: "g.mkv", width: 360, fps: 12 } });
  assert.equal(after(args, "-framerate"), "180");
  assert.match(after(args, "-filter_complex"), /^\[0:v\]tmix=frames=6,select='eq\(mod\(n\\,6\)\\,5\)',setpts=N\/\(30\*TB\),split=2/);
  assert.deepEqual(args.slice(args.indexOf("-map"), args.indexOf("-map") + 4), ["-map", "[v]", "-map", "1:a"]);
  assert.equal(args.filter((a) => a === "1:a").length, 1);
});

test("encodeArgs：MP4 一律標成 BT.601（bt470bg）、有限範圍：PNG 輸入沒有色彩標記，不標的話播放器可能當成 BT.709 解碼，顏色會偏", () => {
  for (const format of ["png", "jpeg"]) {
    const args = encodeArgs({ fps: 30, sub: 1, format, mp4: "demo.mp4", mp4Args: [] });
    assert.deepEqual(args.slice(args.indexOf("-colorspace"), args.indexOf("-colorspace") + 4), ["-colorspace", "bt470bg", "-color_range", "tv"]);
    assert.ok(args.indexOf("-colorspace") < args.indexOf("demo.mp4"));
  }
});

test("gifArgs：最細的網點（色塊和字不受影響、漸層不出現色階），預設 128 色，可以改", () => {
  const vf = (args) => after(args, "-vf");
  assert.match(vf(gifArgs("g.mkv", "demo.gif")), /palettegen=max_colors=128:stats_mode=diff.*paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle/);
  assert.match(vf(gifArgs("g.mkv", "demo.gif", { colors: 64 })), /max_colors=64/);
  assert.deepEqual(gifArgs("g.mkv", "demo.gif").slice(-1), ["demo.gif"]);
});

test("gifColors：沒寫是 128；要是 4–256 的整數", () => {
  assert.equal(gifColors(undefined), 128);
  assert.equal(gifColors("64"), 64);
  for (const bad of ["", "3", "257", "1.5", "多"]) assert.throws(() => gifColors(bad), /--gif-colors 要是 4–256 的整數/);
});

test("GIF 中間檔放在自己開的私人資料夾，刪除時連資料夾一起刪", async () => {
  const { gifSourcePath, removeGifSource } = await import("./encode.mjs");
  const { stat } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const path = await import("node:path");
  const a = await gifSourcePath();
  const b = await gifSourcePath();
  assert.notEqual(path.dirname(a), path.dirname(b));
  if (process.platform !== "win32") assert.equal((await stat(path.dirname(a))).mode & 0o777, 0o700);
  await removeGifSource(a);
  await removeGifSource(b);
  assert.equal(existsSync(path.dirname(a)), false);
});
