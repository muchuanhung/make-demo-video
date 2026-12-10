// 本機語音的念法：PrimeTTS 只認得中文字與英文字母，數字、符號要先寫成念法。
// 參考 PrimeTTS 的 text_norm.py，但照口述簡報的旁白重寫：它會把 96.8% 拆開、把 1,534 念成「一，五百三十四」、
// 把英文旁邊的數字整個丟掉。這裡的規則都有測試（local-tts-reading.test.mjs）。

const DIGIT_ZH = "零一二三四五六七八九";
const DIGIT_EN = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

const zhDigits = (d) => [...d].map((c) => DIGIT_ZH[c]).join("");
const enDigits = (d) => [...d].map((c) => DIGIT_EN[c]).join(" ");

// 一萬以內：一千零五、一百零五；十幾不念「一十」
function zhUnder10k(n) {
  const units = ["千", "百", "十", ""];
  const ds = String(n).padStart(4, "0");
  let out = "", zero = false;
  for (let i = 0; i < 4; i++) {
    const d = Number(ds[i]);
    if (d === 0) { if (out) zero = true; continue; }
    if (zero) { out += "零"; zero = false; }
    out += DIGIT_ZH[d] + units[i];
  }
  return out.startsWith("一十") ? out.slice(1) : out;
}

/** 整數的中文念法（到億）。 */
export function zhNumber(n) {
  if (n === 0) return "零";
  const parts = [[Math.floor(n / 1e8), "億"], [Math.floor(n / 1e4) % 1e4, "萬"], [n % 1e4, ""]];
  let out = "";
  for (const [v, unit] of parts) {
    if (!v) continue;
    if (out && v < 1000) out += "零";
    out += zhUnder10k(v) + unit;
  }
  return out.startsWith("零") ? out.slice(1) : out;
}

/** 整數的英文念法（到十億）。 */
export function enNumber(n) {
  if (n === 0) return "zero";
  const under1000 = (v) => {
    const w = [];
    if (v >= 100) { w.push(DIGIT_EN[Math.floor(v / 100)], "hundred"); v %= 100; }
    if (v >= 20) { w.push(TENS[Math.floor(v / 10)]); v %= 10; if (v) w.push(DIGIT_EN[v]); }
    else if (v >= 10) w.push(TEENS[v - 10]);
    else if (v) w.push(DIGIT_EN[v]);
    return w;
  };
  const words = [];
  for (const [size, name] of [[1e9, "billion"], [1e6, "million"], [1e3, "thousand"], [1, ""]]) {
    const v = Math.floor(n / size) % 1000;
    if (v) words.push(...under1000(v), ...(name ? [name] : []));
  }
  return words.join(" ");
}

const CJK = /\p{Script=Han}/u;
const LATIN = /[A-Za-z]/;
// 這個位置該念英文嗎：前後最近的字都是英文字母，或整句沒有中文
function englishAt(text, start, end) {
  if (!CJK.test(text)) return true;
  const near = (chars) => chars.find((c) => CJK.test(c) || LATIN.test(c));
  const left = near([...text.slice(0, start)].reverse()), right = near([...text.slice(end)]);
  return Boolean(left && right && LATIN.test(left) && LATIN.test(right));
}

// 一般的整數：0 開頭或 9 位以上一個一個念（電話、編號），其他念成數目
const readInt = (d, en) => (/^0\d/.test(d) || d.length >= 9 ? (en ? enDigits(d) : zhDigits(d)) : en ? enNumber(Number(d)) : zhNumber(Number(d)));
const readDecimal = (whole, frac, en) => (en ? `${enNumber(Number(whole))} point ${enDigits(frac)}` : `${zhNumber(Number(whole))}點${zhDigits(frac)}`);
// 後面接這些字時 2 念「二」（二月、二號、二年級），其他量詞前念「兩」（兩項、兩個、兩年、兩點、兩百）
const KEEP_ER = /^\s*(?:[月日號樓度]|年級)/;
// 範圍的連接號：3-5、3～5、3–5
const DASH = "-~～–";

