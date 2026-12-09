// check-version.mjs 的單元測試。
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkVersions } from "./check-version.mjs";

const json = (version) => JSON.stringify({ name: "make-demo-video", version });

test("兩個檔案版本號一樣：回傳版本號", () => {
  assert.deepEqual(checkVersions({ "a.json": json("0.3.0"), "b.json": json("0.3.0") }), { version: "0.3.0", problems: [] });
});

test("版本號不一樣：說出各檔案各是多少", () => {
  const { version, problems } = checkVersions({ "plugin.json": json("0.3.0"), "package.json": json("0.2.0") });
  assert.equal(version, undefined);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /plugin\.json 是 0\.3\.0、package\.json 是 0\.2\.0/);
});

test("沒寫版本號、格式不對、JSON 壞掉都算錯", () => {
  assert.match(checkVersions({ "a.json": "{}" }).problems[0], /a\.json 的 version 要寫成 x\.y\.z/);
  assert.match(checkVersions({ "a.json": json("v0.3.0") }).problems[0], /現在是 "v0\.3\.0"/);
  assert.match(checkVersions({ "a.json": "{" }).problems[0], /a\.json 不是合法的 JSON/);
});

test("預發布版本號（0.3.0-beta.1）也接受", () => {
  assert.equal(checkVersions({ "a.json": json("0.3.0-beta.1") }).version, "0.3.0-beta.1");
});
