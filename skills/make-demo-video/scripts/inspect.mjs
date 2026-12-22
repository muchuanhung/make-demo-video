// 算出來的畫面檢查：check.mjs 只看分鏡表；這裡開播放器 seek 到幾個時間點，量畫面上實際的位置。
// - 字跑出畫面、被外框切到：每一幕停住的最後一格（字都進場了），旁白頁另外看每一句字幕。
// - 手機停住時看不看得到 to 那段字：在螢幕裡放一個跟錨點一樣大的透明方塊，量它露在畫面上的比例。
// - 轉場前後的逐格總表：每個換幕取前 0.1 秒、轉場中間、轉場結束三格，排成一張圖給 Claude 和使用者看。
// 量位置的函式在瀏覽器裡跑（page.evaluate），只回傳座標；判斷寫成純函式，方便測試。
import { TIMING } from "./shots.mjs";

/** 誤差：小於這個像素數不算超出（字型在不同像素密度下排版會差一點點）。 */
const SLACK = 1.5;
/** to 那段字至少要露出這個比例，才算「看得到」（在手機沒轉角度的座標裡量，錨點只有 20–30px 高，九成約容許切掉 2–3px）。 */
export const LOOK_VISIBLE = 0.9;
/** to 那段字被畫面上的其他字蓋住超過這個比例，就提醒。 */
export const LOOK_COVERED = 0.1;
/** to 那段字在畫面上一行至少要這麼高（CSS 像素，等於 720p 畫面的像素；1080p 是同一個版面放大）。
 * 量過 24 份分鏡表：中位數 18.5px，14px 以下在 GIF 縮小後就糊成一條線。只提醒，不擋。 */
export const MIN_LINE_PX = 14;
/** 手機進場、轉場至少要這麼久才停好；到達 to 的那一格不早於這個時間（秒，從這一幕的動畫開始算）。 */
const SETTLE = TIMING.phoneSettle;

/**
 * 在瀏覽器裡跑：第 index 幕裡每一段看得到的字，量每一行的範圍（Range 的 client rects），
 * 以及會切掉它的外框（overflow 不是 visible 的祖先，到這一幕為止）與整個畫面的範圍。
 * 有 text-overflow: ellipsis 的字是刻意截斷（網址列、分頁名稱），不量。
 */
