// tts.mjs 的測試：不打任何 API，fetch 與等待都用假的。
import { test } from "node:test";
import assert from "node:assert/strict";

import { cacheKey, estimate, geminiAudio, geminiRequest, pickVoice, readWav, retryAfter, stripProvenance, synthesize, wav } from "./tts.mjs";

const GEMINI = pickVoice({ GEMINI_API_KEY: "g" });

test("選聲音：要有 GEMINI_API_KEY；聲音、模型、語氣可以用環境變數換", () => {
  assert.deepEqual(GEMINI, {
    provider: "gemini",
    model: "gemini-3.8-flash-tts",
    voice: "Kore",
    style: "natural and conversational, like giving a weekly progress update to colleagues",
  });
  assert.throws(() => pickVoice({}), /GEMINI_API_KEY[\s\S]*AI Studio/);
  const custom = pickVoice({ GEMINI_API_KEY: "g", GEMINI_TTS_MODEL: "m", GEMINI_VOICE: "Puck", GEMINI_STYLE: "" });
  assert.deepEqual([custom.model, custom.voice, custom.style], ["m", "Puck", ""]);
});

test("快取鍵：文字、聲音、語氣任何一個變了就不同，同樣的輸入永遠一樣", () => {
  const a = cacheKey(GEMINI, "你好");
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(cacheKey(GEMINI, "你好"), a);
  assert.notEqual(cacheKey(GEMINI, "你好。"), a);
  assert.notEqual(cacheKey({ ...GEMINI, voice: "Puck" }, "你好"), a);
  assert.notEqual(cacheKey({ ...GEMINI, style: "calm" }, "你好"), a);
});

test("Gemini 請求：要念的字原封不動，語氣放 speech_metadata.style，金鑰只在標頭", () => {
  const { url, init } = geminiRequest(GEMINI, "本週完成三件事。", "secret");
  assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent");
  assert.equal(init.headers["x-goog-api-key"], "secret");
  assert.ok(!url.includes("secret"));
  const body = JSON.parse(init.body);
  assert.deepEqual(body.contents[0].parts[0], { text: "本週完成三件事。", speech_metadata: { style: GEMINI.style } });
  assert.deepEqual(body.generationConfig.responseModalities, ["AUDIO"]);
  assert.equal(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.deepEqual(JSON.parse(geminiRequest({ ...GEMINI, style: "" }, "嗨", "k").init.body).contents[0].parts[0], { text: "嗨" });
});

const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
function c2pa() {
  const inner = Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from("jumbxxxx")]);
  const box = Buffer.concat([Buffer.from([0, 0, 0, 8 + 6 + inner.length]), Buffer.from("jumb"), Buffer.from("c2pa.."), inner]);
  const head = Buffer.alloc(8);
  head.write("C2PA", 0, "ascii");
  head.writeUInt32LE(box.length, 4);
  return Buffer.concat([head, box]);
}

test("切掉 Gemini PCM 結尾的 C2PA 內容憑證；PCM 裡碰巧出現的 jumb 不切", () => {
  assert.deepEqual(stripProvenance(Buffer.concat([pcm, c2pa()])), pcm);
  assert.deepEqual(stripProvenance(pcm), pcm);
  const fake = Buffer.concat([pcm, Buffer.from([0, 0, 0, 99]), Buffer.from("jumb"), pcm]);
  assert.deepEqual(stripProvenance(fake), fake);
});

test("Gemini 回應 → WAV：取樣率照 mimeType、切掉憑證；沒有音訊時說原因", () => {
  const out = geminiAudio({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: Buffer.concat([pcm, c2pa()]).toString("base64") } }] } }],
  });
  assert.equal(out.toString("ascii", 0, 4), "RIFF");
  assert.equal(out.length, 44 + pcm.length);
  assert.deepEqual(readWav(out), { rate: 24000, channels: 1, samples: Float32Array.from([1, 2, 3, 4].map((v) => v / 32768)), seconds: 4 / 24000 });
  assert.throws(() => geminiAudio({ candidates: [{ finishReason: "SAFETY" }] }), /沒有音訊（SAFETY）/);
});

