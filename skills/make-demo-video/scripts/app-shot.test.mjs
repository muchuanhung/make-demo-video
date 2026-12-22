// App 截圖鏡頭（#59）：展開、節奏檢查、heading 放哪個角落、標位置的腳本；最後用瀏覽器量真的畫面。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";
import { PNG } from "pngjs";
import { captionRect } from "./app-layout.mjs";
import { buildLabels, parseArea } from "./label-image.mjs";
import { launchBrowser, loadStoryboard, loadStyle, buildPlayer } from "./lib.mjs";

let browserOk = false;
try {
  await (await launchBrowser()).close();
  browserOk = true;
} catch {
  // 沒有瀏覽器的機器跳過
}
const needBrowser = { skip: !browserOk && "找不到瀏覽器", timeout: 60000 };
const run = promisify(execFile);
const script = fileURLToPath(new URL("./label-image.mjs", import.meta.url));

const FRAME = { w: 1280, h: 720 };
const RED = [255, 0, 0], BLUE = [0, 0, 255];

/** 白底圖，在 box 的位置塗上顏色。 */
function picture(width, height, blocks = []) {
  const png = new PNG({ width, height });
  png.data.fill(255);
  for (const { box: [x, y, w, h], color } of blocks) for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) png.data.set(color, (r * width + c) * 4);
  return PNG.sync.write(png);
}
const BUTTON = { text: "執行查詢", box: [700, 20, 80, 20], click: true };
const RESULT = { text: "查詢結果", box: [300, 600, 90, 20] };