export function measureTexts(index) {
  const stage = document.getElementById("stage");
  const scene = stage.querySelectorAll(":scope > section.scene")[index];
  const box = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  const frame = box(stage.getBoundingClientRect());
  const out = [];
  if (!scene) return { frame, items: out };
  const walker = document.createTreeWalker(scene, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const e = n.parentElement;
    if (!n.textContent.trim() || !e || seen.has(e)) continue;
    if (!(e.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true)) continue;
    if (Number(getComputedStyle(e).opacity) < 0.05) continue;
    let ellipsis = false;
    const clips = [];
    for (let p = e; p && p !== stage; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.textOverflow === "ellipsis") ellipsis = true;
      if (p !== e && /hidden|clip|auto|scroll/.test(cs.overflowX + cs.overflowY) && p !== scene) clips.push(box(p.getBoundingClientRect()));
      if (p === scene) break;
    }
    if (ellipsis) continue;
    seen.add(e);
    // 這個元素自己的字（不含子元素）：一行一個範圍
    const lines = [];
    for (const c of e.childNodes) {
      if (c.nodeType !== 3 || !c.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(c);
      for (const r of range.getClientRects()) if (r.width > 0.5 && r.height > 0.5) lines.push(box(r));
    }
    if (!lines.length) continue;
    const text = [...e.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join("").replace(/\s+/g, " ").trim();
    out.push({ text: text.slice(0, 24), lines, clips });
  }
  return { frame, items: out };
}

const NAMES = { left: "左邊", right: "右邊", top: "上面", bottom: "下面" };
/** a 超出 b 的各邊像素數（沒超出是 0 以下）。 */
const overhang = (a, b) => ({ left: b.left - a.left, right: a.right - b.right, top: b.top - a.top, bottom: a.bottom - b.bottom });
const worst = (o) => Object.entries(o).filter(([, v]) => v > SLACK).sort((p, q) => q[1] - p[1]);

/**
 * measureTexts 的結果 → 提醒：字超出畫面、或被外框切到。同一幕的同一段字只提醒一次（各時間點傳同一個 seen 進來）；
 * phone 是手機幕時，建議多一句調 phoneScale。
 * @param {{ frame: object, items: { text: string, lines: object[], clips: object[] }[] }} measured
 * @param {string} where 例如「第 3 幕（feature）4.20 秒」
 * @param {Set<string>} [seen]
 */
export function textProblems({ frame, items }, where, seen = new Set(), { row = null, phone = false } = {}) {
  const out = [];
  const fix = phone ? "字太多就刪字或拆成兩幕，手機太大就調 phoneScale 或換 layout" : "字太多就刪字或拆成兩幕";
  for (const it of items) {
    const key = `${row}|${it.text}`;
    if (seen.has(key)) continue;
    let msg = null;
    for (const line of it.lines) {
      const off = worst(overhang(line, frame));
      if (off.length) {
        msg = `${where}：「${it.text}」跑出畫面${off.map(([k, v]) => `${NAMES[k]} ${Math.round(v)}px`).join("、")}；${fix}`;
        break;
      }
      for (const clip of it.clips) {
        const cut = worst(overhang(line, clip));
        if (cut.length) {
          msg = `${where}：「${it.text}」被外框切掉${cut.map(([k, v]) => `${NAMES[k]} ${Math.round(v)}px`).join("、")}；${fix}`;
          break;
        }
      }
      if (msg) break;
    }
    if (msg) {
      seen.add(key);
      out.push(msg);
    }
  }
  return out;
}

/**
 * 在瀏覽器裡跑：第 index 幕的手機螢幕裡，放一個跟錨點一樣大的透明方塊（box 是錨點佔截圖寬高的比例），
 * 量它、螢幕、畫面的範圍，以及這一幕手機外面看得到的字（可能蓋在手機上）。
 * 手機固定轉了 3.5 度，轉過的外接框會把露出比例算高：量的時候先把轉角拿掉，量完放回去、方塊拿掉。
 */
export function measureLook({ index, box: [x0, y0, x1, y1] }) {
  const stage = document.getElementById("stage");
  const scene = stage.querySelectorAll(":scope > section.scene")[index];
  const screen = scene?.querySelector(".screen");
  const img = screen?.querySelector("img");
  if (!screen || !img || !img.naturalWidth) return null;
  const sw = screen.clientWidth;
  const ih = (sw * img.naturalHeight) / img.naturalWidth;
  // 截圖在螢幕裡往上捲了多少（applyPhone 寫的 translateY）
  const ty = -(new DOMMatrixReadOnly(getComputedStyle(img).transform).m42 || 0);
  const probe = document.createElement("div");
  Object.assign(probe.style, { position: "absolute", left: x0 * sw + "px", top: y0 * ih - ty + "px", width: (x1 - x0) * sw + "px", height: (y1 - y0) * ih + "px", pointerEvents: "none" });
  screen.append(probe);
  const phone = scene.querySelector(".phone");
  const rotate = phone?.style.rotate ?? "";
  if (phone) phone.style.rotate = "0deg";
  const box = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  const look = box(probe.getBoundingClientRect());
  const screenBox = box(screen.getBoundingClientRect());
  probe.remove();
  const covers = [];
  for (const e of scene.querySelectorAll("h1, h2, .kicker, .sub, .pill, .tag, .caption")) {
    if (phone?.contains(e) || !e.textContent.trim()) continue;
    if (!(e.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true)) continue;
    covers.push(box(e.getBoundingClientRect()));
  }
  // 動態島蓋在螢幕上方，大小不跟著 phoneScale 縮
  const islandEl = phone?.querySelector(".island");
  const island = islandEl ? box(islandEl.getBoundingClientRect()) : null;
  const frame = box(stage.getBoundingClientRect());
  if (phone) phone.style.rotate = rotate;
  return { look, screen: screenBox, frame, covers, island };
}

const area = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
const meet = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });

/**
 * measureLook 的結果 → 提醒：to 那段字露出太少（藏在網頁左右兩邊、捲過頭、還沒捲到、手機超出畫面），或被畫面上的字蓋住。
 * box 是錨點佔截圖寬高的比例：x 超出 0–1 就是網頁上藏在左右兩邊的字，截圖裡本來就看不到。
 * @param {{ look: object, screen: object, frame: object, covers: object[], island?: object | null } | null} m
 * lines 是 to 那段字在截圖上排成幾行（capture.mjs 量的），用來算一行多高。
 * @param {{ text: string, where: string, box?: number[], lines?: number }} info
 */
