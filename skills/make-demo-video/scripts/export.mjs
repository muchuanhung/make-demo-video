#!/usr/bin/env node
// 匯出成可以放進別人 repo 的資料夾（#67）：對方不用裝 make-demo-video，就能改字、換截圖、重出 demo.mp4 與 demo.gif。
// 用法：node export.mjs --storyboard <storyboard.json> --style <id 或風格檔> --to <新資料夾>
// 固定的檔案（render.mjs、README.md、LICENSE）放在 <skill>/export/，原樣複製；data.js、player.html、分鏡表與截圖在這裡產生。
import { existsSync, realpathSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { SKILL_DIR, STYLES_DIR, formatWarnings, loadStoryboard, loadStyle, parseArgs, playerHtml, playerQr } from "./lib.mjs";

const EXPORT_DIR = path.join(SKILL_DIR, "export");
const IMAGE_KEYS = new Set(["image", "after"]);

// data.js 只留播放器會讀的欄位：排運鏡時才用到的（例如 camera）留著，對方改了也沒有作用。export.test.mjs 對照 player.js
export const BOARD_FIELDS = ["title", "url", "width", "height", "portrait", "size", "footer", "badge"];
export const STYLE_FIELDS = ["colors", "fonts", "radius", "shadow", "motion", "decor", "mark", "align", "progress", "caption"];
export const UNUSED = { all: ["id", "row", "shot", "look"], page: ["start", "camera", "clicks", "marks", "presses", "appTo"] };

const only = (obj, fields) => Object.fromEntries(fields.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));
/** 數字只留畫面用的那一份：會跳動的看 count，從上一幕飛過來的（handoff）看 value。 */
export const slim = (scene) => {
  const drop = [...UNUSED.all, ...(UNUSED[scene.kind] || []), ...(scene.count ? [scene.handoff ? "count" : "value"] : [])];
  return Object.fromEntries(Object.entries(scene).filter(([k]) => !drop.includes(k)));
};

/** 把分鏡表裡每個截圖路徑（image、after 欄位）換成 swap(路徑)。 */
export function mapImages(value, swap) {
  if (Array.isArray(value)) return value.map((v) => mapImages(v, swap));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, IMAGE_KEYS.has(k) && typeof v === "string" ? swap(v) : mapImages(v, swap)]));
}

