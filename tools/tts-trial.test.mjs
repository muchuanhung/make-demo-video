// 不打任何 API：只測純函式。
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LINES, fishCost, geminiAudio, missing, page, passages, plan, request, stripProvenance, wav } from "./tts-trial.mjs";

const ALL = {
  AZURE_SPEECH_KEY: "a",
  AZURE_SPEECH_REGION: "eastasia",
  GEMINI_API_KEY: "g",
  FISH_API_KEY: "f",
  FISH_VOICE: "voice-1",
  FISH_CLONE_VOICE: "me-1",
};

test("有金鑰的供應商才試：Azure、Gemini 預設各兩個聲音，Fish 有複製聲音時多一個", () => {
  assert.deepEqual(plan({}), []);
  assert.deepEqual(
    plan(ALL).map((v) => v.label),
    [
      "Azure zh-TW-HsiaoChenNeural",
      "Azure zh-TW-YunJheNeural",
      "Gemini Kore（gemini-3.8-flash-tts）",
      "Gemini Puck（gemini-3.8-flash-tts）",
      "Fish Audio（s2-pro）",
      "Fish Audio 複製聲音（s2-pro）",
    ],
  );
  assert.equal(plan({ GEMINI_API_KEY: "g", GEMINI_TTS_MODEL: "x-tts" })[0].model, "x-tts");
  assert.deepEqual(plan({ GEMINI_API_KEY: "g", GEMINI_VOICES: "Zephyr" }).map((v) => v.voice), ["Zephyr"]);
  assert.deepEqual(plan({ AZURE_SPEECH_KEY: "a" }), [], "Azure 少了 region 不試");
});

test("缺設定時說清楚缺什麼；Fish 有金鑰沒聲音也要提醒", () => {
  assert.equal(missing(ALL).length, 0);
  assert.match(missing({ FISH_API_KEY: "f" }).join("\n"), /FISH_VOICE/);
  assert.match(missing({}).join("\n"), /GEMINI_API_KEY/);
  assert.equal(missing({}).length, 3);
});

test("各家的請求：網址、金鑰放在標頭、聲音與語言", () => {
  const [azure, , gemini, , fish] = plan(ALL);
  const a = request(azure, "A & B <x>", ALL);
  assert.equal(a.url, "https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1");
  assert.equal(a.init.headers["Ocp-Apim-Subscription-Key"], "a");
  assert.match(a.init.body, /xml:lang="zh-TW"/);
  assert.match(a.init.body, /A &amp; B &lt;x&gt;/, "SSML 要跳脫特殊字元");

  const g = request(gemini, "你好", ALL);
  assert.equal(g.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent");
  assert.ok(!g.url.includes("key="), "金鑰不放在網址");
  assert.equal(g.init.headers["x-goog-api-key"], "g");
  const body = JSON.parse(g.init.body);
  assert.deepEqual(body.generationConfig.responseModalities, ["AUDIO"]);
  assert.equal(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.equal(body.contents[0].parts[0].text, "你好", "要念的字原封不動，語氣說明不能混進去，不然會被念出來");
  assert.match(body.contents[0].parts[0].speech_metadata.style, /conversational/, "語氣說明放在 speech_metadata.style");
  assert.deepEqual(JSON.parse(request(gemini, "你好", { ...ALL, GEMINI_STYLE: "" }).init.body).contents[0].parts[0], { text: "你好" });

  const f = request(fish, "你好", ALL);
  assert.equal(f.url, "https://api.fish.audio/v1/tts");
  assert.equal(f.init.headers.Authorization, "Bearer f");
  assert.equal(f.init.headers.model, "s2-pro");
  assert.deepEqual(JSON.parse(f.init.body), { text: "你好", reference_id: "voice-1", format: "mp3" });
});

test("Gemini 回的 PCM 包成 WAV：檔頭長度、取樣率照 mimeType", () => {
  const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
  const out = geminiAudio({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: pcm.toString("base64") } }] } }],
  });
  assert.equal(out.toString("ascii", 0, 4), "RIFF");
  assert.equal(out.toString("ascii", 8, 12), "WAVE");
  assert.equal(out.readUInt32LE(24), 24000);
  assert.equal(out.readUInt32LE(40), pcm.length);
  assert.equal(out.length, 44 + pcm.length);
  assert.equal(wav(pcm, 16000).readUInt32LE(28), 32000, "每秒 bytes = 取樣率 × 2");
  assert.throws(() => geminiAudio({ candidates: [{ finishReason: "SAFETY" }] }), /沒有音訊（SAFETY）/);
});

test("Gemini 的 PCM 結尾附了 C2PA 內容憑證（jumb box）：要切掉，不然會被當成聲音播出雜音", () => {
  const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
  const inner = Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from("jumbxxxx")]); // 巢狀的 jumb 也剛好結束在檔尾
  const box = Buffer.concat([Buffer.from([0, 0, 0, 8 + 6 + inner.length]), Buffer.from("jumb"), Buffer.from("c2pa.."), inner]);
  assert.deepEqual(stripProvenance(Buffer.concat([pcm, box])), pcm);
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write("C2PA", 0, "ascii");
  chunkHeader.writeUInt32LE(box.length, 4);
  assert.deepEqual(stripProvenance(Buffer.concat([pcm, chunkHeader, box])), pcm, "Gemini 實際回的樣子：外面還包一層 C2PA 區塊標頭，要一起切");
  assert.deepEqual(stripProvenance(pcm), pcm, "沒有憑證就原樣");
  const fake = Buffer.concat([pcm, Buffer.from([0, 0, 0, 99]), Buffer.from("jumb"), pcm]);
  assert.deepEqual(stripProvenance(fake), fake, "長度對不上檔尾的 jumb 不是憑證，不切");

  const out = geminiAudio({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: Buffer.concat([pcm, box]).toString("base64") } }] } }],
  });
  assert.equal(out.length, 44 + pcm.length);
});

test("要念的段落：每一句，加上整段；只有一句時不加整段", () => {
  const items = passages(["甲。", "乙。"]);
  assert.deepEqual(items.map((i) => i.id), ["1", "2", "all"]);
  assert.equal(items[2].text, "甲。乙。");
  assert.deepEqual(passages(["只有一句"]).map((i) => i.id), ["1"]);
});

test("Fish Audio 照 UTF-8 bytes 估費用：中文一字 3 bytes", () => {
  assert.deepEqual(fishCost(["你好"]), { bytes: 6, usd: (6 / 1e6) * 15 });
  assert.ok(fishCost(passages(DEFAULT_LINES).map((i) => i.text)).usd < 0.01);
});

test("試聽頁：同一段的各家排在一起，失敗的寫原因，字會跳脫", () => {
  const html = page(passages(["第一句 <b>", "第二句"]), [
    { id: "1", label: "Azure x", file: "azure-x-1.mp3", ms: 300 },
    { id: "1", label: "Gemini y", error: "HTTP 403" },
    { id: "all", label: "Gemini y", file: "gemini-y-all.wav", ms: 900 },
  ]);
  assert.match(html, /第一句 &lt;b&gt;/);
  assert.match(html, /<audio controls preload="none" src="azure-x-1.mp3">/);
  assert.match(html, /失敗：HTTP 403/);
  assert.match(html, /整段（幾句接在一起念）[\s\S]*gemini-y-all.wav/);
});
