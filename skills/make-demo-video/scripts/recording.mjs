// 錄音輸入：使用者的錄音轉成逐字稿（<out>/transcript.md），Claude 再照 cuts/narrated-slides/cut.md 的「錄音輸入」整理成 script.md。
// 有 GEMINI_API_KEY 時用 Gemini 轉（錄音會送到 Google）；沒有、或使用者不想送出去時，用逐字時間裝好的 SenseVoice 在本機轉。
// 這裡只放不碰網路、不碰檔案的部分（測試才不用打 API）；讀檔、轉檔、送出去在 transcribe.mjs。

/** 轉文字用的 Gemini 模型（聽得懂音檔的一般模型，不是 TTS 那一個）。 */
export const sttModel = (env) => env.GEMINI_STT_MODEL || "gemini-3.8-flash";
/** 錄音最長幾秒：Gemini 的音檔直接放在請求裡，太長會超過請求大小的上限。 */
export const MAX_SECONDS = 45 * 60;

/**
 * 專有名詞詞彙表：分鏡表的 glossary 加上這次另外給的（--glossary），去掉重複。
 * glossary 的格式先用 narration.mjs 的 glossaryProblems 檢查過。轉文字時提示 Gemini，整理旁白時照它校正人名、產品名的寫法。
 */
export function glossaryOf(board = {}, extra = []) {
  return [...new Set([...(board.glossary ?? []), ...extra].map((t) => t.trim()).filter(Boolean))];
}

/** 用哪一種轉：指定了就照指定（指定 Gemini 卻沒有金鑰時丟錯），沒指定時有金鑰用 Gemini、沒有用本機。 */
export function pickTranscriber(env, requested) {
  if (requested && requested !== "gemini" && requested !== "local") throw new Error(`--provider 只能是 gemini 或 local，收到「${requested}」`);
  if (requested === "gemini" && !env.GEMINI_API_KEY) {
    throw new Error("沒有 GEMINI_API_KEY：到 Google AI Studio（aistudio.google.com）的 API keys 頁申請，設成環境變數再重跑；不想把錄音送出去時改用 --provider local（在本機轉）");
  }
  return requested || (env.GEMINI_API_KEY ? "gemini" : "local");
}

export function transcribePrompt(glossary) {
  return [
    "把這段錄音逐字轉成文字。說話的人多半在報告工作進度，講中文，夾雜英文產品名與術語。",
    "- 用台灣的繁體中文；英文詞照原樣用英文寫，不要翻譯、不要音譯。",
    "- 數字寫阿拉伯數字（「4 秒」「第 48 週」）。",
    "- 加上標點；換一件事時換一段。",
    "- 照講的內容逐字寫，不要摘要、不要改寫、不要補錄音裡沒有的話；聽不清楚的地方寫（聽不清楚）。",
    "- 只輸出逐字稿本身，不要加標題或說明。",
    ...(glossary.length ? [`- 錄音裡可能出現這些人名、產品名，聽到時照這個寫法：${glossary.join("、")}`] : []),
  ].join("\n");
}

/** Gemini 轉文字的請求（只組、不送出）。音檔放在請求裡（base64）；金鑰只放在標頭。 */
export function geminiTranscribeRequest({ model, audio, mime, glossary, key }) {
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: transcribePrompt(glossary) }, { inline_data: { mime_type: mime, data: audio.toString("base64") } }] }],
      }),
    },
  };
}

/**
 * Gemini 的回應 → { text, cut }；被擋下或沒有字時丟錯，說原因。
 * 只轉了前半段就停（finishReason 不是 STOP，例如 MAX_TOKENS、SAFETY）時照樣回傳，cut 是停下的原因。
 */
