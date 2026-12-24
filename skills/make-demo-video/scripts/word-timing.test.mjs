// 逐字時間的測試：語音轉文字認出來的字與時間 → 旁白每個字的時間 → 字幕、條列的時間。不跑模型。
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PAD, planSlide } from "./narration.mjs";
import { LEAD, charTimes, parseVariants, variantsFor } from "./word-timing/align.mjs";

const r3 = (x) => Math.round(x * 1000) / 1000;
// SenseVoice 的輸出長這樣：中文一個字一個 token，英文詞片前面有空白的是新詞，空白 token 夾在英文後面
const words = (pairs) => ({ tokens: pairs.map(([t]) => t), timestamps: pairs.map(([, at]) => at) });

test("逐字時間：認出來的字一模一樣時，每個字照它的時間（加上 LEAD）", () => {
  const t = charTimes("大家好。", words([["大", 0.1], ["家", 0.3], ["好", 0.5]]));
  assert.deepEqual(t, [0.1, 0.3, 0.5].map((x) => r3(x + LEAD)));
});

test("逐字時間：簡體字照簡繁字表對齊；數字念成國字時照前後內插", () => {
  // 原文「這是本週 48 週的進度」，認成「这是本周四十八周的进度」；簡體字照簡繁字表算一樣
  const w = words([["这", 0], ["是", 0.2], ["本", 0.4], ["周", 0.6], ["四", 0.8], ["十", 1.0], ["八", 1.2], ["周", 1.4], ["的", 1.6], ["进", 1.8], ["度", 2.0]]);
  w.variants = variantsFor(w.tokens, parseVariants("# OpenCC\n这\t這\n周\t周 週 賙\n进\t進\n"));
  assert.deepEqual(w.variants, { 这: "這", 周: "周週賙", 进: "進" });
  const t = charTimes("這是本週 48 週的進度", w);
  assert.equal(t.length, 10, "norm 之後是「這是本週48週的進度」十個字");
  assert.equal(t[0], r3(LEAD), "「這」對到「这」");
  assert.equal(t[3], r3(0.6 + LEAD), "「週」對到「周」");
  assert.ok(t[3] < t[4] && t[4] < t[5] && t[5] < t[6], "「48」落在兩個「週」之間");
  assert.equal(t[6], r3(1.4 + LEAD), "第二個「週」對到第二個「周」，不會對到「八」");
  assert.equal(t[8], r3(1.8 + LEAD), "「進」對到「进」");
});

test("逐字時間：英文詞片接回一個詞；縮寫一個字母一個字母認出來也對得上", () => {
  const t = charTimes(
    "把 Dashboard 和 API、SDK 上線",
    words([["把", 0], [" dash", 0.2], ["board", 0.5], [" ", 0.7], ["和", 0.8], [" a", 1.0], [" p", 1.1], [" i", 1.2], [" s", 1.4], [" d", 1.5], [" k", 1.6], [" ", 1.7], ["上", 1.8], ["线", 2.0]]),
  );
  const said = "把dashboard和apisdk上線";
  assert.equal(t.length, said.length);
  assert.equal(t[said.indexOf("dashboard")], r3(0.2 + LEAD));
  assert.equal(t[said.indexOf("和")], r3(0.8 + LEAD));
  assert.equal(t[said.indexOf("api")], r3(1.0 + LEAD), "API 對到第一個字母");
  assert.equal(t[said.indexOf("sdk")], r3(1.4 + LEAD), "SDK 跟 API 分開對（原文中間有頓號）");
  assert.equal(t[said.indexOf("上")], r3(1.8 + LEAD));
  // CLI 常被認成 c a i：三個字母錯一個，還是整串對到
  const u = charTimes("CLI 上線", words([[" c", 0.2], [" a", 0.4], [" i", 0.5], ["上", 0.8], ["线", 1.0]]));
  assert.equal(u[0], r3(0.2 + LEAD));
});

test("逐字時間：認出來的跟旁白對不上（不是同一段話）、或是空的，回傳 null", () => {
  assert.equal(charTimes("大家好，這是週報。", words([["今", 0], ["天", 0.2], ["天", 0.4], ["氣", 0.6], ["很", 0.8], ["好", 1.0]])), null);
  assert.equal(charTimes("大家好。", { tokens: [], timestamps: [] }), null);
  assert.equal(charTimes("大家好。", undefined), null);
});

test("逐字時間：時間不倒退", () => {
  const t = charTimes("一二三四", words([["一", 0.5], ["二", 0.3], ["三", 0.7], ["四", 0.9]]));
  for (let i = 1; i < t.length; i++) assert.ok(t[i] >= t[i - 1]);
});