/** 截圖匯出後的路徑。錨點檔跟著主檔名走，所以主檔名相同就加編號；# ? % 在網址裡有別的意思，換成 -。 */
export function imageNames() {
  const names = new Map(), used = new Set();
  return {
    names,
    swap(file) {
      if (!names.has(file)) {
        const { name: raw, ext } = path.parse(file);
        const name = raw.replace(/[#?%]/g, "-");
        let stem = name;
        for (let i = 2; used.has(stem.toLowerCase()); i++) stem = `${name}-${i}`;
        used.add(stem.toLowerCase());
        names.set(file, `images/${stem}${ext}`);
      }
      return names.get(file);
    },
  };
}

/** 給人改的 JSON：放得進一行的（關鍵格、框）寫成一行，其他展開。 */
export function readableJson(value, indent = "") {
  const flat = JSON.stringify(value);
  if (value === null || typeof value !== "object" || (indent.length > 2 && flat.length <= 100)) return flat;
  const next = indent + "  ";
  const items = Array.isArray(value)
    ? value.map((v) => next + readableJson(v, next))
    : Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${next}${JSON.stringify(k)}: ${readableJson(v, next)}`);
  const [open, close] = Array.isArray(value) ? "[]" : "{}";
  return items.length ? `${open}\n${items.join(",\n")}\n${indent}${close}` : open + close;
}

/** 錨點檔只留重做分鏡用得到的欄位：capture.mjs 寫的 url 可能是本機、測試站或帶 token 的網址，不能跟著公開。 */
async function readAnchors(image) {
  const file = image.replace(/\.[^.]+$/, ".json");
  if (!existsSync(file)) return null;
  return JSON.stringify(only(JSON.parse(await readFile(file, "utf8")), ["by", "width", "height", "scale", "anchors"]), null, 1) + "\n";
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.storyboard || !args.style || !args.to) {
    console.error("用法：node export.mjs --storyboard <storyboard.json> --style <id 或風格檔> --to <新資料夾>");
    process.exit(2);
  }
  const to = path.resolve(args.to);
  // 對方可能已經改過裡面的字：不覆蓋，也不混進別的檔案
  if (existsSync(to) && !statSync(to).isDirectory()) throw new Error(`${to} 是檔案，--to 要給資料夾`);
  if (existsSync(to) && (await readdir(to)).length) throw new Error(`${to} 裡面已經有檔案，不覆蓋；換一個資料夾`);
  const [board, style] = await Promise.all([loadStoryboard(args.storyboard), loadStyle(args.style)]);
  if (board.scenes.some((s) => s.narrated)) throw new Error("口述簡報有旁白音檔，還不能匯出成資料夾");

  const dir = path.dirname(path.resolve(args.storyboard));
  // board.images 是畫面真的用到的截圖（loadStoryboard 已經確認讀得到）；其他幕多寫的 image 不帶出去
  const { names, swap: rename } = imageNames();
  const swap = (file) => (board.images[file] ? rename(file) : undefined);
  const data = { ...only(board, BOARD_FIELDS), style: only(style, STYLE_FIELDS), scenes: mapImages(board.scenes.map(slim), swap), ...(await playerQr(board)) };
  const source = mapImages(JSON.parse(await readFile(args.storyboard, "utf8")), swap);
  const { dependencies, engines } = JSON.parse(await readFile(path.join(SKILL_DIR, "package.json"), "utf8"));
  const pick = (name) => [name, dependencies[name]];
  const pkg = {
    name: "demo-video", private: true, type: "module", scripts: { render: "node render.mjs" }, engines: engines ?? { node: ">=22" },
    dependencies: Object.fromEntries(["ffmpeg-static", "playwright-core"].map(pick)),
  };
  const images = await Promise.all([...names].map(async ([file, name]) => {
    const from = path.resolve(dir, file);
    return { from, name, anchors: await readAnchors(from) };
  }));
  const builtin = path.join(STYLES_DIR, args.style + ".json");

  await mkdir(path.join(to, "images"), { recursive: true });
  const write = (name, text) => writeFile(path.join(to, name), text);
  await Promise.all([
    write("data.js", `// Words, colors and scenes of the video. See README.md for what is safe to edit.\nwindow.__DATA__ = ${readableJson(data)};\n`),
    write("player.html", await playerHtml({ title: board.title, style, dataScript: '<script src="data.js"></script>' })),
    write("storyboard.json", JSON.stringify(source, null, 2) + "\n"),
    write("package.json", JSON.stringify(pkg, null, 2) + "\n"),
    write(".gitignore", "node_modules/\n"),
    copyFile(existsSync(builtin) ? builtin : path.resolve(args.style), path.join(to, "style.json")),
    ...["render.mjs", "README.md", "LICENSE"].map((f) => copyFile(path.join(EXPORT_DIR, f), path.join(to, f))),
    ...images.flatMap(({ from, name, anchors }) => [copyFile(from, path.join(to, name)), ...(anchors ? [write(name.replace(/\.[^.]+$/, ".json"), anchors)] : [])]),
  ]);
  const warn = formatWarnings(board.warnings);
  if (warn) console.log(warn);
  console.log(`匯出好了：${to}（${board.raw.length} 幕、${names.size} 張截圖）\n公開前先看過：${[...names.values(), "storyboard.json"].join("、")}（images/ 的 .json 有整頁的字）\n預覽：用瀏覽器打開 ${path.join(to, "player.html")}\n重出影片：在這個資料夾跑 npm install && npm run render`);
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