/** 一段旁白 → PrimeTTS 能念的文字。 */
export function toReading(input) {
  let t = input;

  // 千分位；全形減號當成一般的減號
  t = t.replace(/\d{1,3}(?:,\d{3})+(?!\d)/g, (m) => m.replace(/,/g, "")).replace(/−/g, "-");
  // 溫度（零下）要在負數之前
  t = t.replace(/(-?)(\d+)\s*(?:°\s*C|℃)/gi, (_, neg, n) => `${neg ? "零下" : ""}${zhNumber(Number(n))}度`);
  // 負數：減號前面不是數字、字母（3-5、2026-01-05、A-1 是範圍或編號）
  t = t.replace(/(?<![\d.%％A-Za-z)\]]\s*)-(?=\d)/g, (m, o, all) => (englishAt(all, o, o + 1) ? "minus " : "負"));
  // 錢：金額後面接萬、億時單位放在「元」前面（新台幣三百萬元）
  t = t.replace(/NT\$\s*(\d+)(?:\.(\d+))?(?:\s*([萬億]))?(?:\s*元)?/g, (_, w, f, unit) => `新台幣${f ? readDecimal(w, f, false) : zhNumber(Number(w))}${unit ?? ""}元`);
  t = t.replace(/(?:US\$|USD\s*|\$)\s*(\d+)(?:\.(\d+))?(?:\s*([萬億]))?(?:\s*美?元)?/g, (m, w, f, unit, o, all) =>
    !unit && englishAt(all, o, o + m.length)
      ? `${f ? readDecimal(w, f, true) : enNumber(Number(w))} dollars`
      : `${f ? readDecimal(w, f, false) : zhNumber(Number(w))}${unit ?? ""}美元`);
  // 百分比
  t = t.replace(/(\d+)(?:\.(\d+))?\s*[%％]/g, (m, w, f, o, all) =>
    englishAt(all, o, o + m.length) ? `${f ? readDecimal(w, f, true) : enNumber(Number(w))} percent` : `百分之${f ? readDecimal(w, f, false) : zhNumber(Number(w))}`);
  // 時間（上午、下午沒寫時照 AM／PM 補）
  t = t.replace(/(上午|下午|早上|晚上|中午)?(\s*)(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*([AaPp]\.?[Mm]\.?)(?![A-Za-z]))?/g, (m, zh, sp, h, mm, ap, o, all) => {
    const min = Number(mm);
    if (englishAt(all, o, o + m.length)) return `${enNumber(Number(h))} ${min ? (min < 10 ? "oh " : "") + enNumber(min) : "o'clock"}${ap ? (/a/i.test(ap) ? " a m" : " p m") : ""}`;
    const pre = (zh ?? "") + sp + (!zh && ap ? (/a/i.test(ap) ? "上午" : "下午") : "");
    return `${pre}${Number(h) === 2 ? "兩" : zhNumber(Number(h))}點${min === 0 ? "" : min === 30 ? "半" : (min < 10 ? "零" : "") + zhNumber(min) + "分"}`;
  });
  // 日期：2026/1/5、2026-01-05、2026.01.05、2025.12（點分的只認 1900–2099 年）、12/9
  t = t.replace(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/g, (_, y, mo, d) => `${zhDigits(y)}年${zhNumber(Number(mo))}月${zhNumber(Number(d))}日`);
  t = t.replace(/(?<![\d.])((?:19|20)\d\d)\.(\d{1,2})(?:\.(\d{1,2}))?(?![\d.])/g, (m, y, mo, d) =>
    Number(mo) >= 1 && Number(mo) <= 12 ? `${zhDigits(y)}年${zhNumber(Number(mo))}月${d ? zhNumber(Number(d)) + "日" : ""}` : m);
  t = t.replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/g, (m, a, b) => {
    const mo = Number(a), d = Number(b);
    return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${zhNumber(mo)}月${zhNumber(d)}日` : `${zhNumber(d)}分之${zhNumber(mo)}`;
  });
  // 年份一個一個念：2024年、2025 年、2024-2025 年
  t = t.replace(/(\d{4})\s*[-~～–]\s*(\d{4})(?=\s*年)/g, (_, a, b) => `${zhDigits(a)}到${zhDigits(b)}`);
  t = t.replace(/(\d{4})(?=\s*年)/g, (_, y) => zhDigits(y));
  // 電話（有 0 開頭或總共 7 位以上）一組一組念；其他「3-5」是範圍，等數字念完再把連接號換成「到」
  t = t.replace(/(?<![\d.])\d+(?:-\d+)+(?![\d.])/g, (m, o, all) => {
    const groups = m.split("-");
    if (!groups.some((g) => g.startsWith("0")) && groups.join("").length < 7) return m;
    return groups.map((g) => (englishAt(all, o, o + m.length) ? enDigits(g) : zhDigits(g))).join(" ");
  });
  // B2B、P2P 念 B to B
  t = t.replace(/(?<![A-Za-z])([A-Z])2([A-Z])(?![A-Za-z])/g, "$1 to $2");
  // 版本號 1.2.3
  t = t.replace(/\d+(?:\.\d+){2,}/g, (m) => m.split(".").map((g) => zhNumber(Number(g))).join("點"));
  // 小數
  t = t.replace(/(\d+)\.(\d+)/g, (m, w, f, o, all) => readDecimal(w, f, englishAt(all, o, o + m.length)));
  // 其他整數
  t = t.replace(/\d+/g, (m, o, all) => {
    if (englishAt(all, o, o + m.length)) return readInt(m, true);
    const read = readInt(m, false);
    // 範圍的前一個數看範圍後面接什麼：2-3 天的 2 也念「兩」
    const after = all.slice(o + m.length).replace(new RegExp(`^\\s*[${DASH}]\\s*[\\d.]+`), ""), before = all.slice(0, o);
    // 開頭的「二」在量詞前改念「兩」：兩項、兩百；第二、二月、Q2 不改
    if (read.startsWith("二") && !/^二十/.test(read) && /\p{Script=Han}/u.test(after.trim()[0] ?? "") && !KEEP_ER.test(after) && !/(?:第|[A-Za-z])\s*$/.test(before)) return "兩" + read.slice(1);
    return read;
  });
  // 範圍：兩邊都念成數字後，中間的連接號念「到」（三到五、一點五到兩、十點到十二點、百分之十到百分之二十）
  t = t.replace(new RegExp(`([零一二三四五六七八九十百千萬億兩點半分])\\s*[${DASH}]\\s*(?=[零一二三四五六七八九十百千兩])`, "g"), "$1到");
  // 標點：模型只認得 , . ? ! …；頓號、分號、冒號當逗號，引號、括號拿掉
  t = t.replace(/[，、；：;:]/g, ",").replace(/。/g, ".").replace(/？/g, "?").replace(/！/g, "!");
  t = t.replace(/[「」『』（）()《》〈〉"“”]/g, "");
  return t.replace(/[ \t]+/g, " ").replace(/\s+([,.?!])/g, "$1").replace(/([,.?!])\s+/g, "$1").trim();
}
