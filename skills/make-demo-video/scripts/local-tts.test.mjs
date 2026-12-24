// 本機語音（PrimeTTS）的前處理：用假的字表與假模型測，不需要下載模型。
// 跟 Python 原版逐字對照的結果記在 PR 描述（英文 28、注音 38、前處理 38 筆都一樣）。
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createG2pw } from "./local-tts/g2pw.mjs";
import { createG2pEn } from "./local-tts/g2p-en.mjs";
import { textToIds, SYMBOLS } from "./local-tts/frontend.mjs";
import { createPrimeTts } from "./local-tts/primetts.mjs";

const id = (s) => SYMBOLS.indexOf(s);

test("g2pw：單音字查表，破音字照模型挑的讀音；送進模型的是破音字前後的字", async () => {
  const assets = {
    vocab: ["[PAD]", "[UNK]", "[CLS]", "[SEP]", "銀", "行", "員", "人", "道", "a", "##pi"].join("\n"),
    polyphonic: "行\tㄏㄤ2\n行\tㄒㄧㄥ2",
    monophonic: "銀\tㄧㄣ2",
    charDict: { 員: ["ㄩㄢ2"] },
  };
  const seen = [];
  // 假模型：第 1 筆挑 ㄏㄤ2、第 2 筆挑 ㄒㄧㄥ2（標籤照字排序：ㄏㄤ2、ㄒㄧㄥ2）
  const run = async (feeds) => { seen.push(feeds); return Float32Array.of(0.9, 0.1, 0.2, 0.8); };
  const g2pw = createG2pw(assets, run);
  assert.deepEqual(await g2pw("銀行員 行"), ["ㄧㄣ2", "ㄏㄤ2", "ㄩㄢ2", null, "ㄒㄧㄥ2"]);
  const f = seen[0];
  assert.deepEqual(f.input_ids.dims, [2, 6], "兩個破音字一批：[CLS] 銀 行 員 行 [SEP]，空白不產生 token");
  assert.deepEqual([...f.input_ids.data.slice(0, 6)].map(Number), [2, 4, 5, 6, 5, 3]);
  assert.deepEqual([...f.position_ids.data].map(Number), [2, 4], "破音字在第幾個 token（[CLS] 是 0）");
  assert.deepEqual([...f.phoneme_mask.data], [1, 1, 1, 1], "只開放這個字可能的讀音");
  assert.deepEqual(await g2pw("abc"), [null, null, null], "沒有中文字不呼叫模型");
  assert.equal(seen.length, 1);
});

test("g2pw：英數字整串切成 wordpiece，對回原本的字", async () => {
  const assets = { vocab: ["[PAD]", "[UNK]", "[CLS]", "[SEP]", "行", "a", "##pi"].join("\n"), polyphonic: "行\tㄏㄤ2\n行\tㄒㄧㄥ2", monophonic: "", charDict: {} };
  let feeds;
  const g2pw = createG2pw(assets, async (f) => { feeds = f; return Float32Array.of(0, 1); });
  assert.deepEqual(await g2pw("API行"), [null, null, null, "ㄒㄧㄥ2"]);
  assert.deepEqual([...feeds.input_ids.data].map(Number), [2, 5, 6, 4, 3], "API 小寫後切成 a、##pi");
  assert.equal(Number(feeds.position_ids.data[0]), 3);
});

test("g2pEn：同形異音字表優先，其次 CMU 字典，去掉重音以外的符號", () => {
  const g2pEn = createG2pEn({ cmudict: "read R IY1 D\nstripe S T R AY1 P\n", homographs: { read: ["R", "EH1", "D"] }, weights: {}, shapes: { enc_w_hh: [384, 128] } });
  assert.deepEqual(g2pEn("Stripe"), ["S", "T", "R", "AY1", "P"]);
  assert.deepEqual(g2pEn("read"), ["R", "EH1", "D"]);
  assert.deepEqual(g2pEn("'"), ["'"], "沒有字母原樣回傳");
});

