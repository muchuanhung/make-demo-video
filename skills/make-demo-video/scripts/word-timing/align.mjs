// 逐字時間：語音轉文字（SenseVoice）認出來的字與時間，對回旁白原文的每一個字。
// 認出來的字是簡體，可能有錯字、數字念成國字，所以不要求一模一樣：照編輯距離對齊，對不上的字照前後的時間內插。
// 簡體字照 words.variants（narrate.mjs 從 OpenCC 的簡繁字表查好存進去，例如「周」→「周週賙」）算跟繁體一樣。

import { CHARS_PER_SECOND, SKIP, norm } from "../said.mjs";

/** SenseVoice 給的時間是那一格（0.06 秒）的開頭，比實際開口早一點；2026-12-11 用 Azure、本機旁白量到平均早約 0.07 秒。 */
export const LEAD = 0.07;
/** 原文的字裡，跟認出來的字一模一樣的不到這個比例，就當成對不上（例如音檔跟旁白不是同一段），退回照字數估。 */
export const MIN_MATCH = 0.3;

const LETTERS = /^[a-z]+$/;

/**
 * 旁白原文切成單位：英文一個詞一個單位（照原文切，「API、SDK」是兩個詞），其他一個字一個單位，不念的字（said.mjs 的 SKIP）不算。
 * at 是單位從 norm 之後的第幾個字開始。
 */
function textUnits(narration) {
  const units = [];
  let at = 0;
  for (const m of narration.matchAll(/[A-Za-z]+|./gsu)) {
    if (SKIP.test(m[0])) continue;
    units.push({ u: m[0].toLowerCase(), at });
    at += m[0].length; // 跟 norm 之後的字串一樣用 UTF-16 長度算位置
  }
  return units;
}

/**
 * 認出來的 tokens 併成單位：英文的詞片（前面沒有空白的）接回前一個詞；空白 token 不算；中文一個字一個單位。
 * SenseVoice 的英文縮寫會一個字母一個字母認（API → " a" " p" " i"），這裡先不併，對齊時再整串對。
 */
function asrUnits(tokens, timestamps) {
  const out = [];
  tokens.forEach((raw, i) => {
    const t = raw.trim().toLowerCase();
    if (!t || SKIP.test(t)) return;
    const prev = out.at(-1);
    if (LETTERS.test(t) && !raw.startsWith(" ") && prev && LETTERS.test(prev.u)) { prev.u += t; return; }
    if (LETTERS.test(t)) out.push({ u: t, t: timestamps[i] });
    else [...t].forEach((c) => out.push({ u: c, t: timestamps[i] }));
  });
  return out;
}

// 數字常被念成（認成）國字：原文的數字對到國字的數字算半個錯，對齊才會把「48」對到「四十八」的「四」「八」
const NUMERAL = /^[零〇一二三四五六七八九十百千萬万億亿兩两點点]$/u;
const sameAs = (variants) => (x, y) => x === y || Boolean(variants?.[y]?.includes(x));
const costOf = (same) => (x, y) => (same(x, y) ? 0 : /^\p{Nd}$/u.test(x) && NUMERAL.test(y) ? 0.5 : 1);

/**
 * 編輯距離對齊。英文的詞可以一次對到好幾個單字母（縮寫被拆成字母念）：字母全對算一模一樣，三個字母以上錯一個（CLI 認成 c a i）算半個錯。
 * 回傳每個原文單位對到的認出單位（-1 是沒對到）、一模一樣的有幾個，與兩邊各有哪些單位對上了（heard、used；數字對國字也算）。
 */
function alignUnits(a, b, variants) {
  const same = sameAs(variants), cost = costOf(same);
  const n = a.length, m = b.length;
  const d = Array.from({ length: n + 1 }, (_, i) => Float64Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  const from = Array.from({ length: n + 1 }, () => new Int32Array(m + 1)); // 對角時記吃掉幾個認出單位，0 是上、-1 是左
  // a[i-1] 是英文詞時，b 往前連續幾個單字母跟它差幾個字母；不是單字母、或差太多時回傳 -1
  const spell = (i, j) => {
    const w = a[i - 1].u;
    if (!LETTERS.test(w) || w.length < 2 || j < w.length) return -1;
    let miss = 0;
    for (let k = 0; k < w.length; k++) {
      const x = b[j - w.length + k].u;
      if (x.length !== 1 || !LETTERS.test(x)) return -1;
      if (x !== w[k]) miss++;
    }
    return miss === 0 || (miss === 1 && w.length >= 3) ? miss : -1;
  };
  for (let i = 1; i <= n; i++) from[i][0] = 0;
  for (let j = 1; j <= m; j++) from[0][j] = -1;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      let best = d[i - 1][j - 1] + cost(a[i - 1].u, b[j - 1].u), how = 1;
      const miss = spell(i, j), k = a[i - 1].u.length;
      if (miss >= 0 && d[i - 1][j - k] + miss * 0.5 < best) { best = d[i - 1][j - k] + miss * 0.5; how = k; }
      if (d[i - 1][j] + 1 < best) { best = d[i - 1][j] + 1; how = 0; }
      if (d[i][j - 1] + 1 < best) { best = d[i][j - 1] + 1; how = -1; }
      d[i][j] = best;
      from[i][j] = how;
    }
  }
  const map = new Array(n).fill(-1);
  let exact = 0;
  const heard = new Array(n).fill(false), used = new Array(m).fill(false);
  for (let i = n, j = m; i > 0 || j > 0;) {
    const how = i > 0 && j > 0 ? from[i][j] : i > 0 ? 0 : -1;
    if (how > 0) {
      map[i - 1] = j - how;
      if (how > 1 ? spell(i, j) === 0 : same(a[i - 1].u, b[j - 1].u)) exact++;
      if (how > 1 || cost(a[i - 1].u, b[j - 1].u) < 1) { heard[i - 1] = true; used.fill(true, j - how, j); }
      i--; j -= how;
    } else if (how === 0) i--;
    else j--;
  }
  return { map, same: exact, heard, used };
}

