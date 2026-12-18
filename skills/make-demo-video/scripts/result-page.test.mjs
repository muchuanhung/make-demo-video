import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resultPage, readableMuted, contrast } from "./result-page.mjs";

const studio = JSON.parse(await readFile(new URL("../styles/studio.json", import.meta.url), "utf8"));
const neon = JSON.parse(await readFile(new URL("../styles/neon.json", import.meta.url), "utf8"));

const board = (portrait, extra = {}) => ({
  title: "示範 <片>", url: "https://example.com/", portrait,
  width: portrait ? 720 : 1280, height: portrait ? 1280 : 720, duration: 12, raw: [{}, {}, {}], ...extra,
});
const files = { mp4: "demo.mp4", mp4Bytes: 2 * 1048576, gif: "demo.gif", gifBytes: 3 * 1048576, gifWidth: 640, qrSvg: "<svg></svg>", credit: { url: "https://github.com/x/make-demo-video", qrSvg: "<svg id=\"repo-qr\"></svg>" } };

test("直式用左影片右介紹，橫式用影片全寬加下載卡", () => {
  assert.match(resultPage(board(true), studio, files), /<main class="portrait">/);
  const land = resultPage(board(false), studio, files);
  assert.match(land, /<main class="landscape">/);
  assert.match(land, /2\.0 MB · 1280×720/);
  assert.match(land, /3\.0 MB · <span data-en="640 px wide">640 寬<\/span>/);
  assert.doesNotMatch(land, /複製 README/);
});

test("顏色取自風格檔，換風格就換色", () => {
  const a = resultPage(board(true), studio, files);
  const b = resultPage(board(true), neon, files);
  assert.match(a, new RegExp(`--bg: ${studio.colors.bg};`));
  assert.match(a, new RegExp(`--accent: ${studio.colors.accent};`));
  assert.match(b, new RegExp(`--bg: ${neon.colors.bg};`));
  assert.match(b, /風格：/);
});

test("次要文字對比不夠時調深，夠的時候不動", () => {
  const fixed = readableMuted(studio.colors);
  assert.notEqual(fixed, studio.colors.muted);
  assert.ok(contrast(fixed, studio.colors.surface) >= 4.5);
  assert.ok(contrast(fixed, studio.colors.bg) >= 4.5);
  assert.equal(readableMuted({ ...studio.colors, muted: "#555555" }), "#555555");
  assert.equal(readableMuted({ ...studio.colors, muted: "rgb(1 2 3)" }), "rgb(1 2 3)");
});

test("深色風格往亮的方向調", () => {
  const colors = { ...neon.colors, muted: "#4a3d66" };
  const fixed = readableMuted(colors);
  assert.ok(contrast(fixed, colors.bg) >= 4.5 && contrast(fixed, colors.surface) >= 4.5);
});

test("沒有網址就不放 QR，也不放 README 語法", () => {
  const html = resultPage(board(false, { url: "" }), studio, { mp4: "demo.mp4" });
  assert.doesNotMatch(html, /class="qr"/);
  assert.doesNotMatch(html, /複製 README/);
});

test("非 http 網址不放進連結", () => {
  const html = resultPage(board(true, { url: "javascript:alert(1)" }), studio, files);
  assert.doesNotMatch(html, /javascript:/);
});

test("按鈕字在強調色上對比不夠時換成主文字色，夠的時候不動", async () => {
  const { readableOnAccent } = await import("./result-page.mjs");
  const warm = { ...studio.colors, accent: "#ff7928", accentText: "#ffffff" };
  assert.equal(readableOnAccent(warm), warm.text);
  assert.equal(readableOnAccent(neon.colors), neon.colors.accentText);
});

test("出處分行顯示，並請大家到 repo 點 Star", () => {
  for (const portrait of [true, false]) {
    const html = resultPage(board(portrait), studio, files);
    // 網址不另外寫一行：QR code 和點星按鈕都已經連到 repo
    assert.match(html, /<span><span data-en="Made with">用<\/span> <b>make-demo-video<\/b><span data-en=""> 做的<\/span><\/span>\s*<span data-en="[^"]+">有用的話點個星/);
    assert.doesNotMatch(html, />github\.com\/x\/make-demo-video</);
    assert.match(html, /class="btn star" href="https:\/\/github\.com\/x\/make-demo-video"><span data-en="⭐ Star on GitHub">⭐ GitHub 點星<\/span><\/a>/);
  }
});

