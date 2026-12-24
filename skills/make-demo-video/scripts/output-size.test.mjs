// 1080p 輸出的整條流程（真的開瀏覽器、跑 ffmpeg）：render.mjs、signature.mjs render 照 --size／分鏡表出片，capture.mjs --scale 截 2 倍
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ffmpegPath from "ffmpeg-static";
import { PNG } from "pngjs";
import { launchBrowser } from "./lib.mjs";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));

let browserOk = false;
try {
  await (await launchBrowser()).close();
  browserOk = true;
} catch {
  // 沒有瀏覽器的機器跳過
}
const opts = { skip: !browserOk && "找不到瀏覽器", timeout: 120000 };

/** 影片的寬高（ffmpeg -i 的 stderr 讀 Video 那一行）。 */
async function videoSize(file) {
  const err = await run(ffmpegPath, ["-i", file]).then(() => "", (e) => e.stderr);
  const m = err.match(/Video: .*?, (\d{3,4})x(\d{3,4})/);
  return m && `${m[1]}x${m[2]}`;
}

test("render.mjs：預設 720p；分鏡表寫 size 1080 出 1920×1080；--size 720 蓋過分鏡表；資料夾名稱有空白、中文、# 也能算", opts, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv 尺寸 #1 50%-"));
  try {
    const board = path.join(dir, "storyboard.json");
    const scenes = [{ kind: "title", seconds: 0.6, heading: "1080p" }];
    const render = (name, extra = []) =>
      run("node", [path.join(here, "render.mjs"), "--storyboard", board, "--style", "studio", "--out", dir, "--name", name, "--fps", "5", "--pages", "1", "--no-gif", "--no-open", ...extra]);
    await writeFile(board, JSON.stringify({ scenes }));
    await render("a");
    assert.equal(await videoSize(path.join(dir, "a.mp4")), "1280x720");
    await writeFile(board, JSON.stringify({ size: 1080, scenes }));
    const { stdout } = await render("b");
    assert.match(stdout, /1920×1080/);
    assert.equal(await videoSize(path.join(dir, "b.mp4")), "1920x1080");
    assert.match(await readFile(path.join(dir, "b.html"), "utf8"), /1920×1080/, "結果頁顯示輸出的像素尺寸");
    await render("c", ["--size", "720"]);
    assert.equal(await videoSize(path.join(dir, "c.mp4")), "1280x720");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("signature.mjs render --size 1080：讀完 SIGNATURE 用 1.5 倍重開分頁，直式出 1080×1920；寬高不是三種之一時擋下", opts, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-size-sig-"));
  try {
    const reel = (w, h) => `<!doctype html><html><body style="margin:0;background:#123"><div id="stage" style="width:${w}px;height:${h}px"></div>
<script>window.SIGNATURE = { concept: "測試", width: ${w}, height: ${h}, duration: 0.2, beat: 0.1, lines: [] };
window.seek = () => {}; window.ready = true;</script></body></html>`;
    const html = path.join(dir, "reel.html");
    await writeFile(html, reel(720, 1280));
    await run("node", [path.join(here, "signature.mjs"), "render", html, "--fps", "10", "--motion-blur", "1", "--pages", "2", "--no-gif", "--no-open", "--size", "1080"]);
    assert.equal(await videoSize(path.join(dir, "demo.mp4")), "1080x1920");
    await writeFile(html, reel(1280, 718));
    const err = await run("node", [path.join(here, "signature.mjs"), "render", html, "--no-gif", "--no-open", "--size", "1080"]).then(() => null, (e) => e);
    assert.equal(err?.code, 1);
    assert.match(err.stderr, /SIGNATURE 的寬高要是 1280×720、720×1280、1080×1080 其中一種，現在是 1280×718/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("capture.mjs --scale 2：截圖是 2 倍像素，錨點檔一樣是 CSS 像素、scale 2；--scale 4 擋下", opts, async () => {
  const page = `<!doctype html><meta charset="utf-8"><body style="margin:0"><h1>標題</h1><div style="height:1600px"></div></body>`;
  const server = createServer((req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-size-capture-"));
  const capture = path.join(here, "capture.mjs");
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    await run("node", [capture, url, "--out", dir, "--full", "--shots", "1", "--scale", "2", "--name", "s"]);
    const data = JSON.parse(await readFile(path.join(dir, "s-full.json"), "utf8"));
    assert.equal(data.width, 1280);
    assert.equal(data.scale, 2);
    const full = PNG.sync.read(await readFile(path.join(dir, "s-full.png")));
    assert.equal(full.width, 2560);
    assert.equal(full.height, data.height * 2);
    assert.equal(PNG.sync.read(await readFile(path.join(dir, "s-1.png"))).width, 2560);
    const err = await run("node", [capture, url, "--out", dir, "--scale", "4"]).then(() => null, (e) => e);
    assert.equal(err?.code, 2);
    assert.match(err.stderr, /--scale 只能是 1、2、3/);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