test("g2pEn：縮寫一個字母一個字母念，大小寫混在一起的拆開念；字典裡有的全大寫字照字念", () => {
  const g2pEn = createG2pEn({ cmudict: "line L AY1 N\nchat CH AE1 T\ni AY1\nios IY1 OW0 S\nmcdonald M AH0 K D AA1 N AH0 L D\n", homographs: {}, weights: {}, shapes: { enc_w_hh: [384, 128] } });
  assert.deepEqual(g2pEn("API"), ["EY1", "P", "IY1", "AY1"]);
  assert.deepEqual(g2pEn("LINE"), ["L", "AY1", "N"], "LINE Pay 的 LINE 在字典裡");
  assert.deepEqual(g2pEn("ChatGPT"), ["CH", "AE1", "T", "JH", "IY1", "P", "IY1", "T", "IY1"]);
  assert.deepEqual(g2pEn("iOS"), ["AY1", "OW1", "EH1", "S"], "字典裡的 ios 是「伊歐斯」，夾著連續大寫時一定拆開");
  assert.deepEqual(g2pEn("McDonald"), ["M", "AH0", "K", "D", "AA1", "N", "AH0", "L", "D"], "中間只有單個大寫、字典裡有的照字念");
  assert.deepEqual(g2pEn("Chat"), ["CH", "AE1", "T"], "只有開頭大寫照一般字");
});

test("textToIds：中文拆成注音加聲調、空韻補 ㄭ，英文接音標與停頓，標點保留", async () => {
  const g2pw = async (t) => Array.from(t).map((c) => ({ 是: "ㄕ4", 好: "ㄏㄠ3" })[c] ?? null);
  const g2pEn = (w) => ({ Pay: ["P", "EY1"] })[w];
  const out = await textToIds("是 Pay 好.", { g2pw, g2pEn });
  assert.deepEqual(out.phones, ["ㄕ", "ㄭ", "SP", "P", "EY", "SP", "ㄏ", "ㄠ", "."]);
  assert.deepEqual(out.tone_ids, [4, 4, 0, 0, 1, 0, 3, 3, 0]);
  assert.deepEqual(out.lang_ids, [0, 0, 0, 1, 1, 1, 0, 0, 0]);
  assert.deepEqual(out.phone_ids, out.phones.map(id));
});

test("PrimeTTS：編號前後插 0，長度、語速一起送進模型", async () => {
  let feeds;
  const speak = createPrimeTts({ g2pw: async (t) => Array.from(t).map((c) => (c === "好" ? "ㄏㄠ3" : null)), g2pEn: () => [], run: async (f) => { feeds = f; return Float32Array.of(0.1); } });
  await speak("好", { lengthScale: 1.1 });
  assert.deepEqual([...feeds.x.data].map(Number), [0, id("ㄏ"), 0, id("ㄠ"), 0]);
  assert.deepEqual([...feeds.tone.data].map(Number), [0, 3, 0, 3, 0]);
  assert.equal(Number(feeds.x_lengths.data[0]), 5);
  assert.equal(feeds.length_scale.data[0], Math.fround(1.1));
  assert.equal((await speak(" ")).length, 0, "沒有可以念的字不呼叫模型");
});