export function lookProblems(m, { text, where, box = [0, 0, 1, 1], lines = 1 }) {
  if (!m) return [];
  const whole = area(m.look);
  if (!whole) return [];
  const shown = meet(meet(m.look, m.screen), m.frame);
  const ratio = area(shown) / whole;
  if (ratio < LOOK_VISIBLE) {
    const pct = Math.round(ratio * 100);
    let why;
    if (box[0] < 0 || box[2] > 1) why = "這段字在網頁左右兩邊的畫面外（輪播、收起來的選單這類藏起來的字），截圖裡看不到；to 換一段看得到的字";
    else if (m.look.top < m.screen.top - SLACK) why = "字在手機螢幕上方（捲過頭了）；to 換成這段字下面一點的字";
    else if (m.look.bottom > m.screen.bottom + SLACK) why = "字在手機螢幕下方（還沒捲到）；to 換成這段字上面一點的字";
    else {
      // 字在螢幕裡，但手機本身超出畫面
      const off = worst(overhang(m.look, m.frame)).map(([k]) => NAMES[k]).join("、");
      why = `手機超出畫面${off ? off : ""}，字在畫面外；調小 phoneScale 或換 layout`;
    }
    return [`${where}：手機停住時 to「${text}」只露出 ${pct}%，${why}`];
  }
  const covered = Math.max(0, ...m.covers.map((c) => area(meet(shown, c)) / whole));
  if (covered > LOOK_COVERED) return [`${where}：手機停住時 to「${text}」有 ${Math.round(covered * 100)}% 被畫面上的字蓋住；換 layout，或 to 改成同一區塊裡沒被蓋住的字`];
  const underIsland = m.island ? area(meet(shown, m.island)) / whole : 0;
  if (underIsland > LOOK_COVERED) return [`${where}：手機停住時 to「${text}」有 ${Math.round(underIsland * 100)}% 被手機的動態島蓋住；調大 phoneScale 或換 layout`];
  // 看得到但太小：截圖縮進手機螢幕後，網頁上的內文常常只剩 10px 上下
  const line = (m.look.bottom - m.look.top) / Math.max(1, lines);
  if (line < MIN_LINE_PX - 1e-6) return [`${where}：手機停住時 to「${text}」在畫面上一行只有 ${Math.floor(line)}px 高，看不清楚；layout 改 big 推近、調大 phoneScale，或 to 換成大一點的字`];
  return [];
}

/**
 * 要檢查哪幾個時間點：每一幕停住的最後一格（結束前 0.05 秒），旁白頁再加每一句字幕的中間。
 * 手機幕有 look（to 的錨點）時，在到達 to 的那一格和最後一格各量一次。到達的時間照播放器的算法：
 * 這一幕的動畫晚 delay 秒開始（zoom、blur 轉場），捲動進度是（經過的秒數 − delay）÷ 這一幕的秒數；
 * 再至少等轉場和手機進場停好（SETTLE），不然量到的是還在滑進來的手機。
 * @param {{ start: number, dur: number, delay?: number, trDur?: number }[]} timeline 播放器的 window.timeline
 * @param {object[]} scenes 展開後的分鏡（loadStoryboard 的 board.scenes）
 */
export function inspectTimes(timeline, scenes) {
  const out = [];
  timeline.forEach((s, index) => {
    const scene = scenes[index] || {};
    const end = s.start + Math.max(0, s.dur - 0.05);
    out.push({ index, t: end, texts: true });
    for (const sub of scene.subs || []) {
      const t = s.start + (sub.at + sub.end) / 2;
      if (t < end - 0.05) out.push({ index, t, texts: true });
    }
    if (scene.look) {
      const delay = s.delay || 0;
      const at = s.start + delay + Math.max(scene.look.at * s.dur, s.trDur || 0, SETTLE);
      if (at < end - 0.01) out.push({ index, t: at, look: true });
      out.push({ index, t: end, look: true });
    }
  });
  return out.sort((a, b) => a.t - b.t || a.index - b.index);
}

/**
 * 轉場總表要截哪幾格：每個換幕（第 2 幕起）取前一幕最後 0.1 秒、轉場中間、轉場停好之後。
 * 「後」要等轉場、這一幕晚開始的 delay、手機與字進場都結束（SETTLE），不然 blur 這種轉場截到的是還沒進場的空白畫面；不超過這一幕的結尾。
 * @param {{ start: number, dur: number, tr: string, trDur: number, delay?: number }[]} timeline
 * @param {number} total 影片總秒數
 */
export function transitionTimes(timeline, total) {
  const clampT = (t) => Math.max(0, Math.min(total - 0.001, t));
  return timeline.slice(1).map((s, k) => ({
    index: k + 1,
    tr: s.tr,
    times: [s.start - 0.1, s.start + (s.trDur || 0) / 2, s.start + Math.min((s.delay || 0) + Math.max(s.trDur || 0, SETTLE), s.dur - 0.05)].map(clampT),
  }));
}