test("出處卡片取代「用手機掃描開啟」：放 repo 的 QR code、網址與點星，網站的 QR 不再另外放", () => {
  for (const portrait of [true, false]) {
    const html = resultPage(board(portrait), studio, files);
    const card = html.match(/<section class="card credit"[\s\S]*?<\/section>/)?.[0] ?? "";
    assert.match(card, /<div class="qr" role="img" aria-label="github\.com\/x\/make-demo-video 的 QR code" data-en-label="QR code for github\.com\/x\/make-demo-video"><svg id="repo-qr"><\/svg><\/div>/);
    assert.match(card, /⭐ GitHub 點星/);
    assert.equal(html.match(/class="qr"/g).length, 1, "只有 repo 一個 QR");
    assert.doesNotMatch(html, /用手機掃描開啟|影片裡介紹的網站/);
    assert.doesNotMatch(html, /<footer class="credit">/);
  }
  // 沒有 QR（例如 loadCredit 舊的回傳值）時卡片只放文字，不放空的 QR 框
  const html = resultPage(board(true), studio, { ...files, credit: { url: files.credit.url } });
  assert.doesNotMatch(html, /class="qr"/);
});

test("沒有出處（影片介紹的就是這個 repo，或不是以 plugin 安裝）時，照舊放網站的 QR", () => {
  const { credit, ...rest } = files;
  assert.match(resultPage(board(true), studio, rest), /用手機掃描開啟/);
  assert.match(resultPage(board(false), studio, rest), /影片裡介紹的網站/);
});

test("本機（file://）打開時下載按鈕改成開影片的本機網址，按鈕外觀不變；放到網站上照舊下載", () => {
  for (const portrait of [true, false]) {
    const html = resultPage(board(portrait), studio, files);
    // 網站上：仍是一般的下載連結
    assert.match(html, /<a class="btn primary" href="demo\.mp4" download>/);
    // 本機：頁面自己的腳本只在 file: 時接手，把 download 連結改成影片的完整本機網址，不改按鈕外觀
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    assert.match(script, /location\.protocol === "file:"/);
    assert.match(script, /a\[download\]/);
    assert.match(script, /removeAttribute\("download"\)/);
    assert.doesNotMatch(script, /style|textContent|createElement/, "不改按鈕外觀");
    assert.doesNotThrow(() => new Function(script), "腳本要能解析");
  }
});