test("安裝：照 sha256 驗證才存檔，已有的檔案不重下載，最後用 npm 裝 onnxruntime-node", async () => {
  const { mkdtemp, writeFile, readdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { createHash } = await import("node:crypto");
  const { FILES, installLocalTts, localTtsStatus, RUNTIME } = await import("./local-tts/assets.mjs");
  const dir = await mkdtemp(`${tmpdir()}/local-tts-`);
  const env = { MDV_LOCAL_TTS_DIR: dir, MDV_LOCAL_TTS_DATA: "/data" };
  const before = localTtsStatus(env);
  assert.equal(before.ready, false);
  assert.equal(before.missing[0], RUNTIME.name);
  const fileMb = FILES.reduce((n, f) => n + f.size, 0) / 1e6;
  assert.equal(before.mb, Math.round(fileMb + RUNTIME.downloadMb), "要下載的是壓縮檔");
  assert.equal(before.diskMb, Math.round(fileMb + RUNTIME.diskMb));

  // 假的下載：內容對不上 sha256 時不存檔
  const bad = installLocalTts({ env, fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }), readLocal: async () => Buffer.from("x"), npm: async () => {} });
  await assert.rejects(bad, /sha256 不符/);
  assert.deepEqual((await readdir(dir)).filter((f) => !f.endsWith(".part")), []);

  // 先放好全部檔案（測試把 sha256 換成假內容的），只剩 onnxruntime-node
  for (const f of FILES) {
    const body = Buffer.from(f.name);
    f.sha256 = createHash("sha256").update(body).digest("hex");
    await writeFile(`${dir}/${f.name}`, body);
  }
  const calls = [];
  const npm = async (args, cwd) => {
    calls.push([args, cwd]);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(`${cwd}/node_modules/${RUNTIME.name}`, { recursive: true });
    await writeFile(`${cwd}/node_modules/${RUNTIME.name}/package.json`, "{}");
  };
  const after = await installLocalTts({ env, fetch: async () => assert.fail("檔案都在，不該下載"), npm });
  assert.equal(after.ready, true);
  assert.deepEqual(calls[0][0].at(-1), `${RUNTIME.name}@${RUNTIME.version}`);
  assert.equal(calls[0][1], path.join(dir, "runtime"));
});

test("engine：照句號、問號、驚嘆號切句，沒有字的片段不送", async () => {
  const { sentences } = await import("./local-tts/engine.mjs");
  assert.deepEqual(sentences("大家好.今天報告三件事?第一,完成了!"), ["大家好.", "今天報告三件事?", "第一,完成了!"]);
  assert.deepEqual(sentences("..."), []);
});

test("g2pEn：複數的縮寫（APIs、KPIs）字母念完再接 s", () => {
  const g2pEn = createG2pEn({ cmudict: "", homographs: {}, weights: {}, shapes: { enc_w_hh: [384, 128] } });
  assert.deepEqual(g2pEn("APIs"), ["EY1", "P", "IY1", "AY1", "Z"]);
  assert.deepEqual(g2pEn("GPUs"), ["JH", "IY1", "P", "IY1", "Y", "UW1", "Z"]);
});

test("文件寫的下載大小跟程式算的一樣（本機語音與逐字時間；README 英中、cut.md）", async () => {
  const { readFile } = await import("node:fs/promises");
  const { localTtsStatus } = await import("./local-tts/assets.mjs");
  const { wordTimingStatus } = await import("./word-timing/assets.mjs");
  const local = localTtsStatus({ MDV_LOCAL_TTS_DIR: "/nonexistent-local-tts" });
  const words = wordTimingStatus({ MDV_WORD_TIMING_DIR: "/nonexistent-word-timing" });
  const known = [local.mb, local.diskMb, words.mb, words.diskMb];
  const root = new URL("../../../", import.meta.url);
  for (const file of ["README.md", "README.zh-TW.md", "skills/make-demo-video/cuts/narrated-slides/cut.md"]) {
    const text = await readFile(new URL(file, root), "utf8");
    const sizes = [...text.matchAll(/(?:約|about) (\d+) MB/g)].map((m) => Number(m[1]));
    for (const n of known) assert.ok(sizes.includes(n), `${file} 沒寫 ${n} MB`);
    for (const n of sizes) assert.ok(known.includes(n), `${file} 寫 ${n} MB，程式算的是本機語音下載 ${local.mb}、裝好後 ${local.diskMb}，逐字時間下載 ${words.mb}、裝好後 ${words.diskMb}`);
  }
});