/**
 * 旁白每一個字（norm 之後：拿掉空白、標點，轉小寫）是音檔的第幾秒。words 是 narrate.mjs 存的 { tokens, timestamps, variants }。
 * 對不上（原文的字一模一樣的不到 MIN_MATCH）時回傳 null，呼叫的人退回照字數估。
 */
export function charTimes(narration, words) {
  if (!words?.tokens?.length || words.tokens.length !== words.timestamps?.length) return null;
  const a = textUnits(narration), b = asrUnits(words.tokens, words.timestamps), n = norm(narration).length;
  if (!a.length || !b.length) return null;
  const { map, same } = alignUnits(a, b, words.variants);
  if (same < a.length * MIN_MATCH) return null;
  // 單位開頭的時間：對到的照認出來的；對不到的照前後對到的兩個單位按字數內插
  const known = a.map((x, i) => (map[i] >= 0 ? b[map[i]].t + LEAD : null));
  const times = new Array(n).fill(null);
  a.forEach((x, i) => { if (known[i] != null) times[x.at] = known[i]; });
  const anchors = times.flatMap((t, i) => (t == null ? [] : [i]));
  for (let i = 0; i < n; i++) {
    if (times[i] != null) continue;
    const prev = anchors.findLast((k) => k < i), next = anchors.find((k) => k > i);
    if (prev == null) times[i] = times[next];
    else if (next == null) times[i] = times[prev] + (i - prev) / CHARS_PER_SECOND; // 最後幾個字沒對到：照平常的語速往後推
    else times[i] = times[prev] + ((times[next] - times[prev]) * (i - prev)) / (next - prev);
  }
  // 時間不能倒退（對齊偶爾把字對到稍早的位置）
  for (let i = 1; i < times.length; i++) times[i] = Math.max(times[i], times[i - 1]);
  return times.map((t) => Math.round(t * 1000) / 1000);
}

const MIN_RUN = 4; // 連續幾個字對不上才算；一兩個字多半是認錯，不是字幕寫錯

/**
 * 保留原音時對照字幕（旁白原文）與錄音：extra 是字幕有、錄音裡聽不到的幾段字，missing 是錄音有講、字幕沒寫的。
 * 只看連續 MIN_RUN 個字以上的，回傳的是拿掉標點的字。
 */
export function compareSaid(narration, words) {
  const a = textUnits(narration), b = asrUnits(words.tokens, words.timestamps);
  const { heard, used } = alignUnits(a, b, words.variants);
  // 數字不算對不上：「48」念成「四十八」時多出來的「十」本來就沒有字可以對；夾在一段對不上的字中間時照樣印出來
  const number = (u) => NUMERAL.test(u) || /^\p{Nd}$/u.test(u);
  const runs = (units, ok) => {
    const out = [];
    let run = [];
    const close = () => {
      while (run.length && number(run.at(-1))) run.pop();
      if (run.filter((u) => !number(u)).length >= MIN_RUN) out.push(run.join(""));
      run = [];
    };
    units.forEach((x, k) => {
      if (ok[k]) close();
      else if (run.length || !number(x.u)) run.push(x.u);
    });
    close();
    return out;
  };
  return { extra: runs(a, heard), missing: runs(b, used) };
}

/** OpenCC 的 STCharacters.txt（「简体<Tab>繁體 繁體…」一行一字）讀成 Map：簡體字 → 可能的繁體字接成的字串。 */
export function parseVariants(text) {
  const map = new Map();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [key, values] = line.split("\t");
    if (key && values) map.set(key, values.replace(/\s+/g, ""));
  }
  return map;
}

/** 認出來的字裡，有繁體寫法的簡體字查出來（只存這一頁用到的，存進 words.variants）。 */
export function variantsFor(tokens, table) {
  const out = {};
  for (const c of new Set([...tokens.join("")])) if (table.has(c)) out[c] = table.get(c);
  return out;
}
