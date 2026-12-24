// 面板（hooks/register.tsx）不 import skill 的腳本，供應商清單、剪法卡順序、預設一拍幾秒與鏡頭名稱另寫一份；這裡讀面板原始碼對照，改一邊另一邊會紅。
// skill 單獨安裝、旁邊沒有 hooks/ 時略過。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { PROVIDERS } from "./tts.mjs";
import { DEFAULT_BEAT, SHOTS } from "./shots.mjs";
import { ORIGINAL } from "./original-voice.mjs";

const repo = new URL("../../../", import.meta.url);
const panelFile = new URL("hooks/register.tsx", repo);
const skip = existsSync(panelFile) ? false : "旁邊沒有 hooks/register.tsx（skill 單獨安裝）";
const panel = skip ? "" : readFileSync(panelFile, "utf8");

/** 面板原始碼裡 `const NAME = [` 到對應的 `]` 那一段。 */
function block(name) {
  const start = panel.indexOf(`const ${name} = [`);
  assert.notEqual(start, -1, `面板裡找不到 const ${name}`);
  let depth = 0;
  for (let i = panel.indexOf("[", start); i < panel.length; i++) {
    if (panel[i] === "[") depth++;
    if (panel[i] === "]" && --depth === 0) return panel.slice(start, i + 1);
  }
  throw new Error(`const ${name} 的括號沒有收尾`);
}

test("面板的 PROVIDERS 跟 tts.mjs 的 PROVIDERS 一樣：供應商與聲音的順序、id、名字", { skip }, () => {
  // 面板寫法：{ id: 'gemini', label: 'Gemini', voices: [{ id: 'Kore', label: 'Kore 女聲' }, …] }，照出現順序攤平成 [id, label]
  const fromPanel = [...block("PROVIDERS").matchAll(/id: '([^']+)',\s*label: '([^']+)'/g)].map((m) => [m[1], m[2]]);
  const fromSkill = Object.entries(PROVIDERS).flatMap(([id, p]) => [[id, p.label], ...p.voices.map((v) => [v.id, v.label])]);
  assert.deepEqual(fromPanel, fromSkill);
});

test("面板的 CUT_ORDER 跟 README、README.zh-TW 剪法表表頭的順序一樣，cuts/ 底下每一包都在裡面", { skip }, () => {
  const defaultCut = panel.match(/const DEFAULT_CUT = '([^']+)'/)?.[1];
  const order = block("CUT_ORDER")
    .slice(block("CUT_ORDER").indexOf("[") + 1, -1)
    .split(",")
    .map((s) => s.trim())
    .map((s) => (s === "DEFAULT_CUT" ? defaultCut : s.replace(/^'|'$/g, "")));
  // 表頭列：| | 快節奏導覽 `fast-tour` | 招牌片 `signature` | …
  const tableOrder = (file) => {
    const head = readFileSync(new URL(file, repo), "utf8").split("\n").find((line) => line.startsWith("| |") && line.includes("`fast-tour`"));
    assert.ok(head, `${file} 找不到剪法表的表頭列`);
    return [...head.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]);
  };
  assert.deepEqual(tableOrder("README.zh-TW.md"), order, "README.zh-TW.md");
  assert.deepEqual(tableOrder("README.md"), order, "README.md");
  const cuts = readdirSync(new URL("skills/make-demo-video/cuts/", repo), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual([...cuts].sort(), [...order].sort(), "cuts/ 底下的剪法包");
});

test("面板的 DEFAULT_BEAT 跟 shots.mjs 的 DEFAULT_BEAT 一樣", { skip }, () => {
  assert.equal(Number(panel.match(/const DEFAULT_BEAT = ([\d.]+)/)?.[1]), DEFAULT_BEAT);
});

