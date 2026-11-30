// check-secrets.mjs 的單元測試。假金鑰都用字串拼出來，這個檔案本身才不會被掃描擋下。
import { test } from "node:test";
import assert from "node:assert/strict";
import { findSecrets, skipped } from "./check-secrets.mjs";

const fake = (prefix, n, ch = "a") => prefix + ch.repeat(n);
const rules = (text) => findSecrets(text).map((h) => h.rule);

test("各家金鑰的格式都抓得到", () => {
  assert.deepEqual(rules(`const k = "${fake("AIza", 35)}"`), ["Google API 金鑰"]);
  assert.deepEqual(rules(fake("sk-ant-", 30)), ["Anthropic API 金鑰"]);
  assert.deepEqual(rules(fake("sk-proj-", 40)), ["OpenAI API 金鑰"]);
  assert.deepEqual(rules(fake("ghp_", 36)), ["GitHub token"]);
  assert.deepEqual(rules(fake("AKIA", 16, "A")), ["AWS 存取金鑰"]);
  assert.deepEqual(rules(fake("xoxb-", 20, "1")), ["Slack token"]);
  assert.deepEqual(rules("-----BEGIN RSA " + "PRIVATE KEY-----"), ["私鑰"]);
});

test("環境變數形式的金鑰（Fish、Azure 沒有固定開頭）：值夠長才算", () => {
  assert.deepEqual(rules(`export FISH_API_KEY=${"f".repeat(32)}`), ["環境變數裡的金鑰"]);
  assert.deepEqual(rules(`AZURE_SPEECH_KEY: "${"0".repeat(32)}"`), ["環境變數裡的金鑰"]);
  assert.deepEqual(rules(`GOOGLE_TTS_API_KEY=${"g".repeat(20)}`), ["環境變數裡的金鑰"]);
});

test("說明文件裡的寫法不會誤判", () => {
  for (const line of [
    "export FISH_API_KEY=你的金鑰",
    "FISH_API_KEY=… FISH_VOICE=<聲音模型 id>",
    "AZURE_SPEECH_KEY=x AZURE_SPEECH_REGION=eastasia",
    "const key = process.env.FISH_API_KEY",
    "if (!env.AZURE_SPEECH_KEY || !env.AZURE_SPEECH_REGION)",
    'headers: { "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY }',
    "sk-short",
  ]) {
    assert.deepEqual(findSecrets(line), [], line);
  }
});

test("回報行號、一行只報一次；加上 secret-check: ignore 就略過", () => {
  const key = fake("AIza", 35);
  assert.deepEqual(findSecrets(`a\nb\nGOOGLE_API_KEY=${key}`), [{ line: 3, rule: "Google API 金鑰" }]);
  assert.deepEqual(findSecrets(`${key} // secret-check: ignore`), []);
});

test("圖片、影片、字型與 package-lock 不掃描", () => {
  assert.ok(skipped("docs/demo/demo.mp4"));
  assert.ok(skipped("skills/make-demo-video/cuts/walkthrough/thumb.PNG"));
  assert.ok(skipped("skills/make-demo-video/package-lock.json"));
  assert.ok(!skipped("skills/make-demo-video/package.json"));
  assert.ok(!skipped("README.md"));
});
