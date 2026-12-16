// 口述簡報的音軌：把每一頁的旁白放到它的位置、混成一條，寫成 WAV 交給 ffmpeg。
export const SAMPLE_RATE = 44100;

/** 旁白的音量倍數：沿用拿掉配樂前的 0.8，已經合成好的旁白重算時聲音大小不變。 */
export const VOICE_GAIN = 0.8;

/**
 * 每段旁白（clips：at 秒開始、取樣、取樣率）放到它的位置，線性內插換成同一個取樣率。
 * 回傳單聲道、-1…1 的取樣。
 */
export function mixNarration({ duration, clips, sampleRate = SAMPLE_RATE }) {
  const n = Math.round(duration * sampleRate);
  const out = new Float32Array(n);
  for (const c of clips) {
    const step = c.rate / sampleRate;
    const first = Math.round(c.at * sampleRate);
    const len = Math.floor((c.samples.length - 1) / step) + 1;
    for (let k = 0; k < len && first + k < n; k++) {
      const x = k * step;
      const j = Math.floor(x);
      const v = c.samples[j] + ((c.samples[j + 1] ?? c.samples[j]) - c.samples[j]) * (x - j);
      if (first + k >= 0) out[first + k] += v * VOICE_GAIN;
    }
  }
  for (let i = 0; i < n; i++) out[i] = Math.max(-1, Math.min(1, out[i]));
  return out;
}

/** 單聲道取樣 → 16 位元雙聲道 WAV。 */
export function toWav(samples, sampleRate = SAMPLE_RATE) {
  const data = Buffer.alloc(samples.length * 4);
  samples.forEach((v, i) => {
    const s = Math.round(Math.max(-1, Math.min(1, v)) * 32767);
    data.writeInt16LE(s, i * 4);
    data.writeInt16LE(s, i * 4 + 2);
  });
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
