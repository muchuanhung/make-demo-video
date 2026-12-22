// Renders demo.mp4 and demo.gif from player.html. Run: npm install && npm run render
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import ffmpeg from "ffmpeg-static";
import { chromium } from "playwright-core";

const FPS = 30;
const GIF = { fps: 12, landscapeWidth: 640, portraitWidth: 360, colors: 128 };
const PAGES = 4; // browser tabs taking screenshots at the same time

// Rendered under another name first, so a failed run never replaces a good video.
const OUTPUTS = [["demo.tmp.mp4", "demo.mp4"], ["demo.tmp.gif", "demo.gif"]];

const here = (file) => fileURLToPath(new URL(file, import.meta.url));

async function launch() {
  for (const options of [{ channel: "chrome" }, { channel: "msedge" }, {}]) {
    try {
      return await chromium.launch(options);
    } catch {
      // try the next browser
    }
  }
  throw new Error("No browser found. Install Google Chrome, or run: npx playwright-core install chromium");
}

async function openPlayer(browser, options) {
  const page = await browser.newPage(options);
  page.on("pageerror", (err) => console.error(`player.html: ${err.message}`));
  await page.goto(new URL("player.html", import.meta.url).href);
  if (!(await page.evaluate(() => window.__DATA__ && window.ready?.then(() => true)))) throw new Error("player.html did not start. Check data.js for a syntax error.");
  return page;
}

if (!ffmpeg) throw new Error("ffmpeg-static has no ffmpeg for this platform.");
// npm can be set to skip install scripts, which is where ffmpeg-static downloads its binary.
if (!existsSync(ffmpeg)) throw new Error("ffmpeg was not downloaded. Run: node node_modules/ffmpeg-static/install.js");

const browser = await launch();
try {
  const first = await openPlayer(browser);
  const { width, height, size, starts, total, missing } = await first.evaluate(() => ({
    width: window.__DATA__.width,
    height: window.__DATA__.height,
    size: window.__DATA__.size ?? 720,
    starts: window.timeline.map((s) => s.start),
    total: window.duration,
    missing: [...document.images].filter((img) => !img.naturalWidth).map((img) => img.getAttribute("src")),
  }));
  if (missing.length) throw new Error(`Images not found: ${missing.join(", ")}`);
  await first.close();

  const options = { viewport: { width, height }, deviceScaleFactor: Math.max(1, size / Math.min(width, height)) };
  const pages = await Promise.all(Array.from({ length: PAGES }, () => openPlayer(browser, options)));
  const gifWidth = height > width ? GIF.portraitWidth : GIF.landscapeWidth;
  const encoder = spawn(ffmpeg, [
    "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
    "-filter_complex", `[0:v]split=2[v][g];[g]fps=${GIF.fps},scale=${gifWidth}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${GIF.colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle[gif]`,
    "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-colorspace", "bt470bg", "-color_range", "tv", "-movflags", "+faststart", here(OUTPUTS[0][0]),
    "-map", "[gif]", here(OUTPUTS[1][0]),
  ], { stdio: ["pipe", "inherit", "inherit"] });
  const closed = once(encoder, "close");
  encoder.stdin.on("error", () => {}); // ffmpeg stopped early: its exit code is checked below

  // Never seek a hair before a cut, or its first frame would still show the previous scene.
  const timeOf = (frame) => Math.max(starts.findLast((s) => s <= frame / FPS + 1e-6) ?? 0, frame / FPS);
  const frames = Math.round(total * FPS);
  for (let i = 0; i < frames && encoder.exitCode === null; i += PAGES) {
    const shots = await Promise.all(pages.slice(0, frames - i).map(async (page, k) => {
      await page.evaluate((t) => window.seek(t), timeOf(i + k));
      return page.screenshot();
    }));
    for (const shot of shots) if (!encoder.stdin.write(shot)) await Promise.race([once(encoder.stdin, "drain").catch(() => closed), closed]);
    if (process.stdout.isTTY) process.stdout.write(`\rRendering ${Math.round((i / frames) * 100)}%`);
  }
  encoder.stdin.end();
  const [code, signal] = await closed;
  if (code !== 0) throw new Error(`ffmpeg failed (${signal ?? `exit code ${code}`})`);
  for (const [from, to] of OUTPUTS) await rename(here(from), here(to));
  console.log(`${process.stdout.isTTY ? "\r" : ""}Done: demo.mp4, demo.gif (${total} s)`);
} finally {
  await browser.close();
  for (const [file] of OUTPUTS) await rm(here(file), { force: true });
}
