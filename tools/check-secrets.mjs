#!/usr/bin/env node
// 檢查 repo 裡有沒有金鑰：API 金鑰一旦 commit 進公開的 repo，任何人都能拿去用、扣金鑰主人的錢。
//
// 用法：
//   node tools/check-secrets.mjs            掃描 git 追蹤中的所有檔案
//   node tools/check-secrets.mjs --staged   只掃描這次要 commit 的內容（pre-commit hook 用）
//
// 找到就印出「檔案:行號 哪一種金鑰」並以結束碼 1 結束；不會印出金鑰本身。
// 誤判時（例如文件裡的假金鑰）在那一行加上 `secret-check: ignore`。

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

/** 各家金鑰的格式。只抓長得像真金鑰的字串，說明文件裡的「你的金鑰」「…」不會中。 */
export const RULES = [
  { name: "Google API 金鑰", re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: "Anthropic API 金鑰", re: /sk-ant-[0-9A-Za-z_-]{20,}/ },
  { name: "OpenAI API 金鑰", re: /sk-(?:proj-)?[0-9A-Za-z_-]{32,}/ },
  { name: "GitHub token", re: /gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{40,}/ },
  { name: "AWS 存取金鑰", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "Slack token", re: /xox[abprs]-[0-9A-Za-z-]{10,}/ },
  { name: "私鑰", re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/ },
  // 環境變數形式：FISH_API_KEY=…、AZURE_SPEECH_KEY: "…"；值至少 16 個英數字才算（Fish、Azure 的金鑰沒有固定開頭）
  {
    name: "環境變數裡的金鑰",
    re: /\b[A-Z][A-Z0-9_]*(?:API_KEY|_KEY|_TOKEN|_SECRET|PASSWORD)\b["']?\s*[:=]\s*["']?[0-9A-Za-z_\-+/]{16,}/,
  },
];

const IGNORE = "secret-check: ignore";
/** 不看的檔案：圖片、影片、字型、壓縮檔，以及 package-lock（裡面的 integrity 雜湊會誤判）。 */
const SKIP = /\.(?:png|jpe?g|gif|webp|mp4|mov|webm|mp3|wav|m4a|woff2?|ttf|otf|zip|gz|pdf|ico)$|(?:^|\/)package-lock\.json$/i;

/** 一份文字裡的金鑰：回傳 { line, rule }，不含金鑰本身。 */
export function findSecrets(text) {
  const found = [];
  text.split("\n").forEach((line, i) => {
    if (line.includes(IGNORE)) return;
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        found.push({ line: i + 1, rule: rule.name });
        break;
      }
    }
  });
  return found;
}

export const skipped = (file) => SKIP.test(file);

const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * 要掃描的檔案與內容。
 * staged：讀暫存區裡的版本，也就是這次真的會被 commit 的內容（沒 git add 的修改不算）。
 * 其他：追蹤中的檔案讀工作目錄裡現在的內容（改了還沒 commit 的也算）。
 */
function* files(staged) {
  const list = staged
    ? git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    : git(["ls-files", "-z"]);
  for (const file of list.split("\0").filter(Boolean)) {
    if (skipped(file)) continue;
    if (!staged && !existsSync(file)) continue; // 已刪除、還沒 commit 刪除的
    const text = staged ? git(["show", `:${file}`]) : readFileSync(file, "utf8");
    if (text.includes("\0")) continue; // 二進位檔
    yield { file, text };
  }
}

function main() {
  const { values } = parseArgs({ options: { staged: { type: "boolean", default: false } } });
  const root = git(["rev-parse", "--show-toplevel"]).trim();
  process.chdir(root);
  let count = 0;
  for (const { file, text } of files(values.staged)) {
    for (const hit of findSecrets(text)) {
      console.log(`${path.normalize(file)}:${hit.line}  疑似金鑰（${hit.rule}）`);
      count++;
    }
  }
  if (count > 0) {
    console.log(`\n找到 ${count} 處疑似金鑰，${values.staged ? "這次 commit 已擋下" : "請移除"}。`);
    console.log("金鑰請放在 repo 外面（例如 ~/.tts-trial.env），用環境變數讀。");
    console.log(`確定不是金鑰（例如文件裡的假值）時，在那一行加上 \`${IGNORE}\`。`);
    process.exitCode = 1;
  } else {
    console.log(values.staged ? "沒有發現金鑰。" : "repo 裡沒有發現金鑰。");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