/** 幕的稱呼：第幾句（分鏡表裡的第幾幕）＋ 鏡頭模板，再加秒數。 */
export function whereOf(scene, index, t) {
  const row = scene?.row ?? index;
  return `第 ${row + 1} 幕（${scene?.shot || scene?.kind || "?"}）${t.toFixed(2)} 秒`;
}

/**
 * 在已經載好播放器的分頁上跑所有畫面檢查，回傳 [{ row, message }]（跟 board.warnings 同格式）。
 * 會 seek 到各個時間點；跑完分頁停在最後一個時間點，要截圖的人自己再 seek。
 * @param {import("playwright-core").Page} page
 * @param {{ scenes: object[] }} board
 */
export async function inspectPage(page, board) {
  const timeline = await page.evaluate(() => window.timeline);
  const warnings = [];
  const seen = new Set();
  const lookSeen = new Set();
  for (const p of inspectTimes(timeline, board.scenes)) {
    const scene = board.scenes[p.index];
    const where = whereOf(scene, p.index, p.t);
    await page.evaluate((x) => window.seek(x), p.t);
    const row = scene?.row ?? null;
    if (p.texts) for (const message of textProblems(await page.evaluate(measureTexts, p.index), where, seen, { row, phone: scene?.kind === "phone" })) warnings.push({ row, message });
    // toggle 的兩個半幕是同一幕（同一個 row）：同一幕只提醒一次
    if (p.look && !lookSeen.has(row)) {
      const found = lookProblems(await page.evaluate(measureLook, { index: p.index, box: scene.look.box }), { text: scene.look.text, where, box: scene.look.box, lines: scene.look.lines });
      if (found.length) lookSeen.add(row);
      for (const message of found) warnings.push({ row, message });
    }
  }
  return warnings;
}

/**
 * 轉場總表：每個換幕一列三格（前、中、後），左邊標幕號和轉場，存成 file（PNG）。
 * 用 page 現在的像素密度截小圖，再用同一個瀏覽器開一頁排版截成一張。
 * @param {import("playwright-core").Page} page 已經載好播放器
 * @param {{ scenes: object[], duration: number, width: number, height: number }} board
 * @param {string} file
 */
export async function transitionSheet(page, board, file) {
  const timeline = await page.evaluate(() => window.timeline);
  const list = transitionTimes(timeline, board.duration);
  if (!list.length) return 0;
  const rows = [];
  for (const item of list) {
    const shots = [];
    for (const t of item.times) {
      await page.evaluate((x) => window.seek(x), t);
      shots.push({ t, src: "data:image/jpeg;base64," + (await page.screenshot({ type: "jpeg", quality: 70 })).toString("base64") });
    }
    const prev = board.scenes[item.index - 1], next = board.scenes[item.index];
    const from = (prev?.row ?? item.index - 1) + 1, to = (next?.row ?? item.index) + 1;
    // toggle 的兩個半幕是同一幕：寫成「第 N 幕（切換）」
    rows.push({ label: from === to ? `${from} 幕（切換）` : `${from} → ${to} 幕`, tr: item.tr, shots });
  }
  const w = board.width > board.height ? 320 : 180;
  const h = Math.round((w * board.height) / board.width);
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:16px;background:#111;color:#eee;font:600 14px/1.3 system-ui,sans-serif}
.r{display:flex;gap:8px;align-items:center;margin-bottom:10px}.l{width:128px;flex:none}.l small{display:block;color:#999;font-weight:400}
figure{margin:0}img{display:block;width:${w}px;height:${h}px;border-radius:4px}figcaption{color:#999;font-weight:400;font-size:12px;margin-top:2px}
</style>${rows.map((r) => `<div class="r"><div class="l">第 ${esc(r.label)}<small>${esc(r.tr)}</small></div>${r.shots.map((s, i) => `<figure><img src="${s.src}"><figcaption>${["前", "中", "後"][i]} ${s.t.toFixed(2)}s</figcaption></figure>`).join("")}</div>`).join("")}`;
  const sheet = await page.context().browser().newPage({ viewport: { width: 128 + 3 * (w + 8) + 40, height: 200 }, deviceScaleFactor: 1 });
  try {
    await sheet.setContent(html);
    await sheet.screenshot({ path: file, fullPage: true });
  } finally {
    await sheet.close();
  }
  return list.length;
}