// 在假的 DOM 上跑結果頁的語言切換腳本，回傳切換後各元素的字、aria-label 和 <html lang>
function runSwitch(html, { languages, search = "" }) {
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("data-en"));
  const nodes = (attr) => [...html.matchAll(new RegExp(`${attr}="([^"]*)"`, "g"))].map((m) => {
    const el = { attrs: { [attr]: m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&") }, textContent: null };
    el.getAttribute = (k) => el.attrs[k];
    el.setAttribute = (k, v) => { el.attrs[k] = v; };
    return el;
  });
  const texts = nodes("data-en"), labels = nodes("data-en-label");
  const zhOnly = (html.match(/<[a-z]+ data-zh-only>/g) ?? []).map(() => ({ hidden: false }));
  const document = {
    documentElement: { lang: "zh-Hant" },
    querySelectorAll: (sel) => ({ "[data-en]": texts, "[data-en-label]": labels, "[data-zh-only]": zhOnly })[sel] ?? [],
  };
  new Function("document", "navigator", "location", "URLSearchParams", script)(document, { languages, language: languages[0] }, { search }, URLSearchParams);
  return { lang: document.documentElement.lang, texts: texts.map((e) => e.textContent), labels: labels.map((e) => e.attrs["aria-label"]), hidden: zhOnly.map((e) => e.hidden) };
}

test("介面文字中英兩套：瀏覽器偏好中文時不動，其他語言換成英文", () => {
  for (const portrait of [true, false]) {
    const html = resultPage(board(portrait), studio, files);
    assert.match(html, /<html lang="zh-Hant">/);
    for (const languages of [["zh-TW", "en"], ["zh-CN"], ["zh"], []]) {
      const out = runSwitch(html, { languages });
      assert.equal(out.lang, "zh-Hant", `${languages} 不換`);
      assert.ok(out.texts.every((t) => t === null));
    }
    for (const languages of [["en-US", "zh-TW"], ["ja"], ["de-DE"]]) {
      const out = runSwitch(html, { languages });
      assert.equal(out.lang, "en", `${languages} 換英文`);
      assert.ok(out.texts.includes("Made with") && out.texts.includes("⭐ Star on GitHub"));
      assert.ok(out.texts.every((t) => !/[\u4e00-\u9fff]/.test(t)), "換完沒有中文：" + out.texts.find((t) => /[\u4e00-\u9fff]/.test(t)));
      assert.ok(out.labels.every((t) => !/[\u4e00-\u9fff]/.test(t)));
      assert.ok(out.labels.includes("QR code for github.com/x/make-demo-video"));
    }
  }
});

test("網址加 ?lang= 可以指定語言，蓋過瀏覽器設定", () => {
  const html = resultPage(board(false), studio, files);
  assert.equal(runSwitch(html, { languages: ["zh-TW"], search: "?lang=en" }).lang, "en");
  assert.equal(runSwitch(html, { languages: ["en-US"], search: "?lang=zh" }).lang, "zh-Hant");
});

test("頁面上看得到的中文都有英文版：拿掉 data-en 的元素和使用者內容後不剩中文", () => {
  const style = { ...studio, description: "" };
  for (const portrait of [true, false]) {
    for (const f of [files, (({ credit, ...rest }) => rest)(files)]) {
      const html = resultPage(board(portrait, { title: "Demo" }), style, f);
      const body = html.slice(html.indexOf("<body>"), html.indexOf("<script>"))
        .replace(/<span data-en="[^"]*">[^<]*<\/span>/g, "")
        .replace(/aria-label="[^"]*" data-en-label="[^"]*"/g, "");
      assert.doesNotMatch(body, /[\u4e00-\u9fff]/, body.match(/.{0,40}[\u4e00-\u9fff].{0,40}/)?.[0]);
    }
  }
});

test("招牌片用拍數，分鏡表用幕數，兩種都有英文", () => {
  assert.match(resultPage(board(false, { beatCount: 30 }), studio, files), /<span data-en="30 beats">30 拍<\/span>/);
  assert.match(resultPage(board(false), studio, files), /<span data-en="3 scenes">3 幕<\/span>/);
  assert.match(resultPage(board(true), studio, files), /<span data-en="12 s">12 秒<\/span>/);
});

test("按鈕裡的字整段包在同一個 span：按鈕是 flex，span 外的空白會被吃掉", () => {
  for (const portrait of [true, false]) {
    const html = resultPage(board(portrait), studio, files);
    for (const a of html.match(/<a class="btn[^"]*"[^>]*>[\s\S]*?<\/a>/g)) {
      assert.match(a, /^<a [^>]*><span data-en="[^"]*">[^<]*<\/span><\/a>$/, a);
    }
  }
  assert.match(resultPage(board(true), studio, files), /<span data-en="Download MP4 · 2\.0 MB">下載 MP4 · 2\.0 MB<\/span>/);
});

test("英文字裡的引號和角括號會跳脫，不會跑出屬性", () => {
  const html = resultPage(board(true), { ...studio, name: '"><img src=x>' }, files);
  assert.doesNotMatch(html, /<img src=x>/);
});

test("橫式：影片下面左邊放 QR 卡、右邊兩張下載卡上下排；手機寬度 QR 卡在最上面", () => {
  const html = resultPage(board(false), studio, files);
  const lower = html.match(/<div class="lower has-side">([\s\S]*?)<\/main>/)?.[1] ?? "";
  // 原始碼順序就是手機上的順序：QR 卡在前、下載卡在後
  assert.ok(lower.indexOf('class="card credit"') >= 0 && lower.indexOf('class="card credit"') < lower.indexOf('class="downloads"'));
  // 沒有出處時放網站的 QR 卡，位置一樣
  const { credit, ...rest } = files;
  const site = resultPage(board(false), studio, rest).match(/<div class="lower has-side">([\s\S]*?)<\/main>/)?.[1] ?? "";
  assert.ok(site.indexOf("影片裡介紹的網站") >= 0 && site.indexOf("影片裡介紹的網站") < site.indexOf('class="downloads"'));
  // 兩種 QR 都沒有時，下載卡占滿整排
  const none = resultPage(board(false, { url: "" }), studio, { mp4: "demo.mp4" });
  assert.match(none, /<div class="lower">\s*<div class="downloads">/);
});

test("風格說明是中文，英文介面整段藏起來，中文介面照常顯示", () => {
  const html = resultPage(board(true), studio, files);
  assert.match(html, new RegExp(`<p data-zh-only>${studio.description}</p>`));
  assert.deepEqual(runSwitch(html, { languages: ["en-US"] }).hidden, [true]);
  assert.deepEqual(runSwitch(html, { languages: ["zh-TW"] }).hidden, [false]);
});
