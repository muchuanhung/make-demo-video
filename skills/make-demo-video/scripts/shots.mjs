// 鏡頭模板（shot）：分鏡表的每一幕挑一個模板、填內容，這裡把它展開成播放器看得懂的低階分鏡。
// 模板包好了文字效果、底色、轉場、手機怎麼捲，Claude 只要選模板、寫字、指定錨點，品質才穩。
// 也負責自動檢查（lintShots）：可讀時間、相鄰兩幕太像、畫面沒對上這句話、節奏太慢。
// 操作示範剪法的八個模板在 walkthrough.mjs（展開成 page 幕，檢查在 camera.mjs）；App 截圖的兩個在 app-shot.mjs。
import { WALK_SHOTS, expandWalk } from "./walkthrough.mjs";
import { APP_SHOTS, expandApp } from "./app-shot.mjs";

/** 分鏡表沒寫 beat、也沒有剪法（cut）可以查預設時，一拍用幾秒。 */
export const DEFAULT_BEAT = 0.4;
/** 一拍幾秒的合法值：分鏡表的 beat 與剪法 meta.json 的 defaults.beat 都照這條。 */
export const isBeat = (x) => Number.isFinite(x) && x > 0;
export const BEAT_RULE = "要是大於 0 的有限數字（一拍幾秒）";

/** 跟 player.js 一致的時間常數（秒）。改這裡要一起改播放器。 */
export const TIMING = {
  headDur: { blur: 0.16, rise: 0.22 }, // 標題一行的進場時間
  lineGap: 0.15, // 多行標題每行間隔
  copyAt: { title: 0.15, phone: 0.1, card: 0.08 }, // 字從這一幕的第幾秒開始出來
  pill: 0.15,
  kicker: 0.08,
  animDelay: { zoom: 0.18, blur: 0.12 }, // 這兩種轉場先讓前一幕走，新一幕的動畫晚一點開始
  push: 0.33, // push 轉場幾秒（player.js 的 TRANSITIONS）
  // 標題完整出現後要停多久：先 readBase 秒看到字，再每秒讀 readRate 個字（英文、數字一個詞算一個）。12 字停 2.5 秒。
  // 參考影片 9 字只停 0.56 秒，第一次看的人讀不完；市場競品是每秒 4.5 字（12 字 3.2 秒），這裡取每秒 6 字，快節奏還在。
  readBase: 0.5,
  readRate: 6,
  extraWeight: 0.5, // 小標、標籤、膠囊（stat 還有副標 sub）是輔助資訊，閱讀量算一半
  phoneSettle: 0.5, // 手機進場、轉場至少這麼久才停好（從這一幕的動畫開始算）；畫面檢查（inspect.mjs）也用
  tap: { after: 0.2, rest: 0.5 }, // 手機停在能點的 to：停好 after 秒後按下去，這一幕至少還要有 rest 秒（光圈淡掉的時間）；放不下就不點
  stat: { numAt: 0.1, count: 0.9, labelAt: 0.35, subGap: 0.2, subDur: 0.4 }, // stat：數字從 numAt 開始跳、跳 count 秒；說明那行 labelAt 進場；sub 在說明最後一行之後 subGap 秒進場、進場 subDur 秒
};

// 快節奏的節奏上限：照 TIMING 的停留時間，一般長度（6 字左右）的標題一幕約 2 秒，平均落在 1–2.5 秒。
const PACE = { max: 3.5, avg: 2.5 };

// 手機鏡頭（intro、feature、content）在這一幕的這個比例捲到 to，剩下的時間停住讓人讀那段字。
// 捲到最後才停的話，to 的字只停 0.2–0.4 秒。cta 很快捲到聯絡區（0.45），intro 有銜接上一句時另外排。
const PHONE_TO_AT = 0.5;

export const SHOTS = {
  hook: { label: "開場標語", beats: 5, kind: "title", tone: "accent", fx: "rise" },
  intro: { label: "介紹", beats: 5, kind: "phone", tone: "invert", fx: "blur", needs: ["image"] },
  card: { label: "作品卡", beats: 5, kind: "card", fx: "blur" },
  toggle: { label: "狀態切換", beats: 5, kind: "phone", fx: "rise", needs: ["image", "after"] },
  feature: { label: "功能標註", beats: 5, kind: "phone", tone: "base", fx: "blur", needs: ["image"] },
  content: { label: "內容頁", beats: 5, kind: "phone", tone: "invert", fx: "rise", layout: "left", needs: ["image"] },
  cta: { label: "號召行動", beats: 5, kind: "phone", tone: "base", fx: "rise", layout: "big", needs: ["image"] },
  outro: { label: "結尾", beats: 5, kind: "outro", tone: "accent", fx: "blur" },
  stat: { label: "數字", beats: 6, kind: "stat", tone: "invert", fx: "rise", needs: ["value"] },
  // 口述簡報：秒數跟著旁白走（loadStoryboard 先讀音檔算好 seconds、itemsAt、subs），beats 用不到
  "slide-title": { label: "標題頁", beats: 8, kind: "title", tone: "accent", fx: "rise", narrated: true },
  "slide-points": { label: "條列頁", beats: 12, kind: "points", tone: "base", fx: "rise", narrated: true, needs: ["items"] },
  // 數字、時間軸、進度環跟條列一樣，念到那幾個字時才出現（narration.mjs 的 slideCues）
  "slide-number": { label: "數字頁", beats: 12, kind: "number", tone: "base", fx: "rise", narrated: true, limited: true, mustFind: "數字", needs: ["value"] },
  "slide-timeline": { label: "時間軸頁", beats: 12, kind: "timeline", tone: "base", fx: "rise", narrated: true, limited: true, mustFind: "日期", needs: ["items"] },
  "slide-progress": { label: "進度環頁", beats: 12, kind: "ring", tone: "base", fx: "rise", narrated: true, limited: true, mustFind: "數字", needs: ["value"] },
  "slide-quote": { label: "引言頁", beats: 12, kind: "quote", tone: "base", fx: "rise", narrated: true, limited: true, needs: ["by"] },
  // 使用者自己的簡報：一頁一張圖（import-deck.mjs 從 PDF 轉出來），整頁一起出現
  "slide-image": { label: "整頁簡報", beats: 12, kind: "image", tone: "base", fx: "rise", narrated: true, needs: ["image"] },
  ...APP_SHOTS,
  ...WALK_SHOTS,
};
const PHONE_SHOTS = new Set(["intro", "toggle", "feature", "content", "cta"]);
// 這些鏡頭的字要在截圖上找得到（畫面證明這句話）；toggle 的證據是切換本身，不用對字。
const LINKED_SHOTS = new Set(["intro", "feature", "content", "cta"]);

