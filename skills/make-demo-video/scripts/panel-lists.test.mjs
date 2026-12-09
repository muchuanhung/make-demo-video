// 面板（hooks/register.tsx）不 import skill 的腳本，供應商清單、剪法卡順序與預設一拍幾秒另寫一份；這裡讀面板原始碼對照，改一邊另一邊會紅。
// skill 單獨安裝、旁邊沒有 hooks/ 時略過。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { PROVIDERS } from "./tts.mjs";
import { DEFAULT_BEAT } from "./shots.mjs";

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

test("面板的 CUT_ORDER 跟 README、README.en 剪法表表頭的順序一樣，cuts/ 底下每一包都在裡面", { skip }, () => {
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
  assert.deepEqual(tableOrder("README.md"), order, "README.md");
  assert.deepEqual(tableOrder("README.en.md"), order, "README.en.md");
  const cuts = readdirSync(new URL("skills/make-demo-video/cuts/", repo), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual([...cuts].sort(), [...order].sort(), "cuts/ 底下的剪法包");
});

test("面板的 DEFAULT_BEAT 跟 shots.mjs 的 DEFAULT_BEAT 一樣", { skip }, () => {
  assert.equal(Number(panel.match(/const DEFAULT_BEAT = ([\d.]+)/)?.[1]), DEFAULT_BEAT);
});
