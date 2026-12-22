#!/usr/bin/env node
// 把一個網址截成幾張圖，給分鏡表的 browser、phone 幕用。
// 用法：node capture.mjs <網址> --out <資料夾> [--shots 2] [--full] [--mobile] [--scale 2] [--scheme dark|light] [--name 檔名] [--click "字 > type:字 > 字"]
// --mobile：用手機寬度截圖（390×693、2 倍解析度），給 9:16 直式影片與 phone 幕用。
// --full：另外截一張整頁長圖（shot-full.png），phone 幕用它往下捲；同時寫一份錨點檔（shot-full.json），
//         記下每個標題、大字、連結與按鈕在頁面上的高度比例（y）與位置（box：x、y、寬、高，CSS 像素；
//         圖上的像素要乘以 scale），分鏡表用 to／from 寫「捲到哪段字」、游標用 box 對準要點的東西，不用猜數字。
//         能點的（連結、按鈕、輸入框）標 click: true。
// --scale：截圖的像素密度（1–3），桌機預設 1、手機預設 2。要出 1080p（render.mjs --size 1080）時桌機加 --scale 2，
//          網頁鋪滿畫面、推近看細節時字才不會糊；版面和錨點檔一樣是 CSS 像素，分鏡表不用改。
// --scheme：模擬系統的深色／淺色模式，網站跟著系統切主題時可以各截一組。
// --name：檔名前綴，預設 shot（shot-1.png、shot-full.png）；同一個資料夾截多頁時用來分開。
// --click：截圖前先照順序操作網頁，用 > 分開每一步；寫字就是點畫面上那段字（連結、按鈕、輸入框的提示字），
//          type:台北 是在剛點的輸入框打字。例如 --click "搜尋城市 > type:台北 > 台北市"。
//          操作示範一步截一張：第 N 步就把前 N 步都寫上，每次都從網址重新開始，結果才會一樣。
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import { parseArgs, launchBrowser, fullPageSlices } from "./lib.mjs";
import { parseSteps, pickTarget } from "./page-actions.mjs";

const args = parseArgs(process.argv.slice(2), ["full", "mobile"]);
const url = args._[0];
if (!url || !/^https?:\/\//.test(url)) {
  console.error("用法：node capture.mjs <http(s) 網址> --out <資料夾> [--shots 2] [--full] [--mobile] [--scale 2] [--scheme dark|light] [--name 檔名] [--click \"字 > type:字 > 字\"]");
  process.exit(2);
}
let steps = [];
try {
  if ("click" in args) steps = parseSteps(args.click);
} catch (err) {
  console.error(err.message);
  process.exit(2);
}
const scale = args.scale === undefined ? (args.mobile ? 2 : 1) : Number(args.scale);
if (![1, 2, 3].includes(scale)) {
  console.error("--scale 只能是 1、2、3（截圖的像素密度；要出 1080p 時桌機用 2）");
  process.exit(2);
}
if (args.scheme && !["dark", "light"].includes(args.scheme)) {
  console.error("--scheme 只能是 dark 或 light");
  process.exit(2);
}
const outDir = path.resolve(args.out || ".");
const shots = Math.max(0, Math.min(6, Number(args.shots ?? 2)));
const name = args.name || "shot";