export function transcriptText(json) {
  const candidate = json?.candidates?.[0];
  const text = (candidate?.content?.parts || []).map((p) => p.text || "").join("").trim();
  const reason = candidate?.finishReason;
  if (text) return { text, cut: reason && reason !== "STOP" ? reason : null };
  const why = json?.promptFeedback?.blockReason || candidate?.finishReason || "沒有回傳文字";
  throw new Error(`Gemini 沒有轉出文字（${why}）：檢查錄音有沒有人聲，或改用 --provider local 在本機轉`);
}

// Gemini 聽音檔每秒算 32 個 token。gemini-3.8-flash 輸入每百萬 token 0.75 美元（2026 年底前；2027 起 1.50），
// 官方沒有另列音檔的價格，照 2027 的價格估、寧可高估；輸出的逐字稿一秒約 5 個 token，每百萬 token 7.50 美元（2027 起）。
const AUDIO_TOKENS_PER_SECOND = 32;
const TEXT_TOKENS_PER_SECOND = 5;
export const transcribeCost = (seconds) => (seconds * AUDIO_TOKENS_PER_SECOND * 1.5 + seconds * TEXT_TOKENS_PER_SECOND * 7.5) / 1e6;

/** 秒 → 「3 分 12 秒」。 */
export const duration = (seconds) => {
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`;
};
/** 秒 → 「03:12」（本機逐字稿每段開頭的時間）。 */
const clock = (seconds) => {
  const s = Math.floor(seconds);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** --dry-run 的說明：用哪一種、多長、大約多少錢、錄音送到哪裡。 */
export function transcribeReport({ provider, model, seconds, file, glossary, keep }) {
  const lines = [`錄音：${file}（${duration(seconds)}）`];
  if (provider === "gemini") {
    lines.push(
      `轉文字：Gemini（${model}），大約 US$${transcribeCost(seconds).toFixed(3)}，費用由 GEMINI_API_KEY 的帳號付。`,
      "錄音會送到 Google；用免費額度的金鑰時，送出的內容可能被用來改進 Google 的產品。錄音有公司內部資料時，先確認公司允不允許，或改用 --provider local 在本機轉。",
    );
  } else {
    lines.push("轉文字：本機（SenseVoice），不用錢、錄音不會送出去；認出來的是簡體字，整理成旁白時轉成繁體。");
  }
  if (keep) lines.push("保留原音：把錄音切成一句一句，影片直接用這段錄音的聲音，不合成。");
  lines.push(glossary.length ? `詞彙表：${glossary.join("、")}` : "詞彙表：沒有（錄音裡有人名、產品名時，用 --glossary 給，轉得比較準）");
  return lines.join("\n");
}

/** 轉到一半停下時的說明：印在終端機，也寫在逐字稿最後。 */
// 輸出太長（MAX_TOKENS）切短有用；被擋下（SAFETY、RECITATION）時切短通常沒用，改在本機轉
export const cutNote = (cut) => `（Gemini 轉到這裡就停了：${cut}，後面的錄音沒有轉到；${cut === "MAX_TOKENS" ? "把錄音切短再轉，或改用 --provider local" : "改用 --provider local 在本機轉"}）`;

/** 寫進 transcript.md 的內容：本機轉的每段前面標時間（保留原音時再加編號），Gemini 轉的照它分段；轉到一半停下時最後標出來。 */
export function transcriptMarkdown({ file, seconds, provider, model, glossary, text, segments, cut }) {
  const body = segments ? segments.map((s) => `[${s.n ? `${s.n}｜` : ""}${clock(s.at)}] ${s.text}`).join("\n\n") : cut ? `${text}\n\n${cutNote(cut)}` : text;
  return [
    "# 逐字稿",
    "",
    `- 錄音：${file}（${duration(seconds)}）`,
    `- 轉文字：${provider === "gemini" ? `Gemini（${model}）` : "本機（SenseVoice，簡體字，整理旁白時轉繁體）"}`,
    `- 詞彙表：${glossary.length ? glossary.join("、") : "沒有"}`,
    "",
    body,
    "",
  ].join("\n");
}
