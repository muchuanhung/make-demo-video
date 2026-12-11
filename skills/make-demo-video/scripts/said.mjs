// 旁白「念的字」怎麼算：空白、標點、符號不算。字幕、條列的位置與逐字時間（word-timing/align.mjs）都照這份算，字數才對得上。
export const SKIP = /[\s\p{P}\p{S}]/u;
/** 拿掉不念的字、轉小寫；旁白裡第幾個字都是指這個字串的第幾個字。 */
export const norm = (text) => [...text].filter((c) => !SKIP.test(c)).join("").toLowerCase();
/** 還沒合成、或逐字時間最後幾個字沒對到時估時間用：試聽時量到每秒約 6 個中文字。 */
export const CHARS_PER_SECOND = 6;