/**
 * 拆解 stat 的數字（例如 "1,534"、"6,000+"、"96.8%"、"$1.2M"）：前綴、數值、小數位、千分位、後綴。
 * 播放器照這個格式逐格畫出跳動中的數字，最後一格一定等於原本的字。看不懂時回傳 null。
 */
export function parseStat(value) {
  const m = String(value ?? "").trim().match(/^([^\d]*?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?([^\d]*)$/);
  if (!m) return null;
  const [, prefix, int, dec = "", suffix] = m;
  return { prefix, to: Number(int.replace(/,/g, "") + (dec ? "." + dec : "")), decimals: dec.length, group: int.includes(","), suffix };
}

/**
 * 時間軸的一個節點：「週一：串接 Stripe」拆成日期「週一」與事項「串接 Stripe」；沒有冒號時整項是事項。
 * 先找全形冒號；只有半形冒號時，數字中間的（「10:30」）不算。
 */
export function timelineNode(item) {
  const text = String(item ?? "");
  const m = text.match(/^(.+?)：(.+)$/) || text.match(/^(.+?)(?:(?<!\d):|:(?!\d))(.+)$/);
  return m && m[1].trim() ? { date: m[1].trim(), text: m[2].trim() } : { date: "", text: text.trim() };
}

/**
 * 進度環的 value：「8／10」「8/10」（完成幾項／共幾項）或「80%」。回傳 0–1 的比例 ratio，
 * 和旁白會念到的數字 said（「8／10」念「完成 8 項」，不會念「8／10」）；看不懂回傳 null。
 * 超過 100% 也照算，由呼叫的人擋下。
 */
export function parseProgress(value) {
  const text = String(value ?? "").trim();
  const frac = text.match(/^(\d+(?:\.\d+)?)\s*[／/]\s*(\d+(?:\.\d+)?)$/);
  if (frac) return Number(frac[2]) > 0 ? { ratio: Number(frac[1]) / Number(frac[2]), said: frac[1] } : null;
  const pct = text.match(/^(\d+(?:\.\d+)?)\s*[%％]$/);
  return pct ? { ratio: Number(pct[1]) / 100, said: pct[1] } : null;
}

// 比對用：拿掉空白、標點、**粗體** 記號，英文轉小寫。
export const norm = (text) => String(text ?? "").replace(/\*\*/g, "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();

// 錨點跟這段字有多符合，分三級：完全相同 > 錨點包含這段字（錨點越短越好）> 這段字包含錨點（錨點越長越好，只對到片段）；0 是不符合
const TIER = 1e6;
function matchScore(anchorText, needle) {
  const hay = norm(anchorText);
  if (hay.length < 2) return 0;
  return hay === needle ? 3 * TIER : hay.includes(needle) ? 2 * TIER - hay.length : needle.includes(hay) ? TIER + hay.length : 0;
}
const tier = (score) => Math.floor(score / TIER);

/**
 * 截圖上跟最符合的那個同一級的錨點，由上往下排；超過一個就是同一段字出現好幾次。
 * 比較弱的比對（例如只對到這段字裡的一個詞）不算重複。
 */
export function anchorMatches(anchors, text) {
  const needle = norm(text);
  if (!anchors || needle.length < 2) return [];
  const scored = anchors.map((a) => ({ a, t: tier(matchScore(a.text, needle)) })).filter((x) => x.t > 0);
  const top = Math.max(0, ...scored.map((x) => x.t));
  return scored.filter((x) => x.t === top).map((x) => x.a).sort((p, q) => p.y - q.y);
}

/**
 * 在截圖的錨點裡找一段字，找不到回傳 null。比對忽略空白、標點，最符合的優先（見 matchScore），同分取最上面的。
 * 給了 below（手機開始捲的位置，0–1）而且同一段字出現好幾次時，改照位置挑（只在同一級裡）：
 * 起點以下最近的那個；都在起點上面就挑上面最近的，往回捲最少。
 */
export function findAnchor(anchors, text, { below } = {}) {
  const needle = norm(text);
  if (!anchors || needle.length < 2) return null;
  const pick = (list) => {
    let best = null;
    for (const a of list) {
      const score = matchScore(a.text, needle);
      if (!score) continue;
      if (!best || score > best.score || (score === best.score && a.y < best.a.y)) best = { score, a };
    }
    return best?.a ?? null;
  };
  const best = pick(anchors);
  if (below == null || !best) return best;
  const same = anchorMatches(anchors, text);
  if (same.length < 2) return best;
  return same.find((a) => a.y >= below) ?? same.at(-1);
}

const round = (x) => Math.round(x * 1000) / 1000;
// 截圖上的框（x、y、寬、高，CSS 像素）換成佔截圖寬高的比例 [左, 上, 右, 下]
const ratioBox = ([x, y, w, h], page) => [x / page.width, y / page.height, (x + w) / page.width, (y + h) / page.height].map((v) => Math.round(v * 10000) / 10000);
// 捲動位置往下挪一段（錨點或截圖比例都可以）：沒寫 to 時，intro 捲到哪裡。
const nudge = (p, d) => (p.a != null ? { a: round(p.a + d) } : { y: round((p.y ?? 0) + d) });
const lineCount = (text) => String(text ?? "").split("\n").length;

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g;
/** 閱讀量：中日文一個字算一個，英文、數字一個詞算一個；**粗體**記號與標點不算。 */
export function readingUnits(...texts) {
  const s = texts.flat().filter(Boolean).join(" ").replace(/\*\*/g, "");
  const cjk = (s.match(CJK) || []).length;
  const words = (s.replace(CJK, " ").match(/[A-Za-z0-9][A-Za-z0-9.,'%+$-]*/g) || []).length;
  return cjk + words;
}

/** 標題完整出現後要停多久才讀得完（秒）。 */
export function holdNeeded(units) {
  return Math.round((TIMING.readBase + units / TIMING.readRate) * 100) / 100;
}

/**
 * stat 的 value 寫在錨點的哪裡：回傳那個數字在截圖上的框（capture.mjs 記的 nums），沒有寫、或舊的錨點檔沒記位置時回傳 null。
 * 比的是截圖上真的有的字，不是分鏡表寫的 to。不管千分位、大小寫、數字和單位之間的空白；
 * 要是完整的數字：「5」不算在「50+」裡，「96」不算在「96.8%」裡。
 */
export function numberBox(anchor, value) {
  const want = parseStat(value);
  if (!want || !anchor?.nums) return null;
  const clean = (x) => String(x ?? "").replace(/(\d)[,，](?=\d{3}(?!\d))/g, "$1").toLowerCase();
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const [, pre, num, post] = clean(value).trim().match(/^([^\d]*?)(\d+(?:\.\d+)?)([^\d]*)$/);
  const loose = (x) => x.trim().split(/\s+/).map(esc).join("\\s*");
  if (!new RegExp(`(?<![\\d.])${loose(pre)}\\s*(?<![\\d.])${esc(num)}(?!\\d|\\.\\d)\\s*${loose(post)}${/[a-z]$/.test(post) ? "(?![a-z])" : ""}`).test(clean(anchor.text))) return null;
  // 同一個數字出現兩次時（「50 of 50+」），寫法一樣的優先
  const same = anchor.nums.filter((n) => clean(n.text).match(/\d+(?:\.\d+)?/)?.[0] === num);
  return (same.find((n) => clean(n.text) === clean(value).trim()) ?? same[0])?.box ?? null;
}

function defaultTransition(shot, prevShot, index) {
  if (index === 0) return "cut";
  if (prevShot === "hook") return "push";
  if (shot === "outro") return "iris";
  if (shot === "card") return prevShot === "card" ? "flash" : PHONE_SHOTS.has(prevShot) ? "zoom" : "flash";
  if (shot === "feature" || shot === "content" || shot === "cta") return "blur";
  return "cut";
}

// 標題從這一句開始算、完整出現要多久（秒）。
function textFullIn(scene, fx, transition) {
  if (!scene.heading) return null;
  const delay = TIMING.animDelay[transition] || 0;
  let at;
  if (scene.kind === "stat") {
    const t = TIMING.stat;
    const lastLine = t.labelAt + (lineCount(scene.heading) - 1) * TIMING.lineGap;
    const subDone = scene.sub ? lastLine + t.subGap + t.subDur : 0;
    return delay + Math.max(t.numAt + t.count, lastLine + (TIMING.headDur[fx] ?? 0.4), subDone);
  }
  if (scene.kind === "title" || scene.kind === "outro") at = TIMING.copyAt.title;
  else {
    at = scene.kind === "card" ? TIMING.copyAt.card : TIMING.copyAt.phone;
    if (scene.pill) at += TIMING.pill;
    if (scene.kicker) at += TIMING.kicker;
    at += 0.05;
  }
  return delay + at + (lineCount(scene.heading) - 1) * TIMING.lineGap + (TIMING.headDur[fx] ?? 0.4);
}

/**
 * 把有 shot 的分鏡表展開成低階分鏡。
 * @param board 分鏡表（scenes 裡可以混用 shot 與舊的 kind）
 * @param opts.anchorsOf (image) => 這張截圖的錨點陣列，沒有錨點檔時回傳 null
 * @param opts.defaultBeat 分鏡表沒寫 beat 時用的一拍秒數（剪法 meta.json 的 defaults.beat）
 * @returns { scenes, rows, problems, beat }：scenes 是低階分鏡（每一幕帶 row＝原本第幾句），rows 是每一句的起點與長度，beat 是實際用的一拍秒數
 */
export function expandShots(board, { anchorsOf = () => null, pageOf = () => null, defaultBeat = DEFAULT_BEAT } = {}) {
  const problems = [];
  let beat = board.beat === undefined ? defaultBeat : board.beat;
  if (!isBeat(beat)) {
    problems.push(`beat ${BEAT_RULE}，現在是 ${JSON.stringify(board.beat)}`);
    beat = defaultBeat; // 先用預設值，繼續檢查其他幕
  }
  const scenes = [];
  const lookHits = new WeakMap(); // 手機幕的 look → 錨點與截圖大小，下一幕要交棒時用
  const rows = [];
  let start = 0;
  let prevCardTone = null;
  const raw = board.scenes || [];

  raw.forEach((s, i) => {
    const where = `第 ${i + 1} 幕（${s.shot || s.kind}）`;
    if (!s.shot) {
      // 舊格式：原樣通過
      scenes.push({ ...s, row: i });
      rows.push({ start, seconds: s.seconds, shot: null, kind: s.kind, heading: s.heading || s.caption || "" });
      start = round(start + (s.seconds || 0));
      prevCardTone = null;
      return;
    }
    const def = SHOTS[s.shot];
    if (!def) {
      problems.push(`${where}：shot 只能是 ${Object.keys(SHOTS).join("、")}`);
      return;
    }
    for (const need of def.needs || []) if (!s[need]) problems.push(`${where}：少了 ${need}`);
    if (!s.heading && !def.walk) problems.push(`${where}：少了 heading（這一句腳本）`);

    const seconds = round(s.seconds ?? (s.beats ?? def.beats) * beat);
    if (def.walk) {
      // 操作示範：畫面上的字幾乎都是網頁自己的字，只有 home、dock 有 heading
      const out = expandWalk(s, { seconds, beat, prev: raw[i - 1], row: i, say: (m) => problems.push(`${where}：${m}`) });
      scenes.push(...out);
      rows.push({ start, seconds, shot: s.shot, heading: s.heading || "", image: s.image, walk: true });
      start = round(start + seconds);
      prevCardTone = null;
      return;
    }
    const prevShot = raw[i - 1]?.shot || null;
    if (def.app) {
      // App 截圖：鋪滿畫面推近，停住的時間要夠讀 to（算一半，跟手機上的字一樣掃一眼）
      if ((board.aspect ?? "16:9") !== "16:9") problems.push(`${where}：App 截圖鏡頭只做 16:9；其他比例改用手機鏡頭或作品卡`);
      for (const img of [s.image, s.after]) {
        const page = img && pageOf(img);
        if (page?.height > page?.width) problems.push(`${where}：${img} 是直的截圖，鋪滿橫式畫面只看得到一小段；手機 App 的截圖改用手機鏡頭（intro、feature、content、cta）`);
      }
      const transition = s.transition || defaultTransition(s.shot, prevShot, i);
      const anchorNotes = [];
      for (const [field, img, texts] of [["click", s.image, s.click], ["to", s.shot === "app-click" ? s.after : s.image, s.to]]) {
        for (const text of [].concat(texts ?? [])) {
          const all = anchorMatches(img && anchorsOf(img), text);
          if (all.length > 1) anchorNotes.push(`${field}「${text}」在 ${img} 有 ${all.length} 個地方符合（${all.map((a) => a.text).join("、")}），會用「${findAnchor(anchorsOf(img), text).text}」；寫完整的字指定是哪一個`);
        }
      }
      const app = expandApp(s, {
        seconds, beat, prev: raw[i - 1], row: i, transition,
        delay: i ? TIMING.animDelay[transition] || 0 : 0, cover: i && transition === "push" ? TIMING.push : 0, // 第一幕播放器一律硬切
        say: (m) => problems.push(`${where}：${m}`), note: (m) => anchorNotes.push(m),
      });
      scenes.push(...app.scenes);
      rows.push({
        start, seconds, shot: s.shot, heading: s.heading, image: s.image, linked: null, views: app.views,
        fullIn: app.fullIn, units: readingUnits(s.heading), extraUnits: 0,
        to: [].concat(s.to ?? []).join("、"), holdAt: app.holdAt, toUnits: readingUnits(s.to),
        ...(anchorNotes.length ? { anchorNotes } : {}),
      });
      start = round(start + seconds);
      prevCardTone = null;
      return;
    }
    // 換鏡頭交棒：上一幕手機停在 to，下一幕從那段字在畫面上的位置接下去（播放器量位置）。
    // stat 的數字就寫在上一幕 to 對到的字裡（「50+ data sources」→ value「50+」）時，那個數字放大成這一幕的數字（iris 從那裡展開）；
    // 對不上、或錨點檔沒記數字的位置，就照原本的轉場。
    const prevLook = scenes.at(-1)?.kind === "phone" ? scenes.at(-1).look : null;
    const prevHit = prevLook && lookHits.get(prevLook);
    const numAt = s.shot === "stat" && !s.transition && prevHit ? numberBox(prevHit.anchor, s.value) : null;
    const transition = numAt ? "iris" : s.transition || defaultTransition(s.shot, prevShot, i);
    const fx = s.textFx || def.fx;
    const layout = s.layout || def.layout || "right";
    const anchors = s.image ? anchorsOf(s.image) : null;

    // 錨點：寫了 to／from 就一定要找得到，找不到時列出截圖裡有的字，方便改。
    // below 是手機從哪裡開始捲（from，或上一句的字在這張截圖上的位置）：同一段字出現好幾次時從那裡往下找。
    // 挑不出來（沒有起點、或重複的都在起點上面）時記下來，給 lintShots 提醒。
    const anchorNotes = [];
    // to 對到的錨點（resolve 回傳的位置 → 錨點）：手機幕記下 look（錨點佔截圖的比例、捲到 to 的關鍵格時間），
    // 給算出來的畫面檢查量「停住時看不看得到這段字」（inspect.mjs）
    const hits = new WeakMap();
    const lookAt = (pos, text, img, at) => {
      const hit = pos && hits.get(pos);
      const page = pageOf(img);
      if (!hit?.box || !(page?.width > 0) || !(page?.height > 0)) return undefined;
      // 按鈕、連結的 box 是整個元素（含 padding），量字多大要用字本身的 textBox
      // 換行的字：畫面檢查用行數換算一行多高
      const look = { text, at, box: ratioBox(hit.textBox || hit.box, page), ...(hit.lines > 1 ? { lines: hit.lines } : {}) };
      lookHits.set(look, { anchor: hit, page });
      return look;
    };
    const resolve = (text, { img = s.image, list = anchors, below = null, field = "to" } = {}) => {
      if (text == null) return null;
      if (!list) {
        problems.push(`${where}：「${text}」要對到截圖 ${img} 的錨點，但沒有錨點檔（用 capture.mjs --full 重新截圖會一起產生 .json）`);
        return null;
      }
      const hit = findAnchor(list, text, { below });
      if (!hit) {
        const have = list.slice(0, 12).map((a) => a.text).join("、");
        problems.push(`${where}：在 ${img} 裡找不到「${text}」。截圖裡有：${have}`);
        return null;
      }
      const all = anchorMatches(list, text);
      if (all.length > 1) {
        const where = `${field}「${text}」在 ${img} 有 ${all.length} 個地方符合（${all.map((a) => a.y).join("、")}）`;
        if (field === "from") anchorNotes.push(`${where}，會從 ${hit.y} 開始捲；from 換一段只出現一次的字`);
        else if (below == null) anchorNotes.push(`${where}，會捲到 ${hit.y}；寫 from 指定從哪段字往下找，或換一段只出現一次的字`);
        else if (all.every((a) => a.y < below)) anchorNotes.push(`${where}，都在起點 ${below} 上面，手機會往回捲到 ${hit.y}；換一段在起點下面的字，或改 from`);
      }
      const pos = { a: hit.y };
      hits.set(pos, hit);
      return pos;
    };

    let tone = s.tone || def.tone || "base";
    if (s.shot === "card" && !s.tone) tone = prevShot === "card" && prevCardTone === "invert" ? "accent" : "invert";
    prevCardTone = s.shot === "card" ? tone : null;

    const common = {
      heading: s.heading, kicker: s.kicker, sub: s.sub, pill: s.pill, tags: s.tags, caption: s.caption,
      textFx: fx, layout, phoneScale: s.phoneScale, row: i, shot: s.shot,
    };
    for (const k of Object.keys(common)) if (common[k] === undefined) delete common[k];

    // 跨鏡頭銜接（match cut）：上一句的字如果也出現在這張截圖上，手機先停在那裡。
    const prevHeading = raw[i - 1]?.heading;
    const matchStart = s.from ? resolve(s.from, { field: "from" }) : (prevHeading && findAnchor(anchors, prevHeading) ? { a: findAnchor(anchors, prevHeading).y } : null);
    const top = { y: 0 };

    let out;
    let toAt = null;
    let tapNeeds = null; // to 能點但時間放不下時，這一幕要幾秒才會點
    if (def.narrated) {
      const extra = {};
      if (s.shot === "slide-number" && s.value != null) {
        // 數字頁：跟 stat 一樣跳動；有 before（例如「從 4 秒降到 1.2 秒」的 4 秒）時從它的數字開始跳
        const count = parseStat(s.value);
        const from = s.before == null ? null : parseStat(s.before);
        if (!count) problems.push(`${where}：value「${s.value}」看不懂，寫成數字加前後綴，例如 1.2 秒、1,534、96.8%`);
        if (s.before != null && !from) problems.push(`${where}：before「${s.before}」看不懂，寫成數字加前後綴，例如 4 秒`);
        Object.assign(extra, { value: String(s.value), before: s.before, count: count && { ...count, from: from?.to ?? 0 }, beforeAt: s.beforeAt, valueAt: s.valueAt });
      }
      if (s.shot === "slide-progress" && s.value != null) {
        const ratio = parseProgress(s.value)?.ratio;
        if (ratio == null) problems.push(`${where}：value「${s.value}」看不懂，寫成「完成幾項／共幾項」（例如 8／10）或百分比（例如 80%）`);
        else if (ratio > 1) problems.push(`${where}：value「${s.value}」要在 0% 到 100% 之間`);
        Object.assign(extra, { value: String(s.value), ratio: round(ratio ?? 0), valueAt: s.valueAt });
      }
      if (s.shot === "slide-timeline") extra.nodes = (s.items || []).map(timelineNode);
      if (s.shot === "slide-quote") extra.by = s.by;
      out = [{ kind: def.kind, seconds, tone, transition: s.transition || (i === 0 ? "cut" : "fade"), ...common, narrated: true, image: s.image, items: s.items, itemsAt: s.itemsAt, subs: s.subs, wave: s.wave, ...extra }];
      for (const k of Object.keys(out[0])) if (out[0][k] === undefined) delete out[0][k];
    } else if (s.shot === "stat") {
      const count = parseStat(s.value);
      if (s.value != null && !count) problems.push(`${where}：value「${s.value}」看不懂，寫成數字加前後綴，例如 1,534、6,000+、96.8%`);
      const from = Number(s.start ?? 0);
      out = [{ kind: "stat", seconds, tone, transition, ...common, value: String(s.value ?? ""), count: count && { ...count, from: Number.isFinite(from) ? from : 0 } }];
    } else if (s.shot === "hook") {
      out = [{ kind: "title", seconds, tone, transition, ...common, align: s.align }];
    } else if (s.shot === "outro") {
      out = [{
        kind: "outro", seconds, tone, transition, ...common, url: s.url, qr: s.qr ?? false,
        from: s.irisFrom || { x: 0.5, y: 0.7 },
      }];
    } else if (s.shot === "card") {
      out = [{ kind: "card", seconds, tone, transition, ...common, label: s.label, icon: s.icon, year: s.year, cardTone: s.cardTone, ...(s.align === "center" ? { align: "center" } : {}) }];
    } else if (s.shot === "toggle") {
      // 一句話、兩個畫面：切換前停 40%，斜切到切換後（字已經在畫面上，不重新進場）。
      // 狀態切換要讓人看到「同一個畫面變了」：不自動銜接上一句，沒寫 to 就停在頁面頂端。
      // 切換前後兩張截圖的版面可能不一樣長：各自用 from 在自己截圖上的位置當起點
      const afterList = anchorsOf(s.after);
      const afterBelow = s.from ? findAnchor(afterList, s.from)?.y ?? null : null;
      const pos = resolve(s.to, { below: s.from ? matchStart?.a : null }) || (s.from ? matchStart : null) || top;
      // 切換後找不到 to 時沿用前半的位置捲，但不記 look：那是前一張截圖的錨點
      const afterHit = s.to ? resolve(s.to, { img: s.after, list: afterList, below: afterBelow }) : null;
      const afterPos = afterHit || pos;
      const a = round(seconds * 0.4);
      // 前後兩半都停在同一個位置不捲（捲動中的字讀不清楚），斜切那一刻看起來是同一個畫面變了色。
      out = [
        { kind: "phone", seconds: a, tone: s.tone || "invert", transition, ...common, image: s.image, scroll: [{ at: 0, ...pos }, { at: 1, ...pos }], look: lookAt(pos, s.to, s.image, 0) },
        { kind: "phone", seconds: round(seconds - a), tone: s.afterTone || "base", transition: "wipe", settled: true, ...common, image: s.after, scroll: [{ at: 0, ...afterPos }, { at: 1, ...afterPos }], look: lookAt(afterHit, s.to, s.after, 0) },
      ];
      for (const half of out) if (!half.look) delete half.look;
    } else {
      const to = resolve(s.to, { below: matchStart?.a });
      let keys;
      if (s.shot === "intro") {
        const from = matchStart || top;
        const end = to || nudge(from, 0.1);
        // 有銜接上一句（from 或上一句的字在這張截圖上）：手機進場要 0.35 秒才停好，停到 35% 讓人看清楚上一句也在這裡，60% 捲到 to。
        // 沒有銜接時從頁首開始，20% 就開始捲，一半時間捲到 to。剩下的時間停住讓人讀
        keys = matchStart
          ? [{ at: 0, ...from }, { at: 0.35, ...from }, { at: 0.6, ...end }, { at: 1, ...end }]
          : [{ at: 0, ...from }, { at: 0.2, ...from }, { at: PHONE_TO_AT, ...end }, { at: 1, ...end }];
      } else if (s.shot === "feature") {
        const from = matchStart || top;
        const end = to || { y: 0.3 };
        keys = [{ at: 0, ...from }, { at: 0.15, ...from }, { at: PHONE_TO_AT, ...end }, { at: 1, ...end }];
      } else if (s.shot === "content") {
        const from = matchStart || top;
        const end = to || { y: 0.15 };
        keys = [{ at: 0, ...from }, { at: 0.1, ...from }, { at: PHONE_TO_AT, ...end }, { at: 1, ...end }];
      } else {
        // cta：很快捲到聯絡區，停住
        const from = matchStart || top;
        keys = [{ at: 0, ...from }, { at: 0.45, ...(to || from) }, { at: 1, ...(to || from) }];
      }
      // 捲到 to 的關鍵格時間：給畫面檢查（look）和停住秒數的檢查（lintShots）。錨點檔沒有 box 時 look 量不了，停住秒數照樣算
      toAt = to ? keys.find((k) => k.a === to.a)?.at ?? null : null;
      out = [{ kind: "phone", seconds, tone, transition, ...common, image: s.image, scroll: keys, phoneIn: s.shot === "cta" ? "zoomin" : undefined, look: lookAt(to, s.to, s.image, toAt) }];
      if (!out[0].phoneIn) delete out[0].phoneIn;
      // 點一下（#60 第 3 項的簡化版）：to 是連結或按鈕時，手機停好後在那段字上點一下。只演「點」，不演點了之後的畫面。
      // at 是播放器這一幕動畫的秒數（已扣掉 animDelay）
      const look = out[0].look;
      if (look && toAt != null && s.tap !== false && hits.get(to).click) {
        // 起點就是 to 時 toAt 是 0，也要等手機進場停好
        const at = round(Math.max(toAt * seconds, TIMING.phoneSettle) + TIMING.tap.after);
        const delay = TIMING.animDelay[transition] || 0, tail = TIMING.tap.after + TIMING.tap.rest + delay;
        // 點在字的右下角：觸控點跟一行字差不多高，點在正中間會把要讀的字蓋住
        if (seconds - delay - at >= TIMING.tap.rest - 1e-6) out[0].tap = { at, x: look.box[2], y: look.box[3] };
        else tapNeeds = Math.max(tail / (1 - toAt), TIMING.phoneSettle + tail);
      }
      if (!out[0].look) delete out[0].look;
    }

    // handoff 是從上一幕截圖的哪個框接（佔截圖寬高的比例，跟 look.box 一樣）：stat 是那個數字；
    // 作品卡的 zoom 往 to 衝進去、結尾的 iris 從 to 展開（沒寫 irisFrom 時）
    if (numAt) out[0].handoff = ratioBox(numAt, prevHit.page);
    else if (prevLook && (transition === "zoom" || (s.shot === "outro" && transition === "iris" && !s.irisFrom))) out[0].handoff = prevLook.box;
    scenes.push(...out);
    // 畫面有沒有對上這句話：手機鏡頭的字在截圖裡找得到，或寫了 to／from 錨點
    let linked = null;
    if (LINKED_SHOTS.has(s.shot) && anchors) linked = Boolean(s.to || s.from || findAnchor(anchors, s.heading));
    const lastKey = out.at(-1).scroll?.at(-1);
    rows.push({
      start, seconds, shot: s.shot, heading: s.heading, image: s.image, layout, tone,
      endAt: lastKey ? lastKey.a ?? lastKey.y ?? null : null,
      phone: PHONE_SHOTS.has(s.shot), linked, fullIn: textFullIn(out[0], fx, transition), narrated: def.narrated, items: s.items?.length,
      units: readingUnits(s.heading), extraUnits: readingUnits(s.kicker, s.pill, s.tags || [], s.shot === "stat" ? s.sub : null), // stat 的 sub 在說明下面、要讀完才切走，算輔助資訊；其他鏡頭的 sub 還沒算進來
      // 手機捲到 to 之後停多久，給檢查看停不停得夠讀那段字。toggle 前後兩半都停在 to、各自算，不在這裡檢查
      ...(toAt != null && toAt < 1 ? { to: s.to, toAt, toDelay: TIMING.animDelay[transition] || 0, toUnits: readingUnits(s.to) } : {}),
      ...(tapNeeds ? { tapNeeds, to: s.to } : {}),
      ...(anchorNotes.length ? { anchorNotes } : {}),
    });
    start = round(start + seconds);
  });

  return { scenes, rows, problems, beat };
}

/** 自動檢查：回傳 [{ row: 第幾句（0 起算，null＝整支影片）, message }]。 */
export function lintShots({ rows, beat }) {
  const out = [];
  const say = (row, message) => out.push({ row, message });
  const name = (i) => `第 ${i + 1} 幕`;
  let toneRun = 0;
  // 口述簡報：條列頁、標題頁、整頁簡報以外的版型，同一種最多用兩次、不連續用
  const LAYOUT_LIMIT = 2;
  const layoutCount = {};
  const limited = (r) => Boolean(SHOTS[r.shot]?.limited);
  for (const r of rows) if (limited(r)) layoutCount[r.shot] = (layoutCount[r.shot] ?? 0) + 1;
  const seenLayout = {};
  rows.forEach((r, i) => {
    for (const note of r.anchorNotes || []) say(i, `${name(i)}：${note}`);
    // 操作示範的鏡頭不套快節奏的規則（一個鏡頭最長 3.5 秒、平均 1–2.5 秒）；它的檢查在 camera.mjs。
    // 只檢查 burst 的第一刀有沒有落在拍點上：burst 從拍點開始，才跟前後幾幕的節奏一致
    // 口述簡報：一頁的長度跟著旁白走，不套快節奏的規則；只看條列不要太多
    if (r.narrated) {
      const label = SHOTS[r.shot]?.label;
      // 提醒掛在超過上限的那一頁，照幕號找得到
      if (limited(r) && (seenLayout[r.shot] = (seenLayout[r.shot] ?? 0) + 1) === LAYOUT_LIMIT + 1) {
        say(i, `${name(i)}：${label}用了 ${layoutCount[r.shot]} 次，同一種最多 ${LAYOUT_LIMIT} 次；不是數字、日期、比例、引述的頁改用條列頁`);
      }
      if (limited(r) && rows[i - 1]?.shot === r.shot) say(i, `${name(i)}：跟前一頁都是${label}，看起來像同一頁；換一種版型或合成一頁`);
      if (r.shot === "slide-quote" && r.units > 30) say(i, `${name(i)}：引言 ${r.units} 個字，最多 30 字；摘短，或改用條列頁`);
      if (r.shot === "slide-timeline") {
        if (r.items > 5) say(i, `${name(i)}：時間軸有 ${r.items} 個節點，最多 5 個；拆成兩頁`);
        else if (r.items < 2) say(i, `${name(i)}：時間軸只有 ${r.items ?? 0} 個節點，至少要 2 個才看得出先後；改用條列頁或數字頁`);
      } else if (r.items > 5) say(i, `${name(i)}：條列有 ${r.items} 項，最多 5 項；拆成兩頁`);
      return;
    }
    if (r.walk) {
      const k = r.start / beat;
      if (r.shot === "burst" && Math.abs(k - Math.round(k)) > 1e-3) {
        say(i, `${name(i)}：重拍從 ${r.start} 秒開始，不在拍點上（一拍 ${beat} 秒），跟前後幾幕的節奏對不上；前面幾幕改用 beats 而不是 seconds`);
      }
      return;
    }
    const prev = rows[i - 1];
    // 讀得完要幾秒（湊滿整拍）：字多的標題照這個停，就算超過 PACE.max 也不說太長，不然「加拍」和「太長」兩個提醒會互相打架
    let readFit = 0;
    if (r.fullIn != null) {
      // 停多久照字數算：字越多停越久；小標、標籤、副標算一半
      const left = round(r.seconds - r.fullIn);
      const units = (r.units ?? 0) + (r.extraUnits ?? 0) * TIMING.extraWeight;
      const need = holdNeeded(units);
      readFit = Math.ceil((r.fullIn + need) / beat - 1e-6) * beat;
      if (left < need - 1e-6) {
        const add = Math.max(1, Math.ceil((need - left) / beat - 1e-6));
        const what = r.extraUnits ? `${r.units} 個字加上小標、標籤、副標` : `${r.units} 個字`;
        say(i, `${name(i)}：標題完整出現後只停 ${Math.max(0, left).toFixed(2)} 秒，${what}要停 ${need.toFixed(2)} 秒才讀得完；加 ${add} 拍（beats +${add}）或刪字`);
      }
    }
    if (r.toAt != null) {
      // 手機捲到 to 之後也要停夠：那段字是證據，看的人掃一眼，跟小標一樣算一半。
      // zoom、blur 轉場時這一幕的動畫晚 toDelay 秒開始，捲到 to 也跟著晚，停住的時間要扣掉
      const share = 1 - r.toAt;
      const hold = round(r.seconds * share - r.toDelay);
      const need = holdNeeded(r.toUnits * TIMING.extraWeight);
      readFit = Math.max(readFit, Math.ceil((need + r.toDelay) / share / beat - 1e-6) * beat);
      if (hold < need - 1e-6) {
        const add = Math.max(1, Math.ceil((need - hold) / (beat * share) - 1e-6));
        say(i, `${name(i)}：手機捲到 to 之後只停 ${hold.toFixed(2)} 秒，「${r.to}」要停 ${need.toFixed(2)} 秒才看得清楚；加 ${add} 拍（beats +${add}），或 to 換成短一點的字`);
      }
    }
    if (r.holdAt != null) {
      // App 截圖：推近到 to 之後停多久。運鏡的秒數固定，加的拍數全部變成停住的時間
      const hold = round(r.seconds - r.holdAt);
      const need = holdNeeded(r.toUnits * TIMING.extraWeight);
      readFit = Math.max(readFit, Math.ceil((r.holdAt + need) / beat - 1e-6) * beat);
      if (hold < need - 1e-6) {
        const add = Math.max(1, Math.ceil((need - hold) / beat - 1e-6));
        say(i, `${name(i)}：推近到 to 之後只停 ${Math.max(0, hold).toFixed(2)} 秒，「${r.to}」要停 ${need.toFixed(2)} 秒才看得清楚；加 ${add} 拍（beats +${add}），或 to 換成短一點的字`);
      }
    }
    if (r.tapNeeds) {
      const add = Math.max(1, Math.ceil((r.tapNeeds - r.seconds) / beat - 1e-6));
      say(i, `${name(i)}：「${r.to}」是按鈕或連結，但時間不夠演點一下；加 ${add} 拍（beats +${add}）就會點，不用點就寫 "tap": false`);
    }
    // 一幕只講一件事：字太多就算停得夠久，快節奏也消化不了
    if (r.shot && r.shot !== "outro") {
      if (r.units > 16) say(i, `${name(i)}：標題 ${r.units} 個字，快節奏一眼讀不完；縮到 12 字以內，或拆成兩幕`);
      else if (r.units + r.extraUnits > 16) say(i, `${name(i)}：這一幕字太多（標題 ${r.units} 個字，小標、標籤、副標 ${r.extraUnits} 個），一幕只講一件事；刪掉小標、標籤或副標，或拆成兩幕`);
    }
    // 單頁網站用同一張長圖、捲到不同段落是正常的；捲到的位置也差不多時才算重複
    if (r.phone && prev?.phone && r.image === prev.image && r.layout === prev.layout && (r.endAt == null || prev.endAt == null || Math.abs(r.endAt - prev.endAt) < 0.08)) {
      say(i, `${name(i)}：跟前一幕用同一張截圖、同一個版面、捲到差不多的位置，看起來會一樣；用 to 捲到別的段落、換一頁截圖，或換 layout`);
    }
    if (r.shot && i >= 2 && rows[i - 1].shot === r.shot && rows[i - 2].shot === r.shot) {
      say(i, `${name(i)}：連續 3 幕都是 ${r.shot}，畫面太單調；中間換一種模板`);
    }
    if (r.linked === false) {
      say(i, `${name(i)}：手機畫面上找不到「${String(r.heading).replace(/\n/g, "")}」，畫面沒有對應這句話；用 to 指定截圖上對應的那段字`);
    }
    if (r.shot && r.shot !== "outro" && r.seconds > Math.max(PACE.max * (r.views ?? 1), readFit) + 1e-6) say(i, `${name(i)}：${r.seconds} 秒太長，快節奏的鏡頭最長 ${PACE.max * (r.views ?? 1)} 秒（字多的標題、手機上的字可以停到讀完為止）`);
    toneRun = prev && prev.tone && prev.tone === r.tone ? toneRun + 1 : 1;
    if (r.tone && toneRun > 3) say(i, `${name(i)}：連續 ${toneRun} 幕都是 ${r.tone} 底色，換一個 tone 讓節奏有起伏`);
  });
  const shots = rows.filter((r) => r.shot && !r.walk && !r.narrated);
  if (shots.length) {
    // app-click 一幕看兩張截圖，算兩個鏡頭
    const avg = shots.reduce((sum, r) => sum + r.seconds, 0) / shots.reduce((sum, r) => sum + (r.views ?? 1), 0);
    if (avg > PACE.avg) say(null, `平均一個鏡頭 ${avg.toFixed(1)} 秒，太慢；快節奏平均 1–${PACE.avg} 秒（刪字讓每幕短一點、減少拍數，或在 ① 選短一點的秒數）`);
  }
  return out;
}