test("README、README.zh-TW 剪法表的「預設」列跟各剪法 meta.json 的 defaults 一樣（比例、秒數、一拍幾秒）", { skip }, () => {
  // 預設列：| 預設 | 16:9、15 秒、一拍 0.4 秒 | … | 只做 16:9；長度跟著旁白走 |；欄位順序照表頭的剪法 id
  const rows = [
    ["README.zh-TW.md", "| 預設 |", /一拍 ([\d.]+) 秒/, /(\d+) 秒/],
    ["README.md", "| Defaults |", /([\d.]+) s per beat/, /(\d+) s\b/],
  ];
  for (const [file, label, beatRe, secondsRe] of rows) {
    const lines = readFileSync(new URL(file, repo), "utf8").split("\n");
    const head = lines.find((line) => line.startsWith("| |") && line.includes("`fast-tour`"));
    const row = lines.find((line) => line.startsWith(label));
    assert.ok(head && row, `${file} 找不到剪法表的表頭列或「${label}」列`);
    const ids = [...head.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]);
    const cells = row.split("|").slice(2, -1).map((c) => c.trim());
    assert.equal(cells.length, ids.length, `${file} 的「${label}」列欄數跟表頭不一樣`);
    ids.forEach((id, i) => {
      const meta = JSON.parse(readFileSync(new URL(`skills/make-demo-video/cuts/${id}/meta.json`, repo), "utf8"));
      const d = meta.defaults ?? {};
      const cell = cells[i];
      const where = `${file} 剪法表「${label.slice(2, -2)}」列的 ${id}（${cell}）跟 cuts/${id}/meta.json`;
      assert.equal(cell.match(/16:9|9:16/)?.[0], d.aspect, `${where}：比例不一樣`);
      // 「只做 16:9」對 meta.json 的 aspects 只列一種比例
      assert.equal(/只做|only/.test(cell), meta.aspects?.length === 1, `${where}：「只做」跟 aspects 對不上`);
      // 一拍幾秒只寫在要排拍數的剪法；口述簡報長度跟著旁白走，README 和 meta.json 都不寫
      const beat = cell.match(beatRe)?.[1];
      assert.equal(beat === undefined ? undefined : Number(beat), d.beat, `${where}：一拍幾秒不一樣`);
      // 秒數：排拍數的剪法一定要寫；口述簡報（沒有 beat）寫的是「長度跟著旁白走」，不比
      const seconds = cell.replace(beatRe, "").match(secondsRe)?.[1];
      if (d.beat !== undefined) assert.equal(seconds === undefined ? undefined : Number(seconds), d.seconds, `${where}：秒數不一樣`);
    });
  }
});

test("面板的 SHOTS 跟 shots.mjs 的 SHOTS 一樣：每個鏡頭都有、名字和預設拍數相同；旁白頁（narrated）都是 slide- 開頭，面板的 isNarrated 才認得出來", { skip }, () => {
  // 面板寫法：hook: { label: '開場標語', … } 或 'slide-title': { label: '標題頁', … }
  const start = panel.indexOf("const SHOTS");
  const body = panel.slice(start, panel.indexOf("\n}\n", start));
  // 預設拍數也要一樣（旁白頁除外）：面板沒寫拍數的幕照它算秒數、按 ＋／− 從它加減
  const fromPanel = Object.fromEntries([...body.matchAll(/^\s*'?([a-z-]+)'?: \{ label: '([^']+)'(?:, beats: (\d+))?/gm)].map((m) => [m[1], [m[2], m[3] === undefined ? undefined : Number(m[3])]]));
  // 旁白頁的長度跟著旁白走，面板不記拍數
  const fromSkill = Object.fromEntries(Object.entries(SHOTS).map(([id, def]) => [id, [def.label, def.narrated ? undefined : def.beats]]));
  assert.deepEqual(fromPanel, fromSkill);
  assert.match(panel, /const isNarrated = \(shot: string\) => shot\.startsWith\('slide-'\)/, "面板照 slide- 開頭認旁白頁");
  for (const [id, def] of Object.entries(SHOTS)) assert.equal(id.startsWith("slide-"), Boolean(def.narrated), `${id}：narrated 跟 slide- 開頭要一致`);
});

test("面板認「跑完了」的那句話，narrate.mjs 與 local-tts.mjs 真的會印：改措辭時面板的按鈕才不會卡住", { skip }, () => {
  const said = (script) => readFileSync(new URL(`./${script}`, import.meta.url), "utf8");
  for (const [flag, script] of [["narrated", "narrate.mjs"], ["installed", "local-tts.mjs"]]) {
    const m = panel.match(new RegExp(`const ${flag} =[\\s\\S]*?\\.includes\\('([^']+)'\\)`));
    assert.ok(m, `面板裡找不到 const ${flag} 認的那句話`);
    assert.ok(said(script).includes(m[1]), `面板等 ${script} 印「${m[1]}」，但 ${script} 沒有這句`);
  }
});

test("面板的 ORIGINAL（保留原音的 tts）跟 original-voice.mjs 一樣", { skip }, () => {
  assert.equal(panel.match(/const ORIGINAL = '([^']+)'/)?.[1], ORIGINAL);
});
