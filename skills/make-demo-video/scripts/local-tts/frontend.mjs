// PrimeTTS 的前處理：中文字轉注音（g2pw）、英文字轉 ARPAbet（g2pEn），合成一串音素，再轉成模型吃的編號。
// 改寫自 PrimeTTS 的 scripts/frontend_bopomofo.py（Apache-2.0）。數字、日期要先寫成念法（見 reading.mjs），這裡不處理。

const ZHUYIN = Array.from({ length: 0x312a - 0x3105 }, (_, i) => String.fromCodePoint(0x3105 + i));
const ARPABET = ["AA", "AE", "AH", "AO", "AW", "AY", "B", "CH", "D", "DH", "EH", "ER", "EY", "F", "G", "HH", "IH", "IY",
  "JH", "K", "L", "M", "N", "NG", "OW", "OY", "P", "R", "S", "SH", "T", "TH", "UH", "UW", "V", "W", "Y", "Z", "ZH"];
const PUNCT = [",", ".", "?", "!", "…", "-", "'"];
// ㄭ 是空韻（是、十、日、司…）補上的韻母，排在最後，編號不能動
export const SYMBOLS = ["_blank", "_pad", "UNK", "SP", ...ZHUYIN, ...ARPABET, ...PUNCT, "ㄭ"];
const SYM2ID = new Map(SYMBOLS.map((s, i) => [s, i]));
const ZH = 0, EN = 1;

// 「ㄓㄨㄢ3」→ 音素 ["ㄓ","ㄨ","ㄢ"]、聲調 3；只有捲舌、平舌聲母的音節補上 ㄭ
function splitSyllable(syl) {
  let tone = 0;
  if (/\d$/.test(syl)) { tone = Number(syl.slice(-1)); syl = syl.slice(0, -1); }
  let units = Array.from(syl).filter((c) => SYM2ID.has(c));
  if (units.length === 1 && "ㄓㄔㄕㄖㄗㄘㄙ".includes(units[0])) units = [units[0], "ㄭ"];
  return { units, tone };
}

/** text（念法已經寫好）→ { phones, phone_ids, tone_ids, lang_ids }，跟 Python 版 text_to_ids 一樣。 */
export async function textToIds(text, { g2pw, g2pEn }) {
  const bopo = await g2pw(text);
  const chars = Array.from(text);
  const phones = [], tones = [], langs = [];
  const push = (p, t, l) => { phones.push(p); tones.push(t); langs.push(l); };
  for (let i = 0; i < chars.length; ) {
    const b = bopo[i] ?? null, ch = chars[i];
    if (b != null) {
      const { units, tone } = splitSyllable(b);
      for (const u of units) push(u, Math.min(tone, 5), ZH);
      i++;
    } else if (/[A-Za-z]/.test(ch)) {
      let j = i;
      while (j < chars.length && /[A-Za-z']/.test(chars[j])) j++;
      for (let p of g2pEn(chars.slice(i, j).join(""))) {
        p = p.trim();
        if (!p) continue;
        let stress = 0;
        if (/\d$/.test(p)) { stress = Number(p.slice(-1)); p = p.slice(0, -1); }
        if (SYM2ID.has(p)) push(p, stress, EN);
      }
      push("SP", 0, EN);
      i = j;
    } else {
      if (PUNCT.includes(ch)) push(ch, 0, ZH);
      else if (ch.trim() === "" && phones.length && phones.at(-1) !== "SP") push("SP", 0, ZH);
      i++;
    }
  }
  return { phones, phone_ids: phones.map((p) => SYM2ID.get(p) ?? SYM2ID.get("UNK")), tone_ids: tones, lang_ids: langs };
}