test("planSlide 有逐字時間：條列在念到那個字時出現，字幕從那段的第一個字開始", () => {
  const narration = "首頁上線。付款修正。";
  const w = words([["首", 0.1], ["页", 0.3], ["上", 0.5], ["线", 0.7], ["付", 2.0], ["款", 2.2], ["修", 2.4], ["正", 2.6]]);
  const plan = planSlide({ narration, items: ["付款修正"], audioSeconds: 3, words: w });
  assert.equal(plan.itemsAt[0], r3(PAD.before + 2.0 + LEAD - 0.15));
  assert.deepEqual(plan.subs.map((s) => s.at), [r3(PAD.before + 0.1 + LEAD), r3(PAD.before + 2.0 + LEAD)]);
  assert.equal(plan.subs[0].end, plan.subs[1].at, "沒有句界時字幕念到下一段開頭為止");
  assert.equal(plan.subs[1].end, PAD.before + 3, "最後一段到音檔結尾");
});

test("planSlide 有逐字時間又有句界：字幕在那一句念完就收，最後一段到最後一句念完", () => {
  const narration = "首頁上線。付款修正。";
  const w = words([["首", 0.1], ["页", 0.3], ["上", 0.5], ["线", 0.7], ["付", 2.0], ["款", 2.2], ["修", 2.4], ["正", 2.6]]);
  const plan = planSlide({ narration, audioSeconds: 3.2, words: w, sentences: [{ at: 0, end: 1.0 }, { at: 1.9, end: 2.9 }] });
  assert.deepEqual(plan.subs.map((s) => [s.at, s.end]), [[r3(PAD.before + 0.1 + LEAD), PAD.before + 1.0], [r3(PAD.before + 2.0 + LEAD), PAD.before + 2.9]]);
});

test("planSlide 的逐字時間對不上旁白時，退回照句界、字數估", () => {
  const narration = "第一句話。第二句話。";
  const plan = planSlide({ narration, audioSeconds: 4, words: words([["今", 0], ["天", 0.2]]) });
  assert.deepEqual(plan.subs.map((s) => [s.at, s.end]), [[PAD.before, PAD.before + 2], [PAD.before + 2, PAD.before + 4]]);
});