/** 建一個資料夾：a.png 有紅色按鈕，b.png 多了藍色結果；shots 是要測的幕。 */
async function withBoard(scenes, fn, { files = {}, ...board } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-app-"));
  try {
    const put = async (name, { width = 1440, height = 900, blocks = [], labels }) => {
      await writeFile(path.join(dir, `${name}.png`), picture(width, height, blocks));
      if (labels) await writeFile(path.join(dir, `${name}.json`), JSON.stringify(buildLabels(labels, { width, height }).data));
    };
    await put("a", { blocks: [{ ...BUTTON, color: RED }], labels: [BUTTON] });
    await put("b", { blocks: [{ ...BUTTON, color: RED }, { ...RESULT, color: BLUE }], labels: [BUTTON, RESULT] });
    for (const [name, f] of Object.entries(files)) await put(name, f);
    const file = path.join(dir, "storyboard.json");
    await writeFile(file, JSON.stringify({ ...board, scenes }));
    return await fn(() => loadStoryboard(file), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const app = { shot: "app", heading: "一鍵執行", image: "a.png", to: "執行查詢" };
const click = { shot: "app-click", heading: "結果馬上出來", image: "a.png", click: "執行查詢", after: "b.png", to: "查詢結果" };
const messages = (board) => board.warnings.map((w) => w.message).join("\n");

test("app：先看整張再推近，停住到最後；heading 原樣當說明，不出現游標", () => withBoard([app], async (load) => {
  const { scenes: [s], warnings } = await load();
  assert.equal(s.kind, "page");
  assert.equal(s.caption, "一鍵執行");
  assert.equal(s.cam[0].z, 1);
  assert.equal(s.cam.at(-1).z, 1.8);
  assert.deepEqual([s.cam.at(-1).x, s.cam.at(-1).y], [s.cam.at(-2).x, s.cam.at(-2).y], "推近後完全不動");
  assert.ok(s.seconds - s.cam.at(-2).t >= 1.2, "停住至少 1.2 秒");
  assert.equal(s.cursor, false);
  assert.deepEqual(warnings, []);
}));

test("app-click：點在按鈕上、光圈淡掉才換圖，攝影機從原地接著走；算一句話、總秒數不變", () => withBoard([click], async (load) => {
  const { scenes: [a, b], rows, duration, warnings } = await load();
  assert.deepEqual([a.image, b.image], ["a.png", "b.png"]);
  assert.equal(rows.length, 1);
  assert.equal(duration, 4);
  assert.ok(Math.abs(a.seconds - a.clickAt[0] - 0.5) < 1e-6, "按下去 0.5 秒後換圖");
  const cur = a.cursor.at(-1);
  assert.ok(Math.abs(cur.x - 740 / 1440) < 1e-3 && Math.abs(cur.y - 30 / 900) < 1e-3, "游標在按鈕中間");
  const { x, y, z } = a.cam.at(-1);
  assert.deepEqual([b.cam[0].x, b.cam[0].y, b.cam[0].z], [x, y, z]);
  assert.ok(b.settled && b.captionAt === a.captionAt, "說明不重新進場、不換位置");
  assert.deepEqual(warnings, []);
}));

test("下一幕接著同一張截圖時攝影機不跳回整張；換一張截圖就從整張開始", () => withBoard([click, { ...app, image: "b.png", to: "執行查詢" }, app], async (load) => {
  const { scenes: [, b, c, d] } = await load();
  assert.deepEqual([c.cam[0].x, c.cam[0].y, c.cam[0].z], [b.cam.at(-1).x, b.cam.at(-1).y, b.cam.at(-1).z]);
  assert.equal(d.cam[0].z, 1);
}));

test("寫錯時擋下來：app 寫了 click、時間太短、直的截圖、直式影片、沒標位置、截圖上沒有的字", async () => {
  const fails = (scenes, re, opts) => withBoard(scenes, (load) => assert.rejects(load, re), opts);
  await fails([{ ...app, click: "執行查詢" }], /shot 改成 app-click/);
  await fails([{ ...click, beats: 7 }], /至少要 8 拍/);
  await fails([{ ...click, after: undefined }], /少了 after/);
  await fails([{ ...app, image: "tall.png" }], /tall\.png 是直的截圖.*手機鏡頭/, { files: { tall: { width: 400, height: 800, labels: [{ text: "執行查詢", box: [10, 10, 80, 20] }] } } });
  await fails([app], /只做 16:9/, { aspect: "9:16" });
  await fails([app], /只做 16:9/, { aspect: "1:1" });
  await fails([{ ...click, after: "tall.png" }], /tall\.png 是直的截圖/, { files: { tall: { width: 400, height: 800, labels: [RESULT].map((l) => ({ ...l, box: [10, 10, 80, 20] })) } } });
  await fails([{ ...app, beats: 2 }], /看整張再推近至少要 4 拍/);
  await fails([{ ...app, image: "raw.png" }], /label-image\.mjs/, { files: { raw: {} } });
  await fails([{ ...app, to: "匯出報表" }], /找不到「匯出報表」/);
});

test("提醒：停不夠久、字太小、放大太多、前後兩張一樣、寬高比不同", async () => {
  const warns = (scene, re, opts) => withBoard([scene], async (load) => assert.match(messages(await load()), re), opts);
  await warns({ ...app, beats: 4, heading: "執行" }, /推近到 to 之後只停 0\.60 秒/);
  await warns({ ...app, zoom: 1.2, image: "small.png", to: "小字說明" }, /一行只有 \d+px 高.*zoom 調大/, { files: { small: { labels: [{ text: "小字說明", box: [700, 300, 80, 12] }] } } });
  await warns({ ...app, zoom: 2.5 }, /放大 3\.3 倍，字會糊/, { size: 1080 });
  await warns({ ...click, after: "same.png", to: "執行查詢" }, /看起來一樣，點下去像沒反應/, { files: { same: { blocks: [{ ...BUTTON, color: RED }], labels: [BUTTON] } } });
  await warns({ ...click, after: "wide.png" }, /寬高比不一樣/, { files: { wide: { width: 1920, labels: [RESULT] } } });
});

test("提醒：同一段字有好幾個、按鈕的框比字大、不會顯示的欄位、標題太長、to 的字算一半", async () => {
  const warns = (scene, re, opts) => withBoard([scene], async (load) => assert.match(messages(await load()), re), opts);
  const many = { labels: [{ text: "執行查詢一", box: [100, 20, 90, 20] }, { text: "執行查詢二", box: [700, 20, 90, 20] }] };
  await warns({ ...app, image: "many.png" }, /to「執行查詢」在 many\.png 有 2 個地方符合/, { files: { many } });
  await warns({ ...click, image: "many.png" }, /click「執行查詢」在 many\.png 有 2 個地方符合/, { files: { many } });
  await warns({ ...app, kicker: "小標", tone: "accent" }, /不會顯示 kicker、tone/);
  await warns({ ...app, heading: "PostgreSQL MySQL Redis MongoDB SQLite Oracle" }, /會自己折行；用 \\n 分行/);
  // to 12 個字：0.5＋6÷6＝1.5 秒；6 拍停 1.4 秒
  await warns({ ...app, image: "long.png", to: "一二三四五六七八九十甲乙" }, /要停 1\.50 秒/, { files: { long: { labels: [{ text: "一二三四五六七八九十甲乙", box: [500, 300, 240, 20] }] } } });
  // capture.mjs 截的按鈕：box 含內距，字的大小看 textBox
  await withBoard([{ ...app, zoom: 1 }], async (load, dir) => {
    await writeFile(path.join(dir, "a.json"), JSON.stringify({ width: 1440, height: 900, anchors: [{ text: "執行查詢", y: 0.02, box: [700, 20, 80, 40], textBox: [710, 34, 60, 12] }] }));
    assert.match(messages(await load()), /一行只有 10px 高/);
  });
});

test("自己寫 blur、zoom：動畫晚開始，換圖與停住的時間跟著往後，光圈一樣有 0.5 秒", () => withBoard(
  [{ shot: "hook", heading: "開場" }, ...["cut", "blur", "zoom"].map((transition, i) => ({ ...click, image: i % 2 ? "c.png" : "a.png", transition, beats: 12 }))],
  async (load) => {
    const { scenes, rows } = await load();
    for (const [i, delay] of [[1, 0], [3, 0.12], [5, 0.18]]) {
      const [a, b] = [scenes[i], scenes[i + 1]], row = rows[(i + 1) / 2];
      assert.ok(Math.abs(a.seconds - delay - a.clickAt[0] - 0.5) < 1e-6, `光圈 ${a.transition}`);
      assert.ok(Math.abs(row.holdAt - (a.seconds + b.cam.at(-2).t)) < 1e-6, `停住的時間 ${a.transition}`);
      assert.ok(Math.abs(row.fullIn - 0.65 - delay) < 1e-6, `標題出完 ${a.transition}`);
      assert.ok(Math.abs(a.seconds + b.seconds - 4.8) < 1e-6);
    }
  },
  { files: { c: { blocks: [{ ...BUTTON, color: RED }], labels: [BUTTON] } } },
));

test("hook 推場後先等整張截圖露出來再推近", () => withBoard([{ shot: "hook", heading: "開場" }, app], async (load) => {
  const { scenes: [, s] } = await load();
  assert.equal(s.transition, "push");
  assert.ok(Math.abs(s.cam[1].t - 0.73) < 1e-6 && s.cam[1].z === 1);
}));

test("接同一張截圖：轉場一律硬切並說明，停在同一個地方會提醒", () => withBoard([app, { ...app, transition: "blur" }], async (load) => {
  const board = await load();
  assert.equal(board.scenes[1].transition, "cut");
  assert.equal(board.rows[1].fullIn, 0.65);
  assert.match(messages(board), /不用 blur 轉場/);
  assert.match(messages(board), /畫面不會動/);
}));

test("app-click 算兩個鏡頭：4 秒不會被說太長、太慢", () => withBoard([click, { ...click, heading: "再查一次" }], async (load) => {
  assert.deepEqual((await load()).warnings, []);
}));

test("heading 挑不蓋住字的角落：左下有要看的字時換地方，四個角落都不行才提醒", async () => {
  // 整張截圖不推近時，字就在左下角
  const low = { labels: [{ text: "左下的字", box: [60, 730, 200, 40] }] };
  await withBoard([{ ...app, image: "low.png", to: "左下的字", zoom: 1 }], async (load) => {
    const { scenes: [s], warnings } = await load();
    assert.equal(s.captionAt, "top-left");
    assert.deepEqual(warnings, []);
  }, { files: { low } });
  await withBoard([app], async (load) => assert.equal((await load()).scenes[0].captionAt, "bottom-left"));
  // 要點的地方在左下角：看的時候雖然不擋，點的時候會擋
  await withBoard([{ ...click, image: "low.png", click: "左下的字", zoom: 1 }], async (load) => {
    assert.deepEqual((await load()).scenes.map((s) => s.captionAt), ["top-left", "top-left"]);
  }, { files: { low, b: { labels: [{ text: "查詢結果", box: [1200, 300, 90, 20] }] } } });
  await withBoard([{ ...app, image: "full.png", to: "整個畫面", zoom: 1 }], async (load) => {
    assert.match(messages(await load()), /哪個角落都會蓋住/);
  }, { files: { full: { labels: [{ text: "整個畫面", box: [40, 40, 1360, 730] }] } } });
});

test("標位置：重複、太短、超出圖片、框寫錯都擋下來", () => {
  const size = { width: 1440, height: 900 };
  const bad = (labels, re) => assert.match(buildLabels(labels, size).problems.join("\n"), re);
  bad([], /至少標一段字/);
  bad([BUTTON, { ...RESULT, text: "執行 查詢" }], /跟第 1 個同名/);
  bad([{ ...BUTTON, text: "＋新" }], /至少要兩個字/);
  bad([{ ...BUTTON, box: [1400, 20, 80, 20] }], /超出圖片/);
  bad([{ ...BUTTON, box: [1, 2, 0, 4] }], /四個數字/);
  bad([{ ...BUTTON, click: "false" }], /click 要是 true 或 false/);
  bad([{ ...BUTTON, line: 2 }], /不認得 line/);
  bad([{ ...BUTTON, text: { a: 1 } }], /至少要兩個字/);
  assert.deepEqual(buildLabels([{ ...BUTTON, lines: 2 }], size), { problems: [], data: { by: "label-image", ...size, scale: 1, anchors: [{ text: "執行查詢", y: 0.0222, box: [700, 20, 80, 20], click: true, lines: 2 }] } });
  assert.deepEqual(parseArea("10,20,300,200", size), [10, 20, 300, 200]);
  assert.throws(() => parseArea("1300,0,300,200", size), /在圖片裡面/);
});

test("label-image.mjs：畫格線、寫錨點檔與檢查圖；空白的框會提醒，不覆蓋別張圖", needBrowser, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv-label-"));
  try {
    const src = path.join(dir, "src.png"), out = path.join(dir, "out"), labels = path.join(dir, "labels.json");
    const bytes = picture(1440, 900, [{ box: [702, 22, 40, 16], color: RED }]);
    await writeFile(src, bytes);
    await writeFile(labels, JSON.stringify([BUTTON, RESULT]));
    await run("node", [script, src, "--out", out, "--name", "app"]);
    assert.ok(existsSync(path.join(out, "label-check/app.grid.png")));
    assert.deepEqual(await readFile(path.join(out, "app.png")), bytes, "圖原樣複製");
    const { stdout } = await run("node", [script, src, "--out", out, "--name", "app", "--labels", labels]);
    assert.match(stdout, /「查詢結果」的框裡幾乎是空白/);
    assert.doesNotMatch(stdout, /「執行查詢」的框裡/);
    assert.equal(JSON.parse(await readFile(path.join(out, "app.json"), "utf8")).anchors.length, 2);
    assert.ok(existsSync(path.join(out, "label-check/app.check.png")));
    await run("node", [script, src, "--out", out, "--name", "app", "--labels", labels]); // 自己寫的可以重跑
    // 別人的 JSON 不覆蓋：分鏡表、capture.mjs 的錨點檔
    await assert.rejects(run("node", [script, src, "--out", out, "--name", "storyboard", "--labels", labels]), /不能用 storyboard/);
    await writeFile(path.join(out, "home.json"), "{}");
    await assert.rejects(run("node", [script, src, "--out", out, "--name", "home", "--labels", labels]), /不是這支腳本寫的/);
    assert.equal(await readFile(path.join(out, "home.json"), "utf8"), "{}");
    await assert.rejects(run("node", [script, src, "--out", out, "--name", "../x"]), /不要有路徑/);
    await assert.rejects(run("node", [script, src, "--out", out, "--labels"]), /用法/);
    await writeFile(labels, "[");
    await assert.rejects(run("node", [script, src, "--out", out, "--name", "app", "--labels", labels]), /labels\.json 不是正確的 JSON/);
    // jpg 轉成 png（檢查要讀像素）
    await run(ffmpegPath, ["-v", "error", "-i", src, path.join(dir, "photo.jpg")]);
    await run("node", [script, path.join(dir, "photo.jpg"), "--out", out]);
    assert.equal(PNG.sync.read(await readFile(path.join(out, "photo.png"))).width, 1440);
    await writeFile(src, picture(1440, 900));
    await assert.rejects(run("node", [script, src, "--out", out, "--name", "app"]), /不覆蓋/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("畫面上：按下去時游標在按鈕上、換圖後看得到結果；說明那張卡在估的範圍裡、不蓋住字", needBrowser, () => withBoard(
  // 三種長短與粗體都量；第三幕字在左下，說明要換到左上
  [click, { ...app, heading: "WWW Migration\n**SQL 100%** 相容" }, { ...app, image: "low.png", heading: "把資料庫的工作\n**一次做完**", to: "左下的字", zoom: 1 },
    // 左邊上下都要看：說明放右下
    { ...app, image: "left.png", heading: "左邊全部", to: "左邊一整條", zoom: 1 }],
  async (load, dir) => {
    const board = await load();
    await writeFile(path.join(dir, "p.html"), await buildPlayer(board, await loadStyle("studio")));
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage({ viewport: { width: board.width, height: board.height } });
      await page.goto("file://" + path.join(dir, "p.html"));
      await page.evaluate(() => window.ready);
      const rectAt = async (color) => {
        const shot = PNG.sync.read(await page.screenshot());
        let r = [Infinity, Infinity, -1, -1];
        for (let y = 0; y < shot.height; y++) for (let x = 0; x < shot.width; x++) {
          const o = (y * shot.width + x) * 4;
          if (color.every((v, i) => Math.abs(shot.data[o + i] - v) < 12)) r = [Math.min(r[0], x), Math.min(r[1], y), Math.max(r[2], x + 1), Math.max(r[3], y + 1)];
        }
        return r;
      };
      const seek = (i, lt) => page.evaluate(([i, lt]) => {
        const s = window.timeline[i];
        window.seek(s.start + (lt ?? s.dur - 0.001));
        const scene = document.querySelectorAll("#stage > section.scene")[i];
        const box = (n) => { const r = n?.getBoundingClientRect(); return r && [r.left, r.top, r.right, r.bottom]; };
        return { caption: box(scene.querySelector(".caption span")), cursor: box(scene.querySelector(".pg-cursor")) };
      }, [i, lt]);

      const { cursor } = await seek(0, board.scenes[0].clickAt[0] - 0.01);
      const button = await rectAt(RED);
      const tip = [cursor[0] + 4, cursor[1] + 4];
      assert.ok(tip[0] > button[0] && tip[0] < button[2] && tip[1] > button[1] && tip[1] < button[3], `游標尖端 ${tip} 在按鈕 ${button} 裡`);

      assert.deepEqual(board.scenes.slice(1).map((s) => s.captionAt), ["bottom-left", "bottom-left", "top-left", "bottom-right"]);
      for (const [i, color] of [[1, BLUE], [2, RED], [3, BLUE], [4, BLUE]]) {
        const { caption } = await seek(i);
        const [x0, y0, x1, y1] = captionRect(board.scenes[i].caption, board.scenes[i].captionAt, FRAME);
        assert.ok(caption[0] >= x0 - 1 && caption[1] >= y0 - 1 && caption[2] <= x1 + 1 && caption[3] <= y1 + 1, `第 ${i} 段：說明 ${caption} 要在估的範圍 ${[x0, y0, x1, y1]} 裡`);
        assert.ok(caption[3] - caption[1] > (y1 - y0) * 0.95, "行數跟估的一樣（\\n 有換行）");
        const t = await rectAt(color);
        assert.ok(t[2] > 0, "看得到要看的字");
        assert.ok(t[2] <= caption[0] || caption[2] <= t[0] || t[3] <= caption[1] || caption[3] <= t[1], `說明 ${caption} 蓋住了 ${t}`);
      }
    } finally {
      await browser.close();
    }
  },
  { files: { low: { blocks: [{ box: [60, 800, 200, 40], color: BLUE }], labels: [{ text: "左下的字", box: [60, 800, 200, 40] }] }, left: { blocks: [{ box: [40, 40, 200, 740], color: BLUE }], labels: [{ text: "左邊一整條", box: [40, 40, 200, 740] }] } } },
));

test("各種字、各種風格：說明那張卡都在估的範圍裡（折行、破折號、符號、emoji、紙卡風格）", needBrowser, () => {
  const headings = ["PostgreSQL MySQL Redis MongoDB SQLite Oracle", "Connect to every database in one place", "不用裝——打開就能用", "@@@ %%% &&&", "★★★★★ 好評", "🚀 一鍵部署 🎉", "① 連線 ② 查詢 ③ 匯出", "“引號”……打開", "資料庫**一次連好**"];
  return withBoard(headings.map((heading, i) => ({ ...app, heading, image: i % 2 ? "b.png" : "a.png" })), async (load, dir) => {
    const board = await load();
    const browser = await launchBrowser();
    try {
      await Promise.all(["studio", "terminal", "screenplay", "broadcast"].map(async (style) => {
        const file = path.join(dir, `${style}.html`);
        await writeFile(file, await buildPlayer(board, await loadStyle(style)));
        const page = await browser.newPage({ viewport: { width: board.width, height: board.height } });
        await page.goto("file://" + file);
        await page.evaluate(() => window.ready);
        const boxes = await page.evaluate(() => window.timeline.map((s, i) => {
          window.seek(s.start + s.dur - 0.001);
          const r = document.querySelectorAll("#stage > section.scene")[i].querySelector(".caption span").getBoundingClientRect();
          return [r.left, r.top, r.right, r.bottom];
        }));
        boxes.forEach((b, i) => {
          const e = captionRect(headings[i], board.scenes[i].captionAt, FRAME);
          assert.ok(b[2] - b[0] > 100 && b[0] >= e[0] - 1 && b[1] >= e[1] - 1 && b[2] <= e[2] + 1 && b[3] <= e[3] + 1, `${style}「${headings[i]}」：${b.map(Math.round)} 要在 ${e.map(Math.round)} 裡`);
        });
      }));
    } finally {
      await browser.close();
    }
  });
});
