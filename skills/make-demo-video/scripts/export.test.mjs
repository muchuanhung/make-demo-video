// 匯出資料夾（#67）：對方的 repo 裡沒有 make-demo-video，資料夾自己要能重出一樣的影片。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import vm from "node:vm";
import ffmpegPath from "ffmpeg-static";
import { PNG } from "pngjs";
import { BOARD_FIELDS, STYLE_FIELDS, UNUSED, imageNames, mapImages, readableJson, slim } from "./export.mjs";
import { gifArgs } from "./encode.mjs";
import { launchBrowser, playerQr } from "./lib.mjs";

let browserOk = false;
try {
  await (await launchBrowser()).close();
  browserOk = true;
} catch {
  // 沒有瀏覽器的機器跳過
}
const run = promisify(execFile);
const here = (f) => fileURLToPath(new URL(f, import.meta.url));

const picture = (shade) => {
  const png = new PNG({ width: 640, height: 400 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([shade, (i >> 6) % 256, 200, 255], i);
  return PNG.sync.write(png);
};
/** 分鏡表在 work/，兩張同名截圖放在不同資料夾；0.6＋1.1 秒在電腦裡比 1.7 大一點點，換幕那一格才驗得到。 */
async function withWork(fn, scenes) {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-export-"));
  try {
    for (const d of ["work", "shots/a", "shots/b"]) await mkdir(path.join(dir, d), { recursive: true });
    for (const [d, shade] of [["a", 40], ["b", 220]]) {
      await writeFile(path.join(dir, `shots/${d}/home.png`), picture(shade));
      await writeFile(path.join(dir, `shots/${d}/home.json`), JSON.stringify({ url: "http://localhost:8765/?token=abc123", width: 640, height: 400, anchors: [{ text: "執行查詢", y: 0.5, box: [300, 200, 80, 20] }] }));
    }
    await writeFile(path.join(dir, "work/storyboard.json"), JSON.stringify({ title: "測試", size: 1080, scenes: scenes ?? [
      { kind: "title", seconds: 0.6, heading: "開場</script>", tone: "accent" },
      { kind: "page", seconds: 1.1, image: "../shots/a/home.png", camera: [{ at: 0.1, dur: 0.3, to: "執行查詢", zoom: 2 }] },
      { kind: "page", seconds: 0.7, image: "../shots/b/home.png", start: { x: 0.5, y: 0, zoom: 1 }, caption: "結果" },
    ] }));
    const out = path.join(dir, "demo");
    const args = ["--storyboard", path.join(dir, "work/storyboard.json"), "--style", "studio"];
    return await fn({ dir, out, args, exportTo: (to = out) => run("node", [here("export.mjs"), ...args, "--to", to]) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const readData = async (out) => {
  const context = { window: {} };
  vm.runInNewContext(await readFile(path.join(out, "data.js"), "utf8"), context);
  return JSON.parse(JSON.stringify(context.window.__DATA__));
};

test("截圖改成 images/ 底下的路徑，同名的加編號；只動 image、after 欄位", () => {
  const { names, swap } = imageNames();
  const out = mapImages([{ image: "a/x.png", heading: "a/x.png" }, { presses: [{ after: "b/X.jpg" }] }, { image: "a/x.png" }], swap);
  assert.deepEqual(out, [{ image: "images/x.png", heading: "a/x.png" }, { presses: [{ after: "images/X-2.jpg" }] }, { image: "images/x.png" }]);
  assert.equal(names.size, 2);
  assert.deepEqual(["c/step#1.png", "c/100%?.png"].map(swap), ["images/step-1.png", "images/100--.png"], "網址裡有特殊意思的字換掉");
});

test("數字只留畫面用的那一份：會跳動的留 count，飛過來的留 value", () => {
  const count = { from: 0, to: 50, suffix: "+" };
  assert.deepEqual(slim({ kind: "stat", value: "50+", count }), { kind: "stat", count });
  assert.deepEqual(slim({ kind: "stat", value: "50+", count, handoff: {} }), { kind: "stat", value: "50+", handoff: {} });
});

test("QR code：有片尾會顯示時才產生", async () => {
  const qr = (...scenes) => playerQr({ url: "https://example.com", scenes });
  assert.match((await qr({ kind: "outro" })).qrSvg, /<svg/);
  assert.deepEqual(await qr({ kind: "outro", qr: false }), {});
  assert.deepEqual(await qr({ kind: "title" }), {});
  assert.deepEqual(await playerQr({ scenes: [{ kind: "outro" }] }), {});
});

test("data.js 好讀：換行縮排、關鍵格一行一格，內容不變", () => {
  const data = { title: "a", gone: undefined, empty: [], scenes: [{ heading: "一", cam: [{ t: 0, x: 0.5, y: 0.45, z: 1 }, { t: 0.73, x: 0.5, y: 0.45, z: 1, ease: "drift" }, { t: 1, x: 0.1, y: 0.2, z: 2 }] }] };
  const text = readableJson(data);
  assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(data)));
  assert.match(text, /\n {8}\{"t":0,"x":0\.5,"y":0\.45,"z":1\},\n/);
});

test("留下與拿掉的欄位跟 player.js 對得上：讀得到的都有留，拿掉的它不讀", async () => {
  const player = await readFile(here("../player/player.js"), "utf8");
  const reads = (name) => new Set([...player.matchAll(new RegExp(`(?<![\\w.])${name}\\.([a-zA-Z]+)`, "g"))].map((m) => m[1]));
  const extra = (name, kept) => [...reads(name)].filter((k) => !kept.includes(k));
  assert.deepEqual(extra("D", [...BOARD_FIELDS, "scenes", "style", "qrSvg", "images"]), []);
  assert.deepEqual(extra("S", STYLE_FIELDS), []);
  const scene = reads("scene");
  assert.deepEqual(UNUSED.all.filter((k) => scene.has(k)), []);
  assert.deepEqual(UNUSED.page.filter((k) => scene.has(k)), ["clicks"], "clicks 只有瀏覽器幕（browser）會讀，page 幕讀的是 clickAt");
});

test("匯出的算圖腳本跟 render.mjs、encode.mjs 用同一組參數", async () => {
  // 逐格比對抓不到畫質、顏色數這種小差異，所以直接比參數
  const [ours, theirs] = await Promise.all(["render.mjs", "../export/render.mjs"].map((f) => readFile(here(f), "utf8")));
  const pick = (text, re) => {
    const m = text.match(re);
    assert.ok(m, `找不到 ${re}`);
    return m.slice(1);
  };
  const mp4 = /("-c:v", "libx264".*?"-crf", "\d+")/;
  assert.deepEqual(pick(theirs, mp4), pick(ours, mp4));
  assert.deepEqual(pick(theirs, /FPS = (\d+)/), pick(ours, /args\.fps \|\| (\d+)/));
  assert.deepEqual(pick(theirs, /fps: (\d+), landscapeWidth/), pick(ours, /args\["gif-fps"\] \|\| (\d+)/));
  assert.deepEqual(pick(theirs, /landscapeWidth: (\d+), portraitWidth: (\d+)/), pick(ours, /portrait \? (\d+) : (\d+)\)/).reverse());
  const [colors] = pick(theirs, /colors: (\d+)/);
  const palette = gifArgs("in", "out").find((a) => a.includes("palettegen")).replace("split[a][b];", "");
  assert.ok(theirs.replace("${GIF.colors}", colors).includes(palette), palette);
});

test("匯出的資料夾：檔案齊全、不帶本機路徑，分鏡表拿回來還能檢查；已經有檔案的資料夾不覆蓋", () => withWork(async ({ dir, out, args, exportTo }) => {
  await exportTo();
  assert.deepEqual((await readdir(out)).sort(), [".gitignore", "LICENSE", "README.md", "data.js", "images", "package.json", "player.html", "render.mjs", "storyboard.json", "style.json"]);
  assert.deepEqual((await readdir(path.join(out, "images"))).sort(), ["home-2.json", "home-2.png", "home.json", "home.png"]);
  for (const f of (await readdir(out, { recursive: true })).filter((f) => /\.(js|mjs|json|html|md)$/.test(f))) {
    const text = await readFile(path.join(out, f), "utf8");
    assert.ok(!text.includes(dir) && !text.includes("../shots") && !/localhost|token/.test(text), `${f} 不帶本機路徑與截圖時的網址`);
  }
  const data = await readData(out);
  assert.deepEqual(data.scenes.map((s) => s.image), [undefined, "images/home.png", "images/home-2.png"]);
  assert.ok(data.scenes[1].cam.length > 2 && !("camera" in data.scenes[1]), "留算好的運鏡，拿掉改了沒作用的");
  assert.equal(data.scenes[0].heading, "開場</script>");
  const { dependencies } = JSON.parse(await readFile(path.join(out, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(dependencies), ["ffmpeg-static", "playwright-core"]);
  assert.ok(Object.values(dependencies).every(Boolean));
  await run("node", [here("check.mjs"), "--storyboard", path.join(out, "storyboard.json")]);
  await writeFile(path.join(out, "data.js"), "改過了");
  await assert.rejects(exportTo(), /不覆蓋/);
  assert.equal(await readFile(path.join(out, "data.js"), "utf8"), "改過了");
  await assert.rejects(run("node", [here("export.mjs"), ...args]), /用法/);
}));

test("口述簡報還不能匯出，說明原因、不留下半個資料夾", () => withWork(async ({ out, exportTo }) => {
  await assert.rejects(exportTo(), /口述簡報/);
  assert.ok(!existsSync(out));
}, [{ shot: "slide-title", heading: "週報", narration: "這週做了三件事" }]));

test("用不到的截圖不帶出去，寫錯路徑也不會留下半個資料夾", () => withWork(async ({ out, exportTo }) => {
  await exportTo();
  assert.deepEqual(await readdir(path.join(out, "images")), []);
  assert.doesNotMatch(await readFile(path.join(out, "storyboard.json"), "utf8"), /home|gone/);
}, [{ kind: "title", seconds: 1, heading: "一", image: "../shots/a/home.png" }, { kind: "title", seconds: 1, heading: "二", image: "gone.png" }]));

/** 匯出一支直式的短片，node_modules 裡的 ffmpeg-static 是連結，可以換成別的。 */
async function portrait({ dir, out, exportTo }) {
  await writeFile(path.join(dir, "work/storyboard.json"), JSON.stringify({ title: "直式", aspect: "9:16", scenes: [{ kind: "title", seconds: 0.5, heading: "開場" }] }));
  await exportTo();
  const modules = path.join(out, "node_modules");
  await mkdir(modules);
  for (const name of ["playwright-core", "ffmpeg-static"]) await symlink(here(`../node_modules/${name}`), path.join(modules, name));
  return { modules, render: () => run("node", ["render.mjs"], { cwd: out }) };
}

test("直式的 GIF 寬 360、MP4 標 BT.601", { skip: !browserOk && "找不到瀏覽器", timeout: 60000 }, () => withWork(async (work) => {
  await (await portrait(work)).render();
  const info = async (name) => (await run(ffmpegPath, ["-hide_banner", "-i", path.join(work.out, name)]).catch((err) => err)).stderr;
  assert.match(await info("demo.gif"), /360x640/);
  assert.match(await info("demo.mp4"), /yuv420p\(tv, bt470bg/);
}));

test("ffmpeg 寫了一半就失敗時報錯，原本的影片還在", { skip: process.platform === "win32" ? "假的 ffmpeg 是 shell 腳本，Windows 跑不了" : !browserOk && "找不到瀏覽器", timeout: 60000 }, () => withWork(async (work) => {
  const { dir, out } = work, { modules, render } = await portrait(work);
  await writeFile(path.join(out, "demo.gif"), "原本的影片");
  const broken = path.join(dir, "ffmpeg"), fake = path.join(modules, "ffmpeg-static");
  await rm(fake);
  await mkdir(fake);
  await writeFile(path.join(fake, "index.js"), `module.exports = ${JSON.stringify(broken)};`);
  await writeFile(broken, '#!/bin/sh\nfor last; do :; done\necho broken > "$last"\nexec 0<&-\nsleep 1\nexit 3\n', { mode: 0o755 });
  await assert.rejects(render(), /ffmpeg failed \(exit code 3\)/);
  assert.equal(await readFile(path.join(out, "demo.gif"), "utf8"), "原本的影片");
  assert.deepEqual((await readdir(out)).filter((f) => f.includes("tmp")), []);
}));

test("在匯出的資料夾重出：每一格跟原本算的一樣；改字會變、少了截圖會說是哪張", { skip: !browserOk && "找不到瀏覽器", timeout: 90000 }, () => withWork(async ({ dir, out, args, exportTo }) => {
  await exportTo();
  await symlink(here("../node_modules"), path.join(out, "node_modules"));
  const render = () => run("node", ["render.mjs"], { cwd: out });
  await Promise.all([render(), run("node", [here("render.mjs"), ...args, "--out", path.join(dir, "work"), "--pages", "4", "--no-open"])]);
  const worst = async (name) => {
    await run(ffmpegPath, ["-v", "error", "-i", path.join(dir, "work", name), "-i", path.join(out, name), "-lavfi", "psnr=stats_file=psnr.txt", "-f", "null", "-"], { cwd: dir });
    const rows = (await readFile(path.join(dir, "psnr.txt"), "utf8")).trim().split("\n").map((l) => l.match(/psnr_avg:(\S+)/)[1]);
    return { frames: rows.length, min: Math.min(...rows.map((v) => (v === "inf" ? 99 : Number(v)))) };
  };
  // 換幕差一格、順序錯時會掉到 12 以下；同一格重畫可能差幾個 1/255（CI 上最低量到 39），所以不要求完全相同
  const mp4 = await worst("demo.mp4"), gif = await worst("demo.gif");
  assert.equal(mp4.frames, 72);
  assert.ok(mp4.min > 30 && gif.min > 30, `最差的一格：mp4 ${mp4.min}、gif ${gif.min}`);

  const file = path.join(out, "data.js"), text = await readFile(file, "utf8");
  await writeFile(file, text.replace("開場</script>", "改過的標題"));
  await render();
  assert.ok((await worst("demo.mp4")).min < 30, "改了 data.js 的字，影片跟著變");
  await rm(path.join(out, "images/home-2.png"));
  await assert.rejects(render(), /Images not found: images\/home-2\.png/);
  await writeFile(file, "window.__DATA__ = {");
  await assert.rejects(render(), /Check data\.js/);
}));