test("安裝：模型那一包照 sha256 驗證、解開只留模型與字表，簡繁字表直接存，最後用 npm 裝 sherpa-onnx-node", async () => {
  const { createHash } = await import("node:crypto");
  const { mkdtemp, mkdir, readdir, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { ARCHIVE, RUNTIME, VAD, VARIANTS, installWordTiming, wordTimingStatus } = await import("./word-timing/assets.mjs");
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  const dir = await mkdtemp(`${tmpdir()}/word-timing-`);
  const env = { MDV_WORD_TIMING_DIR: dir };
  const before = wordTimingStatus(env);
  assert.equal(before.ready, false);
  assert.deepEqual(before.missing, [RUNTIME.name, ...ARCHIVE.files.map((f) => f.name), VARIANTS.name, VAD.name]);
  assert.equal(before.mb, Math.round((ARCHIVE.size + VARIANTS.size + VAD.size) / 1e6 + RUNTIME.downloadMb), "要下載的是壓縮檔");

  // 下載的內容對不上 sha256 時不存檔
  const bad = installWordTiming({ env, fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }), untar: async () => {}, npm: async () => {} });
  await assert.rejects(bad, /sha256 不符/);
  assert.deepEqual(await readdir(dir), []);

  // 假的內容：測試把 sha256 換成假內容的
  const body = { [ARCHIVE.url]: Buffer.from("archive"), [VARIANTS.url]: Buffer.from("这\t這\n"), [VAD.url]: Buffer.from("vad") };
  const saved = { sha256: ARCHIVE.sha256, variants: VARIANTS.sha256, vad: VAD.sha256, files: ARCHIVE.files.map((f) => f.sha256) };
  ARCHIVE.sha256 = sha(body[ARCHIVE.url]);
  VARIANTS.sha256 = sha(body[VARIANTS.url]);
  VAD.sha256 = sha(body[VAD.url]);
  ARCHIVE.files.forEach((f) => { f.sha256 = sha(Buffer.from(f.name)); });
  try {
    const fetch = async (url) => ({ ok: true, arrayBuffer: async () => body[url] });
    // 解出來的檔案內容不對：不存
    const wrong = async (archive, out, members) => {
      for (const m of members) { await mkdir(`${out}/${m.split("/")[0]}`, { recursive: true }); await writeFile(`${out}/${m}`, "壞掉"); }
    };
    await assert.rejects(installWordTiming({ env, fetch, untar: wrong, npm: async () => {} }), /sha256 不符/);
    assert.deepEqual(await readdir(dir), [], "解壞了不留模型，也不留下載的那一包");

    const untarCalls = [];
    const untar = async (archive, out, members) => {
      untarCalls.push(members);
      for (const m of members) { await mkdir(`${out}/${m.split("/")[0]}`, { recursive: true }); await writeFile(`${out}/${m}`, m.split("/")[1]); }
    };
    const npmCalls = [];
    const npm = async (args, cwd) => { npmCalls.push([args, cwd]); };
    const after = await installWordTiming({ env, fetch, untar, npm });
    assert.equal(after.ready, true);
    const folder = ARCHIVE.name.replace(/\.tar\.bz2$/, "");
    assert.deepEqual(untarCalls[0], [`${folder}/model.int8.onnx`, `${folder}/tokens.txt`]);
    assert.deepEqual((await readdir(dir)).sort(), ["STCharacters.txt", "model.int8.onnx", "model.txt", "runtime", "silero_vad.onnx", "tokens.txt"], "下載的那一包與解開的暫存資料夾都刪掉");
    assert.equal(npmCalls[0][0].at(-1), `${RUNTIME.name}@${RUNTIME.version}`);
    assert.equal(npmCalls[0][1], path.join(dir, "runtime"));
    // 都裝好了：不再下載
    await installWordTiming({ env, fetch: async () => assert.fail("都裝好了，不該下載"), untar, npm: async () => assert.fail("不該再裝") });
    // 升版：.installed 寫的是舊版本就重裝；模型標記不是現在的 MODEL 就重新下載
    const { readFile } = await import("node:fs/promises");
    await writeFile(`${dir}/runtime/.installed`, `${RUNTIME.name}@0.0.1\n`);
    await writeFile(`${dir}/model.txt`, "舊模型\n");
    assert.deepEqual(wordTimingStatus(env).missing, [RUNTIME.name, ...ARCHIVE.files.map((f) => f.name)]);
    npmCalls.length = 0;
    await installWordTiming({ env, fetch, untar, npm });
    assert.equal(npmCalls.length, 1);
    assert.equal((await readFile(`${dir}/runtime/.installed`, "utf8")).trim(), `${RUNTIME.name}@${RUNTIME.version}`);
    assert.equal(wordTimingStatus(env).ready, true);
    // 逐字時間裝過、還沒有 VAD（加錄音輸入之前裝的）：逐字時間照樣能用，本機轉錄音才要補裝
    const { rm } = await import("node:fs/promises");
    await rm(`${dir}/${VAD.name}`);
    assert.equal(wordTimingStatus(env).ready, true);
    assert.deepEqual(wordTimingStatus(env, { vad: true }), { dir, ready: false, missing: [VAD.name], mb: 1, diskMb: 1 });
    await installWordTiming({ env, fetch, untar, npm: async () => assert.fail("不該再裝") });
    assert.equal(wordTimingStatus(env, { vad: true }).ready, true);
  } finally {
    ARCHIVE.sha256 = saved.sha256;
    VARIANTS.sha256 = saved.variants;
    VAD.sha256 = saved.vad;
    ARCHIVE.files.forEach((f, i) => { f.sha256 = saved.files[i]; });
  }
});

