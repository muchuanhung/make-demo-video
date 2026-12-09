#!/usr/bin/env node
// 檢查 plugin 的版本號：.claude-plugin/plugin.json 與 skills/make-demo-video/package.json 要寫同一個版本。
//
// 用法：
//   node tools/check-version.mjs   一致就印出版本號（例如 0.2.0）；不一致或格式不對就印出原因、結束碼 1
//
// CI 每次都跑；發版 workflow（.github/workflows/release.yml）用印出的版本號打 tag `v<版本號>`。

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** 要對齊版本號的檔案（相對於 repo 根目錄）；release.yml 的 paths 也列了同一份。 */
export const VERSION_FILES = [".claude-plugin/plugin.json", "skills/make-demo-video/package.json"];

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * 比對各檔案的版本號。
 * @param {Record<string, string>} texts 檔名 → 檔案內容（JSON 文字）
 * @returns {{ version?: string, problems: string[] }}
 */
export function checkVersions(texts) {
  const problems = [];
  const versions = [];
  for (const [file, text] of Object.entries(texts)) {
    let version;
    try {
      version = JSON.parse(text).version;
    } catch (err) {
      problems.push(`${file} 不是合法的 JSON：${err.message}`);
      continue;
    }
    if (typeof version !== "string" || !SEMVER.test(version)) {
      problems.push(`${file} 的 version 要寫成 x.y.z（例如 0.2.0），現在是 ${JSON.stringify(version)}`);
      continue;
    }
    versions.push([file, version]);
  }
  if (!problems.length && new Set(versions.map(([, v]) => v)).size > 1) {
    problems.push(`版本號不一致：${versions.map(([f, v]) => `${f} 是 ${v}`).join("、")}；發版前請改成同一個`);
  }
  return problems.length ? { problems } : { version: versions[0]?.[1], problems };
}

function main() {
  const root = new URL("../", import.meta.url);
  const texts = Object.fromEntries(VERSION_FILES.map((f) => [f, readFileSync(new URL(f, root), "utf8")]));
  const { version, problems } = checkVersions(texts);
  if (problems.length) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
  console.log(version);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