const browser = await launchBrowser();
try {
  await mkdir(outDir, { recursive: true });
  const viewport = args.mobile ? { width: 390, height: 693 } : { width: 1280, height: 720 };
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: scale,
    ...(args.mobile ? { isMobile: true, hasTouch: true } : {}),
    ...(args.scheme ? { colorScheme: args.scheme } : {}),
  });
  await page.goto(url, { waitUntil: "networkidle", timeout: 30000 }).catch(() => page.waitForLoadState("load"));
  await page.waitForTimeout(800);
  // 網站設了 scroll-behavior: smooth 時，scrollTo 會變成一段捲動動畫：還沒捲到就截圖，
  // 長圖從頁面中間開始、捲到才載入的圖片也來不及出現。截圖只要瞬間跳到位。
  await page.addStyleTag({ content: "html, body { scroll-behavior: auto !important; }" });
  for (const step of steps) await act(page, step);
  if (args.full) {
    // 進場動畫常常要捲到才觸發：先慢慢捲到底再回頂端，長圖才不會有一半是空白。
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 400) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 120));
      }
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 600));
      // 整頁截圖時固定／黏性定位的導覽列會跑到頁面中間：釘在回到頂端時的位置。
      for (const node of document.querySelectorAll("body *")) {
        const pos = getComputedStyle(node).position;
        if (pos !== "fixed" && pos !== "sticky") continue;
        // sticky 本來就佔著版面位置，改回 relative 就停在原位。
        if (pos === "sticky") { Object.assign(node.style, { transition: "none", position: "relative", top: "0px", bottom: "auto" }); continue; }
        const r = node.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        // 先關掉 transition：導覽列常有 transition: all，改位置會變成一段動畫，量到半路的位置。
        Object.assign(node.style, { transition: "none", position: "absolute", top: "0px", left: "0px", width: r.width + "px", bottom: "auto", right: "auto", margin: "0", transform: "none" });
        // 絕對定位是相對於最近的定位祖先：先放在 (0, 0) 量出偏移，再補回原本的位置。
        const at = node.getBoundingClientRect();
        node.style.top = r.top - at.top + "px";
        node.style.left = r.left - at.left + "px";
      }
    });
    await page.waitForTimeout(300);
    const file = path.join(outDir, `${name}-full.png`);
    await shootFullPage(page, file);
    console.log(file);
    const anchors = await page.evaluate(() => {
      const height = document.documentElement.scrollHeight;
      const seen = new Set();
      const out = [];
      for (const n of document.querySelectorAll("body *")) {
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.tagName)) continue;
        const isHeading = /^H[1-4]$/.test(n.tagName) || n.getAttribute("role") === "heading";
        const cs = getComputedStyle(n);
        if (cs.visibility === "hidden" || cs.display === "none") continue;
        const own = [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
        const size = parseFloat(cs.fontSize), weight = Number(cs.fontWeight) || 400;
        // 收這幾種：標題；20px 以上的大字（標語、作品名）；13px 以上的粗體短標籤（「現在天氣」「日出與日落」這種區塊名稱）；
        // 輸入框與按鈕的提示文字（「搜尋城市…」）。
        const hint = /^(INPUT|TEXTAREA|BUTTON)$/.test(n.tagName) ? (n.getAttribute("placeholder") || n.getAttribute("aria-label") || "") : "";
        const label = own && size >= 13 && weight >= 500;
        // 連結與按鈕不管字多大都收：操作示範的游標要點的就是它們
        const click = /^(A|BUTTON|INPUT|TEXTAREA|SELECT|SUMMARY)$/.test(n.tagName) || /^(button|link|tab|option|menuitem)$/.test(n.getAttribute("role") || "");
        if (!isHeading && !hint && !click && !(own && size >= 20) && !label) continue;
        const text = (hint || n.innerText || n.getAttribute("aria-label") || "").replace(/\s+/g, " ").replace(/[.…]+$/, "").trim();
        if (text.length < 2 || text.length > 60) continue;
        // 純數字（氣溫、價格、日期）下次截圖就變了，不能當錨點
        if (/^[\d\s°%.,:\/+\-−℃℉$¥€£]+$/.test(text)) continue;
        const r = n.getBoundingClientRect();
        if (!r.height || !r.width) continue;
        // 被捲動容器整個遮住的（下拉選單裡還沒捲到的選項）看不到，不能當錨點，游標也點不到
        let hidden = false;
        for (let p = n.parentElement; p && p !== document.body && !hidden; p = p.parentElement) {
          const ps = getComputedStyle(p);
          if (!/hidden|auto|scroll|clip/.test(ps.overflowX + ps.overflowY)) continue;
          const pr = p.getBoundingClientRect();
          hidden = r.bottom <= pr.top + 1 || r.top >= pr.bottom - 1 || r.right <= pr.left + 1 || r.left >= pr.right - 1;
        }
        if (hidden) continue;
        const y = Math.round(((r.top + window.scrollY) / height) * 10000) / 10000;
        const key = text + "@" + Math.round(y * 200);
        if (seen.has(key)) continue;
        seen.add(key);
        // 一般的字量字本身的範圍：只算文字節點的框，不算元素的框（區塊元素常常比字寬很多，螢光筆會劃到字外面；
        // 標籤、徽章的 padding 會把框撐高，字太小的檢查就量不準）。按鈕、連結的 box 量整個元素（游標點哪裡都算），
        // 字本身另外記在 textBox，給畫面檢查量字多大。
        // 字排成幾行也記下來：算出來的畫面檢查用它算一行多高（框的高度除以行數）
        let b = r;
        let textBox = null;
        let lines = 1;
        const nums = [];
        // 有 aria-label 的按鈕也一樣：box 量整個按鈕，裡面看得到的字記在 textBox（輸入框沒有文字節點，維持整個元素）
        {
          // 一個框跟已經有的某一行上下重疊超過兩者較矮那個的一半，就是同一行：大小字混排、上下標、粗體都算同一行。
          // 直排的字（writing-mode: vertical-*）不分行，只會少報、不會誤報。
          const rows = [];
          const u = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
          const walk = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
          const chars = []; // 看得到的字，一個字一格 [字, 文字節點, 第幾個字]，給下面找數字用
          let last = null;
          for (let tn = walk.nextNode(); tn; tn = walk.nextNode()) {
            if (!tn.textContent.trim()) continue;
            // 給螢幕閱讀器的隱藏字（sr-only：裁成 1px）畫面上看不到，不算進框。
            // display: contents 的元素本身沒有框（0×0），裡面的字照常排版，不能當成隱藏
            let hiddenText = false;
            for (let el = tn.parentElement; el && el !== n.parentElement && !hiddenText; el = el.parentElement) {
              const es = getComputedStyle(el);
              if (es.display === "contents") continue;
              const er = el.getBoundingClientRect();
              hiddenText = er.width <= 1 || er.height <= 1 || (es.clip && es.clip !== "auto");
            }
            if (hiddenText) continue;
            const tr = document.createRange();
            tr.selectNodeContents(tn);
            // 兩段文字沒有緊接著（換行、中間有空隙）就隔開，「50」「20」不會黏成 5020；<b>50</b>+ 還是同一個數字
            const parts = tr.getClientRects(), first = parts[0];
            if (last && first && (first.left - last.right > 1 || first.left < last.left || first.top >= last.bottom || first.bottom <= last.top)) chars.push([" "]);
            last = parts[parts.length - 1] || last;
            for (let i = 0; i < tn.data.length; i++) chars.push([tn.data[i], tn, i]);
            for (const c of parts) {
              if (!c.width || !c.height) continue;
              u.left = Math.min(u.left, c.left); u.top = Math.min(u.top, c.top); u.right = Math.max(u.right, c.right); u.bottom = Math.max(u.bottom, c.bottom);
              const row = rows.find((l) => Math.min(l.bottom, c.bottom) - Math.max(l.top, c.top) > Math.min(l.bottom - l.top, c.height) / 2);
              if (row) { row.top = Math.min(row.top, c.top); row.bottom = Math.max(row.bottom, c.bottom); }
              else rows.push({ top: c.top, bottom: c.bottom });
            }
          }
          // 字裡的每個數字另外記位置：換鏡頭交棒時，stat 的數字從這裡飛出來
          for (const m of chars.map((c) => c[0]).join("").matchAll(/[$¥€£]?\d+(?:,\d{3})*(?:\.\d+)?[+%％×°]?/g)) {
            const from = chars[m.index], to = chars[m.index + m[0].length - 1];
            const nr = document.createRange();
            nr.setStart(from[1], from[2]);
            nr.setEnd(to[1], to[2] + 1);
            const q = nr.getBoundingClientRect();
            if (q.width && q.height) nums.push({ text: m[0], rect: q });
          }
          if (rows.length) {
            const tb = { left: u.left, top: u.top, width: u.right - u.left, height: u.bottom - u.top };
            if (click) textBox = tb;
            else b = tb;
            lines = /vertical/.test(getComputedStyle(n).writingMode) ? 1 : rows.length;
          } else if (!click) {
            // 字全被當成隱藏（判斷不到的寫法）時退回整段字的範圍，不要變成整個元素的大框
            const range = document.createRange();
            range.selectNodeContents(n);
            const t = range.getBoundingClientRect();
            if (t.width && t.height) b = t;
          }
        }
        const px = (x) => [x.left + window.scrollX, x.top + window.scrollY, x.width, x.height].map(Math.round);
        const box = px(b);
        const tbox = textBox && px(textBox);
        out.push({ text, y, box, ...(click ? { click: true } : {}), ...(lines > 1 ? { lines } : {}), ...(tbox && tbox.join() !== box.join() ? { textBox: tbox } : {}), ...(nums.length ? { nums: nums.map((q) => ({ text: q.text, box: px(q.rect) })) } : {}) });
      }
      const width = document.documentElement.scrollWidth;
      return { width, height, scale: window.devicePixelRatio, anchors: out.sort((a, b) => a.y - b.y) };
    });
    const json = path.join(outDir, `${name}-full.json`);
    await writeFile(json, JSON.stringify({ url, ...anchors }, null, 1) + "\n");
    console.log(json);
  }
  for (let i = 0; i < shots; i++) {
    await page.evaluate((y) => window.scrollTo(0, y), i * (viewport.height - 80));
    await page.waitForTimeout(400);
    const file = path.join(outDir, `${name}-${i + 1}.png`);
    await page.screenshot({ path: file });
    console.log(file);
  }
} catch (err) {
  console.error("截圖失敗：" + err.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}

// 做一步操作：點一段字，或在剛點的輸入框打字。每一步之後等網頁穩定下來。
async function act(page, step) {
  if (step.type != null) {
    await page.keyboard.type(step.type, { delay: 40 });
  } else {
    // 列出畫面上看得到、字不太長的元素，挑出要點的那一個（規則在 page-actions.mjs）。
    const candidates = await page.evaluate(() => {
      const CLICKABLE = "a,button,input,textarea,select,summary,label,[role=button],[role=link],[role=tab],[role=option],[role=menuitem],[onclick]";
      const out = [];
      document.querySelectorAll("body *").forEach((n, index) => {
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.tagName)) return;
        const r = n.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const cs = getComputedStyle(n);
        if (cs.visibility === "hidden" || cs.display === "none") return;
        const field = /^(INPUT|TEXTAREA)$/.test(n.tagName);
        const text = field ? n.getAttribute("placeholder") || n.getAttribute("aria-label") || n.value || "" : n.getAttribute("aria-label") || n.innerText || "";
        if (!text.trim() || text.length > 80) return;
        out.push({ index, text: text.replace(/\s+/g, " ").trim(), clickable: n.matches(CLICKABLE) || cs.cursor === "pointer", area: r.width * r.height });
      });
      return out;
    });
    const target = pickTarget(candidates, step.click);
    if (!target) {
      const seen = [...new Set(candidates.filter((c) => c.clickable).map((c) => c.text))].slice(0, 20);
      throw new Error(`畫面上找不到「${step.click}」。能點的有：${seen.join("、") || "（沒有）"}`);
    }
    const handle = await page.evaluateHandle((i) => document.querySelectorAll("body *")[i], target.index);
    await handle.asElement().click({ timeout: 5000 });
    console.log(`點了「${target.text}」`);
  }
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
}

// 整頁長圖：在瀏覽器單張上限內就一次截；超過時（手機 2 倍圖常見）分段截，再照順序接成一張。
async function shootFullPage(page, file) {
  const { width, height, scale } = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
    scale: window.devicePixelRatio,
  }));
  const slices = fullPageSlices(height, scale);
  if (slices.length === 1) return page.screenshot({ path: file, fullPage: true });
  // Playwright 的 fullPage 就算加了 clip，也會先把整頁撐成一張超過上限的畫面；
  // 直接叫 Chrome 只渲染這一段（captureBeyondViewport），每段才真的在上限內。
  const cdp = await page.context().newCDPSession(page);
  const parts = [];
  for (const s of slices) {
    const { data } = await cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: s.y, width, height: s.height, scale },
    });
    parts.push(PNG.sync.read(Buffer.from(data, "base64")));
  }
  await cdp.detach();
  const out = new PNG({ width: parts[0].width, height: parts.reduce((sum, p) => sum + p.height, 0) });
  let row = 0;
  for (const p of parts) {
    PNG.bitblt(p, out, 0, 0, p.width, p.height, 0, row);
    row += p.height;
  }
  await writeFile(file, PNG.sync.write(out));
}