test("narrate 的逐字時間：還沒有的頁、音檔換過的頁才做，跟句界存在同一個 .json；沒有音檔的頁跳過", async () => {
  const { mkdtemp, readFile, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { addWordTiming } = await import("./narrate.mjs");
  const { audioId } = await import("./narration.mjs");
  const { MODEL } = await import("./word-timing/assets.mjs");
  const dir = await mkdtemp(`${tmpdir()}/words-`);
  const job = async (key, content) => {
    if (content) await writeFile(`${dir}/${key}.wav`, content);
    return { key, file: `${dir}/${key}.wav` };
  };
  const jobs = [
    await job("a", "a"), // 有句界、還沒有逐字時間
    await job("b", "b"), // 已經有同一個模型、同一個音檔做的
    await job("c"), // 還沒合成
    await job("d", "新的 d"), // Gemini 重新合成：檔名一樣、.json 沒重寫，逐字時間是舊音檔的
  ];
  const old = (content) => ({ model: MODEL, audio: audioId(Buffer.from(content)), tokens: [], timestamps: [] });
  const stored = { a: { sentences: [{ at: 0, end: 1 }] }, b: { words: old("b") }, d: { words: old("舊的 d") } };
  const written = {};
  const logs = [];
  let loaded = 0;
  const n = await addWordTiming(jobs, {
    status: () => ({ ready: true }),
    recognizer: async () => { loaded++; return (buf) => ({ model: MODEL, tokens: [String(buf)], timestamps: [0.1], variants: {} }); },
    load: (f) => readFile(f),
    readTiming: async (j) => stored[j.key] ?? {},
    writeTiming: async (j, timing) => { written[j.key] = timing; },
    log: (m) => logs.push(m),
  });
  assert.equal(n, 2);
  assert.equal(loaded, 1, "模型只載入一次");
  assert.deepEqual(Object.keys(written).sort(), ["a", "d"], "b 跳過；d 的音檔換過要重做");
  assert.deepEqual(written.a, { sentences: [{ at: 0, end: 1 }], words: { model: MODEL, tokens: ["a"], timestamps: [0.1], variants: {}, audio: audioId(Buffer.from("a")) } });
  assert.deepEqual(written.d.words.tokens, ["新的 d"]);
  assert.match(logs[0], /逐字時間：2 頁/);
});

test("narrate 的逐字時間：還沒裝時不擋，印出怎麼裝；都做過了連狀態都不看；做到一半出錯也不擋", async () => {
  const { addWordTiming } = await import("./narrate.mjs");
  const { audioId } = await import("./narration.mjs");
  const { MODEL } = await import("./word-timing/assets.mjs");
  const here = fileURLToPath(import.meta.url);
  const body = Buffer.from("音檔");
  const logs = [];
  const opts = {
    status: () => ({ ready: false, mb: 175, diskMb: 283, dir: "/cache" }),
    recognizer: async () => assert.fail("還沒裝，不該載入"),
    load: async () => body,
    readTiming: async () => ({}),
    writeTiming: async () => assert.fail("不該寫"),
    log: (m) => logs.push(m),
  };
  assert.equal(await addWordTiming([{ file: here }], opts), 0);
  assert.match(logs[0], /逐字時間還沒裝.*\n.*約 175 MB.*word-timing\.mjs --install/);
  const done = { ...opts, status: () => assert.fail("都做過了，不該看狀態"), readTiming: async () => ({ words: { model: MODEL, audio: audioId(body) } }) };
  assert.equal(await addWordTiming([{ file: here }], done), 0);
  // 原生套件載入失敗、模型壞掉：不丟錯，說原因
  const broken = { ...opts, status: () => ({ ready: true }), recognizer: async () => { throw new Error("模型壞了"); } };
  assert.equal(await addWordTiming([{ file: here }], broken), 0);
  assert.match(logs.at(-1), /逐字時間沒做完（0\/1 頁）.*模型壞了/);
});

test("attachNarration：逐字時間是別的音檔做的（音檔重新合成過）就不用，照字數估", async () => {
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { attachNarration, audioId, timingFile } = await import("./narration.mjs");
  const { cacheKey, wav } = await import("./tts.mjs");
  const voice = { provider: "gemini", model: "m", voice: "Kore", style: "" };
  const narration = "首頁上線。付款修正。";
  const dir = await mkdtemp(`${tmpdir()}/stale-`);
  await mkdir(`${dir}/narration`, { recursive: true });
  await writeFile(`${dir}/narration/index.json`, JSON.stringify({ voice }));
  const file = `${dir}/narration/${cacheKey(voice, narration)}.wav`;
  const audio = wav(Buffer.alloc(3 * 24000 * 2), 24000);
  await writeFile(file, audio);
  const w = words([["首", 0.1], ["页", 0.3], ["上", 0.5], ["线", 0.7], ["付", 2.0], ["款", 2.2], ["修", 2.4], ["正", 2.6]]);
  const subsWith = async (id) => {
    await writeFile(timingFile(file), JSON.stringify({ words: { ...w, audio: id } }));
    const board = { scenes: [{ shot: "slide-title", heading: "標題", narration }] };
    await attachNarration(board, dir);
    return board.scenes[0].subs.map((s) => s.at);
  };
  assert.deepEqual(await subsWith(audioId(audio)), [r3(PAD.before + 0.1 + LEAD), r3(PAD.before + 2.0 + LEAD)], "同一個音檔：照逐字時間");
  assert.deepEqual(await subsWith("舊音檔的指紋"), [PAD.before, PAD.before + 1.5], "音檔換過：照字數估");
});