test("429 要等多久：有 retryDelay 照它，沒有就 10、20、40 秒；其他錯誤不重試", () => {
  const body = { error: { code: 429, details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "17s" }] } };
  assert.equal(retryAfter(429, body, 0), 17);
  assert.equal(retryAfter(429, { error: { code: 429 } }, 0), 10);
  assert.equal(retryAfter(429, null, 2), 40);
  assert.equal(retryAfter(429, null, 3), null, "最多重試 3 次");
  assert.equal(retryAfter(400, null, 0), null);
  assert.equal(retryAfter(503, null, 0), 10, "伺服器忙也重試");
});

test("合成：429 等一下再試，成功就回傳 WAV；一直失敗時錯誤訊息帶 HTTP 狀態，不帶金鑰", async () => {
  const ok = { candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: pcm.toString("base64") } }] } }] };
  const replies = [
    { status: 429, body: { error: { code: 429, message: "quota", details: [{ retryDelay: "3s" }] } } },
    { status: 200, body: ok },
  ];
  const waits = [];
  const fake = async () => {
    const r = replies.shift();
    return { ok: r.status === 200, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
  };
  const out = await synthesize(GEMINI, "你好", { env: { GEMINI_API_KEY: "secret" }, fetch: fake, sleep: async (s) => waits.push(s) });
  assert.equal(out.length, 44 + pcm.length);
  assert.deepEqual(waits, [3]);

  const always = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: "API key not valid" } }), text: async () => '{"error":{"message":"API key not valid"}}' });
  await assert.rejects(
    synthesize(GEMINI, "你好", { env: { GEMINI_API_KEY: "secret" }, fetch: always, sleep: async () => {} }),
    (err) => /HTTP 400/.test(err.message) && /API key not valid/.test(err.message) && !err.message.includes("secret"),
  );
});

test("合成：429 要等超過 60 秒（今天的額度用完了）就不等，直接說大約多久後恢復、可以怎麼做", async () => {
  const waits = [];
  const daily = async () => ({
    ok: false, status: 429,
    json: async () => ({}),
    text: async () => JSON.stringify({ error: { code: 429, message: "You exceeded your current quota", details: [{ retryDelay: "6324s" }] } }),
  });
  await assert.rejects(
    synthesize(GEMINI, "你好", { env: { GEMINI_API_KEY: "k" }, fetch: daily, sleep: async (s) => waits.push(s) }),
    (err) => /額度用完/.test(err.message) && /約 106 分鐘/.test(err.message) && /綁帳單/.test(err.message),
  );
  assert.deepEqual(waits, [], "沒有乾等");
});

test("費用估算：Gemini 照音訊秒數（每秒 25 token、每百萬 token 9 美元）", () => {
  const e = estimate(GEMINI, ["一二三四五六", "七八九十一二"]);
  assert.equal(e.chars, 12);
  assert.equal(e.seconds, 2, "每秒約 6 字");
  assert.equal(e.usd, (2 * 25 * 9) / 1e6);
  assert.equal(estimate(GEMINI, ["Hello 世界"]).chars, 7, "空白不算");
});

test("wav() 與 readWav() 來回一致；readWav 認得 44 位元組以外的檔頭（略過其他區塊）", () => {
  const w = wav(pcm, 16000);
  assert.equal(readWav(w).rate, 16000);
  const extra = Buffer.concat([w.subarray(0, 36), Buffer.from("LIST"), Buffer.from([4, 0, 0, 0]), Buffer.from("abcd"), w.subarray(36)]);
  extra.writeUInt32LE(extra.length - 8, 4);
  assert.deepEqual(readWav(extra).samples, readWav(w).samples);
});
