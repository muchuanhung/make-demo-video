// tts.mjs 的測試：不打任何 API，fetch 與等待都用假的。
import { test } from "node:test";
import assert from "node:assert/strict";

import { PROVIDERS, VOICES, cacheKey, ttsRequest, estimate, geminiAudio, geminiRequest, pickVoice, readWav, retryAfter, stripProvenance, synthesize, wav } from "./tts.mjs";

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

test("選聲音：分鏡表的 voice 優先於環境變數 GEMINI_VOICE；面板給的選項是 Kore 女聲與 Achird 男聲", () => {
  assert.deepEqual(VOICES.map((v) => [v.id, v.label]), [["Kore", "Kore 女聲"], ["Achird", "Achird 男聲"]]);
  assert.equal(pickVoice({ GEMINI_API_KEY: "g" }, { voice: "Achird" }).voice, "Achird");
  assert.equal(pickVoice({ GEMINI_API_KEY: "g", GEMINI_VOICE: "Puck" }, { voice: "Achird" }).voice, "Achird");
  assert.equal(pickVoice({ GEMINI_API_KEY: "g", GEMINI_VOICE: "Puck" }, {}).voice, "Puck");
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

const AZURE_ENV = { AZURE_SPEECH_KEY: "az-secret", AZURE_SPEECH_REGION: "eastasia" };
const FISH_ENV = { FISH_API_KEY: "fish-secret", FISH_VOICE: "my-voice-id" };

test("供應商：預設 Gemini；分鏡表的 tts 可以換成 Azure 或 Fish Audio，各自要自己的金鑰", () => {
  assert.deepEqual(Object.keys(PROVIDERS), ["gemini", "azure", "fish", "local"]);
  assert.deepEqual(PROVIDERS.azure.voices.map((v) => [v.id, v.label]), [["zh-TW-HsiaoChenNeural", "HsiaoChen 女聲"], ["zh-TW-YunJheNeural", "YunJhe 男聲"]]);
  const az = pickVoice(AZURE_ENV, { tts: "azure" });
  assert.deepEqual([az.provider, az.voice, az.style], ["azure", "zh-TW-HsiaoChenNeural", ""]);
  assert.equal(pickVoice(AZURE_ENV, { tts: "azure", voice: "zh-TW-YunJheNeural" }).voice, "zh-TW-YunJheNeural");
  assert.throws(() => pickVoice({ AZURE_SPEECH_KEY: "k" }, { tts: "azure" }), /AZURE_SPEECH_REGION/);
  const fish = pickVoice(FISH_ENV, { tts: "fish" });
  assert.deepEqual([fish.provider, fish.voice, fish.model], ["fish", "my-voice-id", "s2-pro"]);
  assert.throws(() => pickVoice({ FISH_API_KEY: "k" }, { tts: "fish" }), /FISH_VOICE/);
  assert.throws(() => pickVoice({}, { tts: "fish" }), /FISH_API_KEY/);
  assert.notEqual(cacheKey(az, "你好"), cacheKey(pickVoice({ GEMINI_API_KEY: "g" }), "你好"), "換供應商就要重新合成");
});

test("Azure 請求：SSML 包住要念的字（跳脫特殊字元），要 16-bit PCM 的 WAV，金鑰只在標頭", () => {
  const v = pickVoice(AZURE_ENV, { tts: "azure" });
  const { url, init } = ttsRequest(v, "A&B <好>", AZURE_ENV);
  assert.equal(url, "https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1");
  assert.equal(init.headers["Ocp-Apim-Subscription-Key"], "az-secret");
  assert.equal(init.headers["X-Microsoft-OutputFormat"], "riff-24khz-16bit-mono-pcm");
  assert.match(init.body, /xml:lang="zh-TW"/);
  assert.match(init.body, /<voice name="zh-TW-HsiaoChenNeural">A&amp;B &lt;好&gt;<\/voice>/);
  assert.ok(!url.includes("secret") && !init.body.includes("secret"));
});

test("Fish Audio 請求：用 FISH_VOICE 的聲音模型、要 24kHz PCM，金鑰只在標頭", () => {
  const v = pickVoice(FISH_ENV, { tts: "fish" });
  const { url, init } = ttsRequest(v, "你好", FISH_ENV);
  assert.equal(url, "https://api.fish.audio/v1/tts");
  assert.equal(init.headers.Authorization, "Bearer fish-secret");
  assert.equal(init.headers.model, "s2-pro");
  assert.deepEqual(JSON.parse(init.body), { text: "你好", reference_id: "my-voice-id", format: "pcm", sample_rate: 24000 });
});

test("合成：Azure 回 WAV 照原樣、Fish Audio 回 PCM 包成 WAV；失敗訊息帶供應商名字、不帶金鑰", async () => {
  const reply = (body) => async () => ({ ok: true, status: 200, arrayBuffer: async () => body, json: async () => ({}), text: async () => "" });
  const az = pickVoice(AZURE_ENV, { tts: "azure" });
  assert.deepEqual(await synthesize(az, "你好", { env: AZURE_ENV, fetch: reply(wav(pcm, 24000)) }), wav(pcm, 24000));
  const fish = pickVoice(FISH_ENV, { tts: "fish" });
  assert.deepEqual(await synthesize(fish, "你好", { env: FISH_ENV, fetch: reply(pcm) }), wav(pcm, 24000));
  const denied = async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => "Unauthorized", headers: new Map() });
  await assert.rejects(
    synthesize(az, "你好", { env: AZURE_ENV, fetch: denied, sleep: async () => {} }),
    (err) => /Azure 語音合成失敗：HTTP 401/.test(err.message) && !err.message.includes("secret"),
  );
});

test("費用估算：Azure 照字數（每百萬字 15 美元）、Fish Audio 照 UTF-8 bytes（每百萬 bytes 15 美元），只當參考", () => {
  const az = estimate({ provider: "azure" }, ["一二三四五六"]);
  assert.equal(az.usd, (6 * 15) / 1e6);
  const fish = estimate({ provider: "fish" }, ["一二三四五六"]);
  assert.equal(fish.usd, (18 * 15) / 1e6, "中文一字 3 bytes");
});

test("本機語音：沒有金鑰、分鏡表也沒寫 tts 時用本機；還沒安裝時說要下載多少、怎麼裝；不用錢", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(`${tmpdir()}/local-tts-`);
  const env = { MDV_LOCAL_TTS_DIR: dir };
  assert.throws(() => pickVoice(env, {}), /本機語音還沒裝：第一次要下載約 \d+ MB.*裝好後佔約 \d+ MB[\s\S]*問過使用者後跑 node scripts\/local-tts\.mjs --install/);
  assert.throws(() => pickVoice(env, { tts: "local" }), /local-tts\.mjs --install/);
  assert.equal(pickVoice({ GEMINI_API_KEY: "g" }, {}).provider, "gemini", "有 Gemini 金鑰時照舊用 Gemini");
  const v = { provider: "local", model: "primetts-v2", voice: "xinran", style: "" };
  assert.equal(estimate(v, ["你好"]).usd, 0);
  assert.notEqual(cacheKey(v, "你好"), cacheKey(pickVoice({ GEMINI_API_KEY: "g" }), "你好"));
});
