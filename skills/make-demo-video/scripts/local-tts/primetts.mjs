// PrimeTTS v2（MB-iSTFT-VITS，16 kHz，Apache-2.0）的推論：前處理的編號前後插空白（add_blank），送進 ONNX 模型。
import { textToIds } from "./frontend.mjs";

export const SAMPLE_RATE = 16000;

// 每個編號前後都插 0（訓練時 add_blank=true）
const withBlanks = (ids) => {
  const out = new BigInt64Array(ids.length * 2 + 1);
  ids.forEach((v, i) => { out[i * 2 + 1] = BigInt(v); });
  return out;
};

/**
 * run(feeds)：跑 PrimeTTS 的 ONNX，回傳音訊樣本（Float32Array）；由呼叫的人接 onnxruntime。
 * 回傳 speak(text)：text 的念法要先寫好（reading.mjs）。
 */
export function createPrimeTts({ g2pw, g2pEn, run }) {
  return async function speak(text, { lengthScale = 1, noiseScale = 0.667 } = {}) {
    const ids = await textToIds(text, { g2pw, g2pEn });
    if (!ids.phone_ids.length) return new Float32Array(0);
    const n = ids.phone_ids.length * 2 + 1;
    return run({
      x: { data: withBlanks(ids.phone_ids), dims: [1, n] },
      tone: { data: withBlanks(ids.tone_ids), dims: [1, n] },
      lang: { data: withBlanks(ids.lang_ids), dims: [1, n] },
      x_lengths: { data: BigInt64Array.of(BigInt(n)), dims: [1] },
      noise_scale: { data: Float32Array.of(noiseScale), dims: [1] },
      length_scale: { data: Float32Array.of(lengthScale), dims: [1] },
    });
  };
}
