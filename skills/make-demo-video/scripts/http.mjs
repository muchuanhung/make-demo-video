// 呼叫雲端 API 的共用部分：旁白合成（tts.mjs）與錄音轉文字（transcribe.mjs）都經過這裡，遇到 429、5xx 等一下再試。

const BACKOFF = [10, 20, 40];
const MAX_WAIT = 60; // 秒：要等更久就不重試，直接說明
/**
 * 第 attempt 次失敗後要等幾秒再試；不該重試時回傳 null。
 * 429（免費額度每分鐘只能呼叫幾次）與 5xx 才重試；回應有 RetryInfo 的 retryDelay 就照它。
 */
export function retryAfter(status, body, attempt) {
  if (attempt >= BACKOFF.length || !(status === 429 || status >= 500)) return null;
  const delay = body?.error?.details?.find((d) => d?.retryDelay)?.retryDelay;
  const seconds = Number.parseFloat(delay);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : BACKOFF[attempt];
}

export const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));

/**
 * 送出請求，回傳成功的回應；429、5xx 照 retryAfter 等一下再試（最多 3 次），要等太久或其他錯誤時丟錯說明。
 * provider 是 tts.mjs 的 PROVIDERS id，name 是給人看的名字，what 是錯誤訊息裡做的事（「語音合成」「轉文字」）。
 */
export async function request(url, init, { provider, name, what, fetch = globalThis.fetch, sleep = wait, log = () => {}, timeout = 120_000 }) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
    if (res.ok) return res;
    const raw = await res.text();
    let body = null;
    try { body = JSON.parse(raw); } catch {}
    // Azure 的 429 把要等幾秒放在 Retry-After 標頭
    const header = Number.parseFloat(res.headers?.get?.("retry-after") ?? "");
    const delay = Number.isFinite(header) && header > 0 && attempt < BACKOFF.length ? Math.ceil(header) : retryAfter(res.status, body, attempt);
    if (delay == null) throw new Error(`${name} ${what}失敗：HTTP ${res.status}：${String(body?.error?.message ?? body?.message ?? raw).slice(0, 300)}`);
    // 要等超過一分鐘通常是今天的額度用完了（Gemini 免費額度太平洋時間午夜重置），不要讓人對著終端機乾等
    if (delay > MAX_WAIT) {
      const fix = provider === "gemini" ? "到 Google AI Studio 綁帳單改用付費額度" : `到 ${name} 的後台看額度與方案`;
      throw new Error(`${name} 的額度用完了（HTTP ${res.status}），要等約 ${Math.ceil(delay / 60)} 分鐘才會恢復。可以晚點再跑，或${fix}。`);
    }
    log(`${name} 回 HTTP ${res.status}，${delay} 秒後重試（第 ${attempt + 1} 次）`);
    await sleep(delay);
  }
}
