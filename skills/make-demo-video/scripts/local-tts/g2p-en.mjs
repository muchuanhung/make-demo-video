// 英文單字轉 ARPAbet 音標，改寫自 g2p_en 2.1.0（Apache-2.0）。
// 前處理一次只給一個英文字（中文句子裡夾的產品名、人名），所以照 g2p_en 的順序：
// 同形異音字（先用 g2p_en 對單字算好的表）→ CMU 字典的第一種念法 → 都查不到時用它的 GRU 模型推。

const GRAPHEMES = ["<pad>", "<unk>", "</s>", ..."abcdefghijklmnopqrstuvwxyz"];
const PHONEMES = ["<pad>", "<unk>", "<s>", "</s>", "AA0", "AA1", "AA2", "AE0", "AE1", "AE2", "AH0", "AH1", "AH2", "AO0",
  "AO1", "AO2", "AW0", "AW1", "AW2", "AY0", "AY1", "AY2", "B", "CH", "D", "DH", "EH0", "EH1", "EH2", "ER0", "ER1", "ER2",
  "EY0", "EY1", "EY2", "F", "G", "HH", "IH0", "IH1", "IH2", "IY0", "IY1", "IY2", "JH", "K", "L", "M", "N", "NG", "OW0",
  "OW1", "OW2", "OY0", "OY1", "OY2", "P", "R", "S", "SH", "T", "TH", "UH0", "UH1", "UH2", "UW", "UW0", "UW1", "UW2", "V",
  "W", "Y", "Z", "ZH"];

/**
 * assets：{ cmudict: "word PH ON ES" 每行一筆, homographs: { word: [音標…] }, weights: { 名稱: Float32Array }, shapes: { 名稱: [列, 欄] } }
 * weights 是 g2p_en 的 checkpoint20.npz 轉成 float32。
 */
export function createG2pEn(assets) {
  const cmu = new Map();
  for (const line of assets.cmudict.split("\n")) {
    const at = line.indexOf(" ");
    if (at > 0) cmu.set(line.slice(0, at), line.slice(at + 1).split(" "));
  }
  const W = assets.weights, S = assets.shapes;
  const hidden = S.enc_w_hh[1];

  // y = x·Wᵀ + b
  const linear = (x, w, b, rows) => {
    const out = new Float32Array(rows), cols = x.length;
    for (let r = 0; r < rows; r++) {
      let s = b[r];
      for (let c = 0; c < cols; c++) s += x[c] * w[r * cols + c];
      out[r] = s;
    }
    return out;
  };
  const sigmoid = (v) => 1 / (1 + Math.exp(-v));
  const gruCell = (x, h, p) => {
    const ih = linear(x, W[`${p}_w_ih`], W[`${p}_b_ih`], 3 * hidden);
    const hh = linear(h, W[`${p}_w_hh`], W[`${p}_b_hh`], 3 * hidden);
    const out = new Float32Array(hidden);
    for (let k = 0; k < hidden; k++) {
      const r = sigmoid(ih[k] + hh[k]), z = sigmoid(ih[hidden + k] + hh[hidden + k]);
      const n = Math.tanh(ih[2 * hidden + k] + r * hh[2 * hidden + k]);
      out[k] = (1 - z) * n + z * h[k];
    }
    return out;
  };
  const embed = (name, i) => W[name].subarray(i * S[name][1], (i + 1) * S[name][1]);

  const predict = (word) => {
    let h = new Float32Array(hidden);
    for (const ch of [...word, "</s>"]) h = gruCell(embed("enc_emb", Math.max(1, GRAPHEMES.indexOf(ch))), h, "enc");
    const out = [];
    let prev = 2; // <s>
    for (let i = 0; i < 20; i++) {
      h = gruCell(embed("dec_emb", prev), h, "dec");
      const logits = linear(h, W.fc_w, W.fc_b, PHONEMES.length);
      let best = 0;
      for (let k = 1; k < logits.length; k++) if (logits[k] > logits[best]) best = k;
      if (best === 3) break; // </s>
      out.push(PHONEMES[best]);
      prev = best;
    }
    return out;
  };

  // g2p_en 原本的做法（跟 Python 版逐字一樣）
  const raw = (word) => {
    const w = word.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase().replace(/[^ a-z'.,?!-]/g, "");
    if (!/[a-z]/.test(w)) return [w];
    return assets.homographs[w] ?? cmu.get(w) ?? predict(w);
  };
  const letters = (w) => [...w.toUpperCase()].flatMap((c) => LETTERS[c] ?? []);

  /**
   * 一個英文字（只有字母與撇號）的音標，例如 Stripe → ["S", "T", "R", "AY1", "P"]。
   * 比 g2p_en 多處理縮寫：全大寫 2–3 個字母（API、GPT）、或字典裡沒有的全大寫字一個字母一個字母念；
   * 大小寫混在一起又不在字典裡的（ChatGPT、GitHub）照大小寫拆開再念；中間夾著連續大寫的（iOS、macOS）字典裡有也拆開，字典的 ios 念成「伊歐斯」。
   */
  const g2pEn = (word) => {
    const lower = word.toLowerCase();
    if (/^[A-Z]$/.test(word) || /^[A-Z]{2,3}$/.test(word) || (/^[A-Z]{4,}$/.test(word) && !cmu.has(lower))) return letters(word);
    // 複數的縮寫（APIs、KPIs）：字母念完再接 s；不先處理的話下面的拆法會把最後一個字母和 s 湊成一段
    if (/^[A-Z]{2,}s$/.test(word)) return [...letters(word.slice(0, -1)), "Z"];
    if (/[a-z]/.test(word) && /[A-Z]/.test(word.slice(1)) && (!cmu.has(lower) || /[A-Z]{2}/.test(word))) {
      return word.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z']+/g).flatMap((part) => g2pEn(part));
    }
    return raw(word);
  };
  g2pEn.raw = raw;
  return g2pEn;
}

// 字母的念法（美式）
const LETTERS = {
  A: ["EY1"], B: ["B", "IY1"], C: ["S", "IY1"], D: ["D", "IY1"], E: ["IY1"], F: ["EH1", "F"], G: ["JH", "IY1"],
  H: ["EY1", "CH"], I: ["AY1"], J: ["JH", "EY1"], K: ["K", "EY1"], L: ["EH1", "L"], M: ["EH1", "M"], N: ["EH1", "N"],
  O: ["OW1"], P: ["P", "IY1"], Q: ["K", "Y", "UW1"], R: ["AA1", "R"], S: ["EH1", "S"], T: ["T", "IY1"], U: ["Y", "UW1"],
  V: ["V", "IY1"], W: ["D", "AH1", "B", "AH0", "L", "Y", "UW0"], X: ["EH1", "K", "S"], Y: ["W", "AY1"], Z: ["Z", "IY1"],
};
