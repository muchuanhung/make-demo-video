// 中文字轉注音（台灣讀音）：g2pW 的推論，改寫自 pip 套件 g2pw 0.1.1（Apache-2.0）。
// 破音字丟給 g2pW 的 BERT 模型（ONNX）挑讀音，其他字查表；BERT 切字只靠 vocab.txt，不需要 PyTorch、transformers。
// 字一律用 code point 算位置（Array.from），跟 Python 的字串索引一致。

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const WINDOW = 32; // 破音字前後各取 16 個字給模型看（g2pW 的 config.window_size）

/**
 * assets：{ vocab: "vocab.txt 內容", polyphonic, monophonic: "字\t讀音" 每行一筆, charDict: { 字: [讀音…] } }
 * run(feeds)：跑 g2pW 的 ONNX，回傳 probs（Float32Array，筆數 × 標籤數）；由呼叫的人接 onnxruntime。
 */
export function createG2pw(assets, run) {
  const vocab = new Map();
  assets.vocab.split("\n").forEach((t, i) => t && vocab.set(t, i));
  const rows = (text) => text.trim().split("\n").map((l) => l.split("\t"));
  const poly = rows(assets.polyphonic);
  const labels = [...new Set(poly.map(([, p]) => p))].sort(byCodePoint);
  const labelIndex = new Map(labels.map((p, i) => [p, i]));
  const char2ph = new Map();
  for (const [c, p] of poly) (char2ph.get(c) ?? char2ph.set(c, []).get(c)).push(labelIndex.get(p));
  const chars = [...char2ph.keys()].sort(byCodePoint);
  const charIndex = new Map(chars.map((c, i) => [c, i]));
  const mono = new Map(rows(assets.monophonic));
  const unk = vocab.get("[UNK]");

  // BertTokenizer（do_lower_case）對一個字或一串英數字的結果
  const wordpiece = (word) => {
    const w = word.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "");
    if (!w.trim()) return [];
    const cps = Array.from(w);
    const out = [];
    for (let start = 0; start < cps.length; ) {
      let end = cps.length, cur = null;
      for (; start < end; end--) {
        const sub = (start ? "##" : "") + cps.slice(start, end).join("");
        if (vocab.has(sub)) { cur = sub; break; }
      }
      if (cur == null) return ["[UNK]"];
      out.push(cur);
      start = end;
    }
    return out;
  };

  // 切成 BERT 的 token，並記下每個字對到第幾個 token
  const tokenize = (cps) => {
    const words = [], text2word = [], word2text = [];
    for (let i = 0; i < cps.length; ) {
      if (cps[i] === " ") { text2word.push(null); i++; continue; }
      let j = i;
      while (j < cps.length && /^[a-zA-Z0-9]$/.test(cps[j])) j++;
      if (j === i) j = i + 1;
      word2text.push([i, j]);
      for (let k = i; k < j; k++) text2word.push(words.length);
      words.push(cps.slice(i, j).join(""));
      i = j;
    }
    const tokens = [], token2text = [];
    words.forEach((w, k) => {
      let [s, e] = word2text[k];
      const pieces = wordpiece(w);
      if (!pieces.length || (pieces.length === 1 && pieces[0] === "[UNK]")) { token2text.push([s, e]); tokens.push("[UNK]"); return; }
      for (const t of pieces) {
        const n = Array.from(t.startsWith("##") ? t.slice(2) : t).length;
        token2text.push([s, s + n]); s += n; tokens.push(t);
      }
    });
    token2text.forEach(([s, e], k) => { for (let p = s; p < e; p++) text2word[p] = k; });
    return { tokens, text2token: text2word };
  };

  /** 一句話每個字的注音（例如「ㄒㄧㄠ3」），不是中文字的位置是 null。 */
  return async function g2pw(sentence) {
    const cps = Array.from(sentence);
    const result = cps.map(() => null);
    const queries = [];
    cps.forEach((c, i) => {
      if (char2ph.has(c)) queries.push(i);
      else if (mono.has(c)) result[i] = mono.get(c);
      else if (assets.charDict[c]) result[i] = assets.charDict[c][0];
    });
    if (!queries.length) return result;
    const items = queries.map((q) => {
      const s = Math.max(0, q - WINDOW / 2), e = Math.min(cps.length, q + WINDOW / 2);
      const text = Array.from(cps.slice(s, e).join("").toLowerCase());
      const qid = q - s;
      const { tokens, text2token } = tokenize(text);
      const ids = ["[CLS]", ...tokens, "[SEP]"].map((t) => vocab.get(t) ?? unk);
      const allowed = new Set(char2ph.get(text[qid]));
      return { ids, mask: labels.map((_, k) => (allowed.has(k) ? 1 : 0)), char: charIndex.get(text[qid]), pos: text2token[qid] + 1 };
    });
    const n = items.length, len = Math.max(...items.map((x) => x.ids.length));
    const inputIds = new BigInt64Array(n * len), attention = new BigInt64Array(n * len);
    items.forEach((x, r) => x.ids.forEach((id, c) => { inputIds[r * len + c] = BigInt(id); attention[r * len + c] = 1n; }));
    const probs = await run({
      input_ids: { data: inputIds, dims: [n, len] },
      token_type_ids: { data: new BigInt64Array(n * len), dims: [n, len] },
      attention_mask: { data: attention, dims: [n, len] },
      phoneme_mask: { data: Float32Array.from(items.flatMap((x) => x.mask)), dims: [n, labels.length] },
      char_ids: { data: BigInt64Array.from(items.map((x) => BigInt(x.char))), dims: [n] },
      position_ids: { data: BigInt64Array.from(items.map((x) => BigInt(x.pos))), dims: [n] },
    });
    queries.forEach((q, r) => {
      let best = 0;
      for (let k = 1; k < labels.length; k++) if (probs[r * labels.length + k] > probs[r * labels.length + best]) best = k;
      result[q] = labels[best];
    });
    return result;
  };
}
