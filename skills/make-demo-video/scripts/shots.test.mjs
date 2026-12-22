// 鏡頭模板展開與自動檢查的測試：node --test scripts/
import { test } from "node:test";
import assert from "node:assert/strict";
import { expandShots, lintShots, findAnchor, anchorMatches, readingUnits, holdNeeded, timelineNode, numberBox } from "./shots.mjs";

const anchors = {
  "home.png": [{ text: "把想法 做成真的。", y: 0.02 }, { text: "做過一些 有意思的事。", y: 0.24 }, { text: "寫下來，才算真的想過。", y: 0.62 }],
  "home-dark.png": [{ text: "把想法 做成真的。", y: 0.02 }, { text: "做過一些 有意思的事。", y: 0.24 }],
  "project.png": [{ text: "曉行 Dawnline", y: 0.03 }, { text: "技術", y: 0.46 }, { text: "相關作品", y: 0.75 }],
  // 同一段字出現好幾次的情況：同一段字在頁首分頁與功能段落各出現一次
  "dup.png": [{ text: "AI assistant", y: 0.062 }, { text: "贊助", y: 0.2 }, { text: "Main features", y: 0.6 }, { text: "AI assistant drafts SQL for you", y: 0.647 }, { text: "AI assistant", y: 0.649 }, { text: "頁尾聯絡我們", y: 0.9 }],
  // 切換後的截圖比較短，同一段字的位置不一樣
  "dup-after.png": [{ text: "AI assistant", y: 0.03 }, { text: "Main features", y: 0.3 }, { text: "AI assistant", y: 0.35 }],
};
const round3 = (x) => Math.round(x * 1000) / 1000;
const board = (scenes, extra = {}) => ({ beat: 0.4, scenes, ...extra });
const expand = (scenes, extra) => expandShots(board(scenes, extra), { anchorsOf: (img) => anchors[img] || null });

test("findAnchor：忽略空白、標點與換行，回傳最上面的那一個", () => {
  assert.equal(findAnchor(anchors["home.png"], "把想法\n**做成真的。**").y, 0.02);
  assert.equal(findAnchor(anchors["project.png"], "相關作品").y, 0.75);
  assert.equal(findAnchor(anchors["project.png"], "不存在的字"), null);
});

test("節拍：沒寫秒數時用模板的預設拍數 × beat；寫了 beats 就用 beats", () => {
  const { scenes } = expand([
    { shot: "hook", heading: "把想法\n做成真的。" },
    { shot: "card", heading: "曉行 Dawnline", beats: 3 },
  ]);
  assert.equal(scenes[0].seconds, 2);
  assert.equal(scenes[1].seconds, 1.2);
});

test("節拍：beat 省略時用剪法的預設（沒給就 0.4），明寫時必須是大於 0 的有限數字", () => {
  const scenes = [{ shot: "hook", heading: "開場" }];
  assert.equal(expandShots({ scenes }).scenes[0].seconds, 2);
  assert.equal(expandShots({ scenes }).beat, 0.4);
  assert.equal(expandShots({ scenes }, { defaultBeat: 0.5 }).scenes[0].seconds, 2.5);
  assert.equal(expandShots({ scenes, beat: 0.6 }, { defaultBeat: 0.5 }).scenes[0].seconds, 3);
  for (const beat of [0, -0.4, "0.4", null, Infinity]) {
    const { problems } = expandShots({ scenes, beat });
    assert.ok(problems.some((p) => /beat 要是大於 0 的有限數字/.test(p)), `beat=${JSON.stringify(beat)} 要報錯`);
  }
  // 錯誤訊息帶出實際收到的值，字串和 null 一眼看得出來
  assert.ok(expandShots({ scenes, beat: "0.4" }).problems.some((p) => p.includes('現在是 "0.4"')));
  assert.ok(expandShots({ scenes, beat: null }).problems.some((p) => p.includes("現在是 null")));
});

test("轉場預設：開場後 push、手機後的作品卡 zoom、作品卡接作品卡 flash、結尾 iris", () => {
  const { scenes } = expand([
    { shot: "hook", heading: "把想法做成真的。" },
    { shot: "intro", heading: "洪睦筌", image: "home-dark.png" },
    { shot: "card", heading: "曉行 Dawnline" },
    { shot: "card", heading: "Weather Board" },
    { shot: "outro", heading: "洪睦筌" },
  ]);
  assert.deepEqual(scenes.map((s) => s.transition), ["cut", "push", "zoom", "flash", "iris"]);
  assert.deepEqual(scenes.map((s) => s.tone), ["accent", "invert", "invert", "accent", "accent"]);
});

test("跨鏡頭銜接：intro 的手機先停在上一句出現的位置，等手機進場停好再捲，60% 捲到 to 停住", () => {
  const { scenes } = expand([
    { shot: "hook", heading: "把想法\n做成真的。" },
    { shot: "intro", heading: "洪睦筌", image: "home-dark.png", to: "做過一些有意思的事" },
  ]);
  const keys = scenes[1].scroll;
  assert.equal(keys[0].a, 0.02);
  // 手機進場要 0.35 秒才停好：前 35% 停在銜接的位置不動（讓人看清楚上一句也在這裡），60% 捲到 to，後面停住讓人讀
  assert.deepEqual(keys[1], { at: 0.35, a: 0.02 });
  assert.deepEqual(keys[2], { at: 0.6, a: 0.24 });
  assert.equal(keys.at(-1).a, 0.24);
});

test("快速導覽停住時完全不動：feature、content 開頭停在起點，不慢慢捲", () => {
  const { scenes } = expand([
    { shot: "hook", heading: "把想法\n做成真的。" },
    { shot: "intro", heading: "洪睦筌", image: "home-dark.png", to: "做過一些有意思的事" },
    { shot: "feature", heading: "做過一些有意思的事", image: "home-dark.png" },
    { shot: "content", heading: "做過一些有意思的事", image: "home-dark.png" },
  ]);
  // 第二格跟起點同一個位置
  const { at: _a, ...feature } = scenes[2].scroll[0];
  const { at: _c, ...content } = scenes[3].scroll[0];
  assert.deepEqual(scenes[2].scroll[1], { at: 0.15, ...feature });
  assert.deepEqual(scenes[3].scroll[1], { at: 0.1, ...content });
  assert.ok(scenes.every((s) => !(s.scroll || []).some((k) => "sh" in k)), "不再有慢慢捲的 sh");
});

test("狀態切換：一句話展開成兩幕（切換前、斜切到切換後），第二幕的字已經在畫面上", () => {
  const { scenes, rows } = expand([
    { shot: "hook", heading: "把想法做成真的。" },
    { shot: "toggle", heading: "切換深色／淺色模式", pill: "☾ 深色／淺色 ☀", image: "home-dark.png", after: "home.png" },
  ]);
  assert.equal(scenes.length, 3);
  assert.equal(rows.length, 2);
  const [before, after] = scenes.slice(1);
  assert.equal(before.image, "home-dark.png");
  assert.equal(before.tone, "invert");
  assert.equal(after.image, "home.png");
  assert.equal(after.transition, "wipe");
  assert.equal(after.tone, "base");
  assert.equal(after.settled, true);
  assert.equal(rows[1].start, 2);
  assert.equal(Math.round((before.seconds + after.seconds) * 100) / 100, rows[1].seconds);
});

test("舊格式（只有 kind、沒有 shot）原樣通過", () => {
  const old = { kind: "browser", seconds: 5, image: "shot-1.png", caption: "字幕" };
  const { scenes } = expand([old]);
  assert.deepEqual(scenes[0], { ...old, row: 0 });
});

test("檢查：錨點找不到是錯誤，並列出截圖裡有的字", () => {
  const { problems } = expand([{ shot: "feature", heading: "出發前判讀", image: "project.png", to: "不存在" }]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /第 1 幕.*「不存在」/);
  assert.match(problems[0], /相關作品/);
});

test("檢查：toggle 少了 after、模板名稱打錯都是錯誤", () => {
  assert.match(expand([{ shot: "toggle", heading: "a", image: "home.png" }]).problems[0], /after/);
  assert.match(expand([{ shot: "nope", heading: "a" }]).problems[0], /shot 只能是/);
});

test("檢查：標題出完後停不夠讀完會警告（3 個字要停 1 秒）", () => {
  const b = expand([{ shot: "intro", heading: "洪睦筌", image: "home.png" }, { shot: "card", heading: "曉行 Dawnline", beats: 1 }]);
  const w = lintShots(b);
  assert.ok(w.some((x) => x.row === 1 && /3 個字要停 1\.00 秒/.test(x.message)), JSON.stringify(w));
});

test("檢查：相鄰兩個手機鏡頭用同一張圖又同一個版面會警告；同一種模板連用 3 次會警告", () => {
  const b = expand([
    { shot: "content", heading: "甲", image: "home.png", to: "做過一些" },
    { shot: "content", heading: "乙", image: "home.png", to: "寫下來" },
    { shot: "content", heading: "丙", image: "project.png" },
  ]);
  const w = lintShots(b);
  assert.ok(!w.some((x) => x.row === 1 && /同一張截圖/.test(x.message)), "捲到不同段落不算重複：" + JSON.stringify(w));
  assert.ok(w.some((x) => x.row === 2 && /連續 3 幕/.test(x.message)), JSON.stringify(w));
});

test("檢查：手機鏡頭的字在截圖裡找不到、也沒寫 to，提醒畫面沒有對上這句話；toggle 的證據是切換本身，不檢查", () => {
  const w = lintShots(expand([{ shot: "content", heading: "完全無關的一句", image: "home.png" }]));
  assert.ok(w.some((x) => /對應/.test(x.message)), JSON.stringify(w));
  const t = lintShots(expand([{ shot: "toggle", heading: "切換深淺色", image: "home-dark.png", after: "home.png" }]));
  assert.ok(!t.some((x) => /對應/.test(x.message)), JSON.stringify(t));
});

test("檢查：同一種底色連續超過 3 幕會警告", () => {
  const w = lintShots(expand([1, 2, 3, 4].map((n) => ({ shot: "card", heading: "卡片" + n, tone: "base" }))));
  assert.ok(w.some((x) => x.row === 3 && /底色/.test(x.message)), JSON.stringify(w));
});

test("檢查：平均一個鏡頭超過 2.5 秒才警告節奏太慢，一個鏡頭最長 3.5 秒", () => {
  const avg = (s) => lintShots(expand([{ shot: "card", heading: "a", seconds: s }, { shot: "card", heading: "b", seconds: s }]));
  assert.ok(avg(2.6).some((x) => x.row === null && /平均一個鏡頭 2\.6 秒，太慢；快節奏平均 1–2\.5 秒/.test(x.message)), JSON.stringify(avg(2.6)));
  assert.ok(!avg(2.4).some((x) => x.row === null && /平均/.test(x.message)), "2.4 秒照新的停留時間是正常的");
  assert.ok(avg(3.6).some((x) => /3\.6 秒太長，快節奏的鏡頭最長 3\.5 秒/.test(x.message)));
  assert.ok(!avg(3.4).some((x) => /太長/.test(x.message)));
  // 16 個字的標題要停 3.17 秒：照「加 N 拍」加到讀得完（9 拍 3.6 秒）不說太長，再多才說
  const long = (beats) => lintShots(expand([{ shot: "card", heading: "一二三四五六七八九十一二三四五六", beats }])).filter((x) => x.row === 0).map((x) => x.message).join("\n");
  assert.match(long(8), /要停 3\.17 秒才讀得完；加 1 拍/);
  assert.equal(long(9), "");
  assert.match(long(10), /4 秒太長/);
});

test("狀態切換不自動銜接上一句（避免停在前一張作品卡的段落），沒寫 to 就停在頂端", () => {
  const { scenes } = expand([
    { shot: "card", heading: "做過一些有意思的事" },
    { shot: "toggle", heading: "切換深淺色", image: "home-dark.png", after: "home.png" },
  ]);
  assert.equal(scenes[1].scroll[0].y, 0);
  // 斜切那一刻兩張圖停在同一個位置；停住時完全不動
  assert.deepEqual(scenes[1].scroll.at(-1), { at: 1, y: 0 });
  assert.deepEqual(scenes[2].scroll.map(({ at, ...k }) => k), [{ y: 0 }, { y: 0 }]);
});

test("單頁網站：同一張長圖、捲到差不多的位置才警告", () => {
  const w = lintShots(expand([
    { shot: "content", heading: "甲", image: "home.png", to: "寫下來" },
    { shot: "content", heading: "乙", image: "home.png", to: "寫下來" },
  ]));
  assert.ok(w.some((x) => x.row === 1 && /同一張截圖/.test(x.message)), JSON.stringify(w));
});

test("findAnchor：完全相同優先，其次是錨點包含整句，最後才是被包含", () => {
  const list = [{ text: "日出", y: 0.1 }, { text: "日出與日落", y: 0.3 }, { text: "日出與日落與紫外線指數說明", y: 0.5 }];
  assert.equal(findAnchor(list, "日出與日落").y, 0.3);
  assert.equal(findAnchor(list, "日出與日落與紫外線").y, 0.5);
  assert.equal(findAnchor(list, "看日出").y, 0.1);
});

test("findAnchor：給了 below 就挑那個位置以下最近、最符合的；下面都沒有才退回整頁最符合的", () => {
  const list = anchors["dup.png"];
  assert.equal(findAnchor(list, "AI assistant").y, 0.062);
  assert.equal(findAnchor(list, "AI assistant", { below: 0.6 }).y, 0.649);
  assert.equal(findAnchor(list, "贊助", { below: 0.6 }).y, 0.2);
  // 下面只有比較弱的比對（錨點只是這段字的一部分）時，不拿它換掉上面完全相同的那個
  const weak = [{ text: "One-click setup", y: 0.3 }, { text: "Setup", y: 0.8 }];
  assert.equal(findAnchor(weak, "One-click setup", { below: 0.5 }).y, 0.3);
});

test("anchorMatches：只列跟最符合的那個同一級的錨點（完全相同、包含、被包含），片段不算重複", () => {
  assert.deepEqual(anchorMatches(anchors["dup.png"], "AI assistant").map((a) => a.y), [0.062, 0.649]);
  const list = [{ text: "Installer size and memory use", y: 0.41 }, { text: "Installer", y: 0.45 }, { text: "memory", y: 0.48 }];
  assert.deepEqual(anchorMatches(list, "Installer size and memory use").map((a) => a.y), [0.41]);
});

test("重複的錨點：to 有好幾個符合時，從 from 往下找；沒寫 from 也沒銜接時捲到最上面並提醒", () => {
  const withFrom = expand([
    { shot: "hook", heading: "開場" },
    { shot: "feature", heading: "AI 幫你起草 SQL", image: "dup.png", from: "Main features", to: "AI assistant" },
  ]);
  assert.equal(withFrom.scenes[1].scroll.at(-1).a, 0.649);
  assert.deepEqual(lintShots(withFrom).filter((w) => /個地方符合/.test(w.message)), []);

  const bare = expand([
    { shot: "hook", heading: "開場" },
    { shot: "feature", heading: "AI 幫你起草 SQL", image: "dup.png", to: "AI assistant" },
  ]);
  assert.equal(bare.scenes[1].scroll.at(-1).a, 0.062);
  const w = lintShots(bare).filter((x) => /個地方符合/.test(x.message));
  assert.equal(w.length, 1, JSON.stringify(lintShots(bare)));
  assert.equal(w[0].row, 1);
  assert.match(w[0].message, /第 2 幕：to「AI assistant」在 dup\.png 有 2 個地方符合（0\.062、0\.649），會捲到 0\.062；/);
  assert.match(w[0].message, /from/);
});

test("重複的錨點：上一句也在這張截圖上時，從上一句的位置往下找", () => {
  const { scenes, rows } = expand([
    { shot: "hook", heading: "Main features" },
    { shot: "feature", heading: "AI 幫你起草 SQL", image: "dup.png", to: "AI assistant" },
  ]);
  assert.equal(scenes[1].scroll[0].a, 0.6);
  assert.equal(scenes[1].scroll.at(-1).a, 0.649);
  assert.deepEqual(lintShots({ rows, beat: 0.4 }).filter((w) => /個地方符合/.test(w.message)), []);
});

test("findAnchor：重複的字都在起點上面時挑起點上面最近的（往回捲最少）；包含那一級也照位置挑，不比字長", () => {
  assert.equal(findAnchor(anchors["dup.png"], "AI assistant", { below: 0.7 }).y, 0.649);
  const list = [{ text: "Easy setup wizard tool", y: 0.2 }, { text: "Quick setup guide", y: 0.5 }, { text: "Setup now", y: 0.8 }];
  assert.equal(findAnchor(list, "setup", { below: 0.3 }).y, 0.5);
});

test("重複的錨點：都在起點上面時提醒會往回捲；沒有起點時提醒寫出實際捲到哪；from 重複時另外說", () => {
  const up = expand([
    { shot: "hook", heading: "開場" },
    { shot: "feature", heading: "AI 幫你起草 SQL", image: "dup.png", from: "頁尾聯絡我們", to: "AI assistant" },
  ]);
  assert.equal(up.scenes[1].scroll.at(-1).a, 0.649);
  assert.ok(lintShots(up).some((w) => /都在起點 0\.9 上面，手機會往回捲到 0\.649/.test(w.message)), JSON.stringify(lintShots(up)));

  const list = { "setup.png": [{ text: "Easy setup wizard tool", y: 0.2 }, { text: "Setup now", y: 0.8 }] };
  const bare = expandShots(board([{ shot: "hook", heading: "開場" }, { shot: "feature", heading: "一鍵設定", image: "setup.png", to: "setup" }]), { anchorsOf: (img) => list[img] || null });
  assert.ok(lintShots(bare).some((w) => /會捲到 0\.8；/.test(w.message)), JSON.stringify(lintShots(bare)));

  const dupFrom = expand([
    { shot: "hook", heading: "開場" },
    { shot: "feature", heading: "AI 幫你起草 SQL", image: "dup.png", from: "AI assistant", to: "頁尾聯絡我們" },
  ]);
  assert.ok(lintShots(dupFrom).some((w) => /from「AI assistant」/.test(w.message)), JSON.stringify(lintShots(dupFrom)));
});

test("重複的錨點：狀態切換後的截圖用它自己的 from 位置往下找", () => {
  const { scenes } = expand([
    { shot: "hook", heading: "開場" },
    { shot: "toggle", heading: "切換深淺色", image: "dup.png", after: "dup-after.png", from: "Main features", to: "AI assistant" },
  ]);
  assert.equal(scenes[1].scroll[0].a, 0.649);
  assert.deepEqual(scenes[2].scroll[0], { at: 0, a: 0.35 }, "切換後從自己的 from 位置開始");
});

test("作品卡：寫了 align: center 就帶給 player（卡片與字整組置中），沒寫就不帶", () => {
  const { scenes } = expand([
    { shot: "card", heading: "曉行 Dawnline", align: "center" },
    { shot: "card", heading: "Weather Board" },
  ]);
  assert.equal(scenes[0].align, "center");
  assert.equal(scenes[1].align, undefined);
});

test("stat：拆解數字的前後綴、小數位與千分位；看不懂的字回傳 null", async () => {
  const { parseStat } = await import("./shots.mjs");
  assert.deepEqual(parseStat("1,534"), { prefix: "", to: 1534, decimals: 0, group: true, suffix: "" });
  assert.deepEqual(parseStat("6,000+"), { prefix: "", to: 6000, decimals: 0, group: true, suffix: "+" });
  assert.deepEqual(parseStat("96.8%"), { prefix: "", to: 96.8, decimals: 1, group: false, suffix: "%" });
  assert.deepEqual(parseStat("$1.2M"), { prefix: "$", to: 1.2, decimals: 1, group: false, suffix: "M" });
  assert.deepEqual(parseStat("4.8 分"), { prefix: "", to: 4.8, decimals: 1, group: false, suffix: " 分" });
  assert.equal(parseStat("很多"), null);
  assert.equal(parseStat("1 到 3"), null);
});

test("stat：展開成 stat 幕，預設 6 拍、深色底、從 0 開始跳（start 可以改）；value 看不懂或沒寫時報錯", () => {
  const { scenes, problems } = expand([
    { shot: "hook", heading: "去哪吃好" },
    { shot: "stat", value: "1,534", heading: "個地點" },
    { shot: "stat", value: "96.8%", start: 50, heading: "好評", tone: "accent" },
  ]);
  assert.deepEqual(problems, []);
  assert.equal(scenes[1].kind, "stat");
  assert.equal(scenes[1].seconds, 2.4);
  assert.equal(scenes[1].tone, "invert");
  assert.deepEqual(scenes[1].count, { prefix: "", to: 1534, decimals: 0, group: true, suffix: "", from: 0 });
  assert.equal(scenes[2].count.from, 50);

  assert.match(expand([{ shot: "stat", value: "很多", heading: "使用者" }]).problems.join(), /看不懂/);
  assert.match(expand([{ shot: "stat", heading: "使用者" }]).problems.join(), /少了 value/);
});

test("stat：數字跳完（0.1＋0.9 秒）後要停夠讀完說明，3 拍太短會提醒；預設 6 拍", () => {
  const short = expand([{ shot: "stat", value: "1,534", heading: "個地點", beats: 3 }]);
  assert.match(lintShots(short).map((w) => w.message).join(), /只停 0\.20 秒/);
  const ok = expand([{ shot: "stat", value: "1,534", heading: "個地點" }]);
  assert.equal(lintShots(ok).filter((w) => w.row === 0).length, 0);
});

test("stat：說明用 \\n 分成幾行時，每行間隔也算進完整出現的時間", () => {
  // 說明到第 4 行才會比數字晚出完
  const many = expand([{ shot: "stat", value: "1,534", heading: "一\n二\n三\n四\n五", beats: 6 }]);
  const one = expand([{ shot: "stat", value: "1,534", heading: "一二三四五", beats: 6 }]);
  const left = (r) => lintShots(r).map((w) => w.message).join();
  assert.equal(left(one), "");
  assert.match(left(many), /只停/);
});

test("stat：sub 帶給播放器，排在說明最後一行之後出現，完整出現時間和閱讀量都算進去", () => {
  const withSub = expand([{ shot: "stat", value: "96.3%", heading: "一\n二\n三", sub: "vs grep-and-read" }]);
  const noSub = expand([{ shot: "stat", value: "96.3%", heading: "一\n二\n三" }]);
  assert.equal(withSub.scenes[0].sub, "vs grep-and-read");
  // 有 sub 時算到 sub 出完（說明最後一行進場後再 TIMING.stat.subGap＋subDur），比數字跳完晚
  assert.equal(withSub.rows[0].fullIn, 1.25);
  assert.equal(noSub.rows[0].fullIn, 1);
  // sub 是輔助說明，跟小標一樣算進 extraUnits
  assert.equal(withSub.rows[0].extraUnits, 2);
  assert.equal(noSub.rows[0].extraUnits, 0);
  // sub 太長時，提醒要說得出是副標太多，修法才做得到
  const long = expand([{ shot: "stat", value: "96.3%", heading: "個地點", sub: "一二三四五六七八九十一二三四五六七八九十" }]);
  assert.match(lintShots(long).map((w) => w.message).join(), /小標、標籤、副標 20 個）.*刪掉小標、標籤或副標/);
});

test("phoneScale：寫了就帶給播放器（只作用在那一幕），沒寫就不帶", () => {
  const { scenes } = expand([
    { shot: "feature", heading: "曉行 Dawnline", image: "project.png", phoneScale: 0.85 },
    { shot: "content", heading: "寫下來，才算真的想過。", image: "home.png" },
  ]);
  assert.equal(scenes[0].phoneScale, 0.85);
  assert.equal("phoneScale" in scenes[1], false);
});

test("閱讀量：中文一字一個、英文與數字一個詞一個，粗體記號與標點不算", () => {
  assert.equal(readingUnits("上傳照片，\n**先 AI 試穿**"), 8);
  assert.equal(readingUnits("曉行 Dawnline"), 3);
  assert.equal(readingUnits("AI STYLING", ["上傳照片", "腰帶"]), 8);
  assert.equal(readingUnits(undefined, []), 0);
  // 0.5 秒看到字，再每秒讀 6 個字：1 字 0.67 秒、6 字 1.5 秒、12 字 2.5 秒
  assert.equal(holdNeeded(0), 0.5);
  assert.equal(holdNeeded(1), 0.67);
  assert.equal(holdNeeded(6), 1.5);
  assert.equal(holdNeeded(12), 2.5);
});

test("停留時間照字數算：字多的標題停不夠時，提醒要加幾拍", () => {
  const long = expand([{ shot: "content", heading: "選方案、預約付款、到店體驗一次搞定", image: "home.png", beats: 3, to: "x" }]);
  const msg = lintShots(long).filter((w) => w.row === 0).map((w) => w.message).join();
  assert.match(msg, /15 個字要停 3\.00 秒才讀得完；加 \d+ 拍/);
  // 同一句給夠拍數就不提醒停留時間
  const ok = expand([{ shot: "content", heading: "選方案、預約付款、到店體驗一次搞定", image: "home.png", beats: 9, to: "x" }]);
  assert.doesNotMatch(lintShots(ok).map((w) => w.message).join(), /讀得完/);
  // 小標算半個字：4 個字＋4 個字的小標＝6 個字，要停 1.5 秒
  const kicker = expand([{ shot: "card", heading: "一二三四", kicker: "五六七八", beats: 3 }]);
  assert.match(lintShots(kicker).filter((w) => w.row === 0).map((w) => w.message).join(), /4 個字加上小標、標籤、副標要停 1\.50 秒才讀得完/);
});

test("一幕只講一件事：標題太長、或標題加小標與標籤總共超過 16 個字就提醒；名字加技術標籤這種短的不算", () => {
  const dense = expand([{ shot: "feature", kicker: "AI STYLING", heading: "上傳照片，\n**先 AI 試穿**", tags: ["上傳照片", "腰帶", "情侶", "收藏"], image: "home.png", to: "x", beats: 8 }]);
  assert.match(lintShots(dense).map((w) => w.message).join(), /這一幕字太多（標題 8 個字，小標、標籤、副標 12 個）/);
  const long = expand([{ shot: "hook", heading: "第一次穿和服也可以很從容的旅程體驗開始" }]);
  assert.match(lintShots(long).map((w) => w.message).join(), /標題 19 個字，快節奏一眼讀不完/);
  const named = expand([{ shot: "feature", kicker: "01 / AI・2026", heading: "曉行 Dawnline", tags: ["GPX", "Next.js", "TypeScript", "Strava API", "Weather"], image: "home.png", to: "x" }]);
  assert.doesNotMatch(lintShots(named).map((w) => w.message).join(), /字太多/);
  // 結尾放名字、網址，不算
  const outro = expand([{ shot: "outro", heading: "穿上一段屬於你的日本旅程，從東京到京都的和服體驗" }]);
  assert.doesNotMatch(lintShots(outro).map((w) => w.message).join(), /一眼讀不完/);
});

test("口述簡報：slide-title、slide-points 展開成 title、points 幕，帶著旁白算好的秒數、條列時間與字幕", () => {
  const subs = [{ at: 0.4, end: 3, text: "本週完成三件事。" }];
  const { scenes, rows, problems } = expand([
    { shot: "slide-title", heading: "第 48 週進度", kicker: "產品組週報", narration: "這是第 48 週的進度。", seconds: 4.2, subs },
    { shot: "slide-points", heading: "本週完成", kicker: "01 — 本週", items: ["首頁改版", "付款修正"], narration: "本週完成三件事。", seconds: 9.5, itemsAt: [1, 2.5], subs, wave: { at: 0.4, step: 0.05, levels: [0, 1] } },
  ]);
  assert.deepEqual(problems, []);
  assert.deepEqual(scenes.map((s) => [s.kind, s.seconds]), [["title", 4.2], ["points", 9.5]]);
  assert.deepEqual(scenes[1].items, ["首頁改版", "付款修正"]);
  assert.deepEqual(scenes[1].itemsAt, [1, 2.5]);
  assert.deepEqual(scenes[1].subs, subs);
  assert.deepEqual(scenes[1].wave, { at: 0.4, step: 0.05, levels: [0, 1] }, "聲波資料原樣帶給播放器");
  assert.equal(scenes[0].wave, undefined);
  assert.equal(scenes[1].kicker, "01 — 本週");
  assert.ok(rows.every((r) => r.narrated));
  assert.deepEqual(lintShots({ rows, beat: 0.4 }), [], "旁白頁不套快節奏的規則（最長 3.5 秒、平均 1–2.5 秒）");
});

test("口述簡報：slide-image 展開成 image 幕，帶著簡報圖、旁白算好的秒數、字幕與聲波", () => {
  const subs = [{ at: 0.4, end: 3, text: "第二季營收成長兩成。" }];
  const wave = { at: 0.4, step: 0.05, levels: [0, 1] };
  const { scenes, rows, problems } = expand([
    { shot: "slide-title", heading: "第二季回顧", narration: "這是第二季回顧。", seconds: 4 },
    { shot: "slide-image", heading: "營收", image: "deck/page-02.png", narration: "第二季營收成長兩成。", seconds: 6.2, subs, wave },
  ]);
  assert.deepEqual(problems, []);
  assert.deepEqual(scenes.map((s) => [s.kind, s.seconds]), [["title", 4], ["image", 6.2]]);
  assert.equal(scenes[1].image, "deck/page-02.png");
  assert.deepEqual(scenes[1].subs, subs);
  assert.deepEqual(scenes[1].wave, wave);
  assert.equal(scenes[1].shot, "slide-image");
  assert.deepEqual(rows[1].image, "deck/page-02.png", "面板與縮圖用 rows 的 image 找這一頁的圖");
  assert.ok(rows.every((r) => r.narrated));
  assert.deepEqual(lintShots({ rows, beat: 0.5 }), []);
});

test("口述簡報：slide-image 少了 image 要說", () => {
  assert.match(expand([{ shot: "slide-image", heading: "營收", narration: "x", seconds: 3 }]).problems.join(), /少了 image/);
});

test("口述簡報：條列頁少了 items、多於 5 項都要說", () => {
  assert.match(expand([{ shot: "slide-points", heading: "本週", narration: "x", seconds: 3 }]).problems.join(), /少了 items/);
  const many = expand([{ shot: "slide-points", heading: "本週", items: ["1", "2", "3", "4", "5", "6"], narration: "x", seconds: 3 }]);
  assert.match(lintShots(many).map((w) => w.message).join(), /6 項.*最多 5 項/);
});

test("口述簡報版型：數字頁展開成 number 幕，value 照 stat 的格式跳動、從 before 的數字開始；看不懂的數字要說", () => {
  const { scenes, rows, problems } = expand([
    { shot: "slide-number", kicker: "02 — 成效", heading: "Dashboard 載入時間", before: "4 秒", value: "1.2 秒", narration: "從 4 秒降到 1.2 秒。", seconds: 6, beforeAt: 1.1, valueAt: 2.4 },
  ]);
  assert.deepEqual(problems, []);
  assert.equal(scenes[0].kind, "number");
  assert.equal(scenes[0].value, "1.2 秒");
  assert.equal(scenes[0].before, "4 秒");
  assert.deepEqual(scenes[0].count, { prefix: "", to: 1.2, decimals: 1, group: false, suffix: " 秒", from: 4 });
  assert.deepEqual([scenes[0].beforeAt, scenes[0].valueAt], [1.1, 2.4], "念到 before、value 的時間原樣帶給播放器");
  assert.equal(scenes[0].narrated, true, "播放器照 narrated 畫頁尾、分頁進度");
  assert.ok(rows[0].narrated);

  const alone = expand([{ shot: "slide-number", heading: "新增會員", value: "1,534", narration: "x", seconds: 3 }]).scenes[0];
  assert.equal(alone.count.from, 0, "沒有 before 時從 0 開始跳");
  assert.equal(alone.before, undefined);
  assert.match(expand([{ shot: "slide-number", heading: "a", value: "很多", narration: "x", seconds: 3 }]).problems.join(), /value「很多」看不懂/);
  assert.match(expand([{ shot: "slide-number", heading: "a", value: "1.2 秒", before: "四秒", narration: "x", seconds: 3 }]).problems.join(), /before「四秒」看不懂/, "before 不會悄悄從 0 開始跳");
  assert.match(expand([{ shot: "slide-number", heading: "a", narration: "x", seconds: 3 }]).problems.join(), /少了 value/);
});

test("timelineNode：全形冒號前是日期；半形冒號在數字中間（10:30）不算；沒有冒號整項是事項", () => {
  assert.deepEqual(timelineNode("週一：串接 Stripe"), { date: "週一", text: "串接 Stripe" });
  assert.deepEqual(timelineNode("週五: 交付"), { date: "週五", text: "交付" });
  assert.deepEqual(timelineNode("10:30：開會"), { date: "10:30", text: "開會" });
  assert.deepEqual(timelineNode("12/9 10:30 上線"), { date: "", text: "12/9 10:30 上線" });
  assert.deepEqual(timelineNode("2025: 上線"), { date: "2025", text: "上線" }, "只有一邊是數字的半形冒號照拆");
  assert.deepEqual(timelineNode("Q3:交付"), { date: "Q3", text: "交付" });
  assert.deepEqual(timelineNode("之後再說"), { date: "", text: "之後再說" });
  assert.deepEqual(timelineNode("說明：A：B"), { date: "說明", text: "A：B" }, "只拆第一個冒號，後面的冒號照原樣");
});

test("口述簡報版型：時間軸頁展開成 timeline 幕，節點最多 5 個、至少 2 個", () => {
  const { scenes, problems } = expand([
    { shot: "slide-timeline", heading: "下週計畫", items: ["週一：串接 Stripe", "週五：交付測試版"], narration: "週一串接，週五交付。", seconds: 5, itemsAt: [0.5, 2] },
  ]);
  assert.deepEqual(problems, []);
  assert.equal(scenes[0].kind, "timeline");
  assert.deepEqual(scenes[0].items, ["週一：串接 Stripe", "週五：交付測試版"]);
  assert.deepEqual(scenes[0].itemsAt, [0.5, 2]);
  assert.deepEqual(scenes[0].nodes, [{ date: "週一", text: "串接 Stripe" }, { date: "週五", text: "交付測試版" }], "日期與事項由 timelineNode 拆好給播放器");
  assert.match(expand([{ shot: "slide-timeline", heading: "a", narration: "x", seconds: 3 }]).problems.join(), /少了 items/);
  const many = expand([{ shot: "slide-timeline", heading: "a", items: ["1", "2", "3", "4", "5", "6"], narration: "x", seconds: 3 }]);
  assert.match(lintShots(many).map((w) => w.message).join(), /時間軸有 6 個節點，最多 5 個/);
  const one = expand([{ shot: "slide-timeline", heading: "a", items: ["1"], narration: "x", seconds: 3 }]);
  assert.match(lintShots(one).map((w) => w.message).join(), /時間軸只有 1 個節點/);
});

test("口述簡報版型：進度環頁展開成 ring 幕，value 寫成「8／10」或「80%」，算出比例；超過 100% 或看不懂要說", () => {
  const ring = (value) => expand([{ shot: "slide-progress", heading: "本季目標", value, narration: "x", seconds: 3 }]);
  assert.deepEqual(ring("8／10").problems, []);
  assert.equal(ring("8／10").scenes[0].kind, "ring");
  assert.equal(ring("8／10").scenes[0].ratio, 0.8);
  assert.equal(ring("3/4").scenes[0].ratio, 0.75);
  assert.equal(ring("80%").scenes[0].ratio, 0.8);
  assert.equal(ring("12.5%").scenes[0].ratio, 0.125);
  assert.match(ring("12/10").problems.join(), /value「12\/10」.*0% 到 100%/);
  assert.match(ring("快完成了").problems.join(), /value「快完成了」看不懂/);
  assert.match(expand([{ shot: "slide-progress", heading: "a", narration: "x", seconds: 3 }]).problems.join(), /少了 value/);
});

test("口述簡報版型：引言頁展開成 quote 幕，heading 是引言、by 是說話的人", () => {
  const { scenes, problems } = expand([{ shot: "slide-quote", heading: "這版快多了", by: "小美（客服）", narration: "小美說，這版快多了。", seconds: 4 }]);
  assert.deepEqual(problems, []);
  assert.equal(scenes[0].kind, "quote");
  assert.equal(scenes[0].by, "小美（客服）");
  assert.match(expand([{ shot: "slide-quote", heading: "a", narration: "x", seconds: 3 }]).problems.join(), /少了 by/);
});

test("口述簡報版型：同一種新版型最多用兩次、不連續用；引言最多 30 字；條列頁不受限", () => {
  const page = (shot, extra = {}) => ({ shot, heading: "a", narration: "x", seconds: 3, ...extra });
  const num = (v) => page("slide-number", { value: v });
  const msgs = (scenes) => lintShots(expand(scenes)).map((w) => w.message).join("\n");
  assert.equal(msgs([num("1"), page("slide-points", { items: ["a"] }), num("2")]), "", "隔開的兩次可以");
  assert.match(msgs([num("1"), page("slide-points", { items: ["a"] }), num("2"), page("slide-points", { items: ["b"] }), num("3")]), /第 5 幕：數字頁用了 3 次，同一種最多 2 次/);
  assert.match(msgs([num("1"), num("2")]), /第 2 幕：跟前一頁都是數字頁/);
  const points = Array.from({ length: 4 }, () => page("slide-points", { items: ["a"] }));
  assert.equal(msgs(points), "", "條列頁可以連續、可以很多次");
  assert.match(msgs([page("slide-quote", { by: "Amy", heading: "這".repeat(31) })]), /引言 31 個字，最多 30 字/);
});

test("手機捲到 to 之後要停夠：to 的字算一半，預設拍數放得下短的 to；長的照「加 N 拍」加完不說太長；toggle 整幕停在 to，不算", () => {
  const list = { "p.png": [{ text: "定價方案", y: 0.5, box: [40, 1000, 200, 40] }, { text: "一二三四五六七八九十一二", y: 0.7, box: [40, 1400, 300, 40] }] };
  const pages = { "p.png": { width: 400, height: 2000 } };
  const lint = (scenes) => {
    const r = expandShots(board(scenes), { anchorsOf: (img) => list[img] || null, pageOf: (img) => pages[img] || null });
    return lintShots(r).filter((w) => w.row === 0).map((w) => w.message).join("\n");
  };
  // 定價方案 4 個字算 2 個：要停 0.83 秒；feature 5 拍（2 秒）一半時間到 to，停 1 秒
  assert.equal(lint([{ shot: "feature", heading: "看", image: "p.png", to: "定價方案" }]), "");
  // 12 個字算 6 個：要停 1.5 秒，只停 1 秒
  const long = { shot: "feature", heading: "看", image: "p.png", to: "一二三四五六七八九十一二" };
  assert.match(lint([long]), /第 1 幕：手機捲到 to 之後只停 1\.00 秒，「一二三四五六七八九十一二」要停 1\.50 秒才看得清楚；加 3 拍（beats \+3）/);
  // 加到 8 拍（3.2 秒）停 1.6 秒，不提醒；9 拍超過 3.5 秒又不是讀完需要的，說太長
  assert.equal(lint([{ ...long, beats: 8 }]), "");
  assert.match(lint([{ ...long, beats: 9 }]), /太長/);
  // 更長的 to 要停超過 3.5 秒才看得完：停到看完為止不說太長（20 個字算 10 個，要停 2.17 秒，11 拍）
  list["p.png"].push({ text: "二十個字的段落標題二十個字的段落標題甲乙", y: 0.8, box: [40, 1600, 300, 40] });
  assert.equal(lint([{ ...long, to: "二十個字的段落標題二十個字的段落標題甲乙", beats: 11 }]), "");
  // toggle 前後兩半都停在 to，不檢查（20 個字要停 2.17 秒，toggle 的半幕停不到也不說）
  assert.doesNotMatch(lint([{ shot: "toggle", heading: "看", image: "p.png", after: "p.png", to: "二十個字的段落標題二十個字的段落標題甲乙" }]), /捲到 to 之後/);
  // 錨點檔沒有 box（舊格式）：畫面檢查量不了，停住秒數照樣檢查
  list["old.png"] = [{ text: "一二三四五六七八九十一二", y: 0.7 }];
  assert.match(lint([{ ...long, image: "old.png" }]), /只停 1\.00 秒/);
  // blur 轉場（feature 接在手機鏡頭後面）：動畫晚 0.12 秒開始，停住的時間要扣掉。定價方案要停 0.83 秒，5 拍只停 0.88 秒還夠；
  // 12 個字的 to 8 拍停 1.48 秒不夠 1.5 秒，要 9 拍
  const second = (scenes) => {
    const r = expandShots(board(scenes), { anchorsOf: (img) => list[img] || null, pageOf: (img) => pages[img] || null });
    return lintShots(r).filter((w) => w.row === 1).map((w) => w.message).join("\n");
  };
  const first = { shot: "content", heading: "先看", image: "p.png" };
  assert.equal(second([first, { shot: "feature", heading: "看", image: "p.png", to: "定價方案" }]), "");
  assert.match(second([first, { ...long, beats: 8 }]), /只停 1\.48 秒.*加 1 拍（beats \+1）/);
  assert.doesNotMatch(second([first, { ...long, beats: 9 }]), /捲到 to 之後|太長/);
});

test("手機幕寫了 to：記下 look（錨點佔截圖的比例、到達 to 的時間），給算出來的畫面檢查用；沒有頁面寬高或沒寫 to 時不記", () => {
  const list = { "p.png": [{ text: "頁首", y: 0.01, box: [0, 10, 100, 20] }, { text: "定價方案", y: 0.5, box: [40, 1000, 200, 40] }, { text: "免費試用", y: 0.6, box: [40, 1180, 120, 60], textBox: [60, 1200, 80, 20], click: true }] };
  const pages = { "p.png": { width: 400, height: 2000 } };
  const run = (scenes, pageOf = (img) => pages[img] || null) => expandShots(board(scenes), { anchorsOf: (img) => list[img] || null, pageOf }).scenes;
  const box = [0.1, 0.5, 0.6, 0.52];
  for (const [shot, at] of [["intro", 0.5], ["feature", 0.5], ["content", 0.5], ["cta", 0.45]]) {
    const [s] = run([{ shot, heading: "看定價", image: "p.png", to: "定價方案" }]);
    assert.deepEqual(s.look, { text: "定價方案", at, box }, shot);
  }
  // 按鈕：看字本身的框（textBox），不看整顆按鈕，字太小的檢查才量得準
  assert.deepEqual(run([{ shot: "feature", heading: "試用", image: "p.png", to: "免費試用" }])[0].look.box, [0.15, 0.6, 0.35, 0.61]);
  const halves = run([{ shot: "toggle", heading: "切換", image: "p.png", after: "p.png", to: "定價方案" }]);
  assert.deepEqual(halves.map((h) => h.look), [{ text: "定價方案", at: 0, box }, { text: "定價方案", at: 0, box }]);
  assert.equal(run([{ shot: "feature", heading: "看定價", image: "p.png" }])[0].look, undefined, "沒寫 to");
  assert.equal(run([{ shot: "feature", heading: "看定價", image: "p.png", to: "定價方案" }], () => null)[0].look, undefined, "沒有頁面寬高");
  assert.ok(!("look" in run([{ shot: "toggle", heading: "切換", image: "p.png", after: "p.png" }])[0]), "toggle 沒寫 to 不留空欄位");
  // 切換後的截圖找不到 to：後半段沿用前半的位置捲，但不能拿前一張的錨點去量後一張（會多報一條捲過頭）
  list["q.png"] = [{ text: "頁首", y: 0.01, box: [0, 10, 100, 20] }];
  pages["q.png"] = { width: 400, height: 4000 };
  const missing = run([{ shot: "toggle", heading: "切換", image: "p.png", after: "q.png", to: "定價方案" }]);
  assert.deepEqual(missing[0].look, { text: "定價方案", at: 0, box }, "前半照常");
  assert.ok(!("look" in missing[1]), "後半找不到 to 不記 look");
  // 換行的錨點把行數帶給畫面檢查（量一行多高）
  list["r.png"] = [{ text: "兩行的標題", y: 0.5, box: [40, 1000, 200, 80], lines: 2 }];
  pages["r.png"] = { width: 400, height: 2000 };
  assert.equal(run([{ shot: "feature", heading: "看", image: "r.png", to: "兩行的標題" }])[0].look.lines, 2);
});

test("numberBox：stat 的 value 寫在截圖那段字的哪裡；不管千分位、大小寫、單位前的空白，要是完整的數字", () => {
  // 照 capture.mjs 的寫法記每個數字：框的 x 用第幾個數字代替
  const box = (text, value) => {
    const nums = [...text.matchAll(/[$¥€£]?\d+(?:,\d{3})*(?:\.\d+)?[+%％×°]?/g)].map((m, i) => ({ text: m[0], box: [i, 0, 10, 10] }));
    return numberBox({ text, nums }, value)?.[0] ?? null;
  };
  assert.equal(box("50+ data sources", "50+"), 0);
  assert.equal(box("Over 6000+ users", "6,000+"), 0);
  assert.equal(box("6,000+ users", "6000+"), 0);
  assert.equal(box("96.8% uptime", "96.8%"), 0);
  assert.equal(box("Raised $1.2m", "$1.2M"), 0, "不管大小寫");
  assert.equal(box("降到 1.2秒", "1.2 秒"), 0, "單位前的空白");
  assert.equal(box("Top 10 50+ sources", "50+"), 1, "前面有別的數字");
  assert.equal(box("Since 2024, 50+ tools", "50+"), 1, "前一個數字後面的逗號不是千分位");
  assert.equal(box("50 of 50+ tools", "50+"), 1, "寫法一樣的優先");
  assert.equal(box("50+ data sources", "5"), null, "5 不在 50+ 裡");
  assert.equal(box("96.8% uptime", "96"), null, "96 不是 96.8");
  assert.equal(box("50.5% faster", "50"), null);
  assert.equal(box("6,000 users", "6"), null, "6 不是 6,000");
  assert.equal(box("v1.96.8% faster", "96.8%"), null, "前面接著小數點");
  assert.equal(box("v1.2.3 released", "1.2"), null, "後面接著小數點");
  assert.equal(box("5 more", "5M"), null, "單位要整個一樣");
  assert.equal(box("50 sources", "50+"), null, "截圖上沒有 +");
  assert.equal(box("沒有數字", "沒有"), null);
  assert.equal(numberBox({ text: "50+ data sources" }, "50+"), null, "舊的錨點檔沒記數字的位置");
});

test("換鏡頭交棒：上一幕手機停在 to 時，數字寫在 to 裡的 stat 改用 iris 並交棒；作品卡的 zoom、結尾的 iris 也交棒；對不上、寫了轉場或 irisFrom、量不到 to 時照舊", () => {
  const list = { "p.png": [{ text: "50+ 種資料來源", y: 0.3, box: [40, 600, 200, 30], nums: [{ text: "50+", box: [40, 600, 40, 30] }] }, { text: "支援的資料庫", y: 0.5, box: [40, 1000, 200, 30] }, { text: "聯絡我們", y: 0.8, box: [40, 1600, 120, 30] }] };
  const pages = { "p.png": { width: 400, height: 2000 } };
  const run = (scenes, pageOf = (img) => pages[img] || null) => expandShots(board(scenes), { anchorsOf: (img) => list[img] || null, pageOf }).scenes;
  const phone = { shot: "feature", heading: "看", image: "p.png", to: "50+ 種資料來源" };
  const stat = { shot: "stat", heading: "種資料來源", value: "50+" };
  const pick = (s) => ({ transition: s.transition, handoff: s.handoff });
  assert.deepEqual(pick(run([phone, stat])[1]), { transition: "iris", handoff: [0.1, 0.3, 0.2, 0.315] }, "從那個數字的框接，不是整段 to");
  assert.deepEqual(pick(run([{ ...phone, to: "種資料來源" }, stat])[1]).transition, "iris", "to 只寫了一部分，截圖上那段字有這個數字");
  assert.deepEqual(pick(run([{ ...phone, to: "50+ 種支援的資料庫" }, stat])[1]), { transition: "cut", handoff: undefined }, "to 寫了數字，但對到的那段字沒有");
  assert.deepEqual(pick(run([phone, { ...stat, value: "12" }])[1]), { transition: "cut", handoff: undefined }, "數字不在 to 裡：照原本的硬切");
  assert.deepEqual(pick(run([phone, { ...stat, transition: "fade" }])[1]), { transition: "fade", handoff: undefined }, "寫了轉場就照寫的");
  assert.deepEqual(pick(run([phone, stat], () => null)[1]), { transition: "cut", handoff: undefined }, "量不到 to 的位置");
  assert.deepEqual(pick(run([{ shot: "hook", heading: "50+" }, stat])[1]), { transition: "push", handoff: undefined }, "上一幕不是手機：照開場後的 push");
  assert.deepEqual(pick(run([phone, { shot: "card", heading: "作品", label: "A" }])[1]), { transition: "zoom", handoff: [0.1, 0.3, 0.6, 0.315] });
  const cta = { shot: "cta", heading: "來用", image: "p.png", to: "聯絡我們" };
  assert.deepEqual(pick(run([cta, { shot: "outro", heading: "GoNavi" }])[1]), { transition: "iris", handoff: [0.1, 0.8, 0.4, 0.815] });
  assert.deepEqual(pick(run([cta, { shot: "outro", heading: "GoNavi", irisFrom: { x: 0.2, y: 0.2 } }])[1]), { transition: "iris", handoff: undefined }, "寫了 irisFrom 就照寫的");
  assert.deepEqual(pick(run([{ shot: "feature", heading: "看", image: "p.png" }, { shot: "outro", heading: "GoNavi" }])[1]), { transition: "iris", handoff: undefined }, "上一幕沒寫 to");
});

test("點一下：to 是連結或按鈕時，手機停好 0.2 秒後點在字的右下角；按下去後剩不到 0.5 秒時不點並提醒加拍；不能點、寫 tap: false、toggle 都不點", () => {
  const list = [{ text: "立即下載", y: 0.5, box: [40, 1000, 200, 40], click: true, textBox: [100, 1010, 80, 20] }, { text: "主要功能", y: 0.3, box: [40, 600, 200, 30] }];
  const expand = (over, page = { width: 400, height: 2000 }) => expandShots(board([{ shot: "hook", heading: "開場" }, { shot: "card", heading: "作品", label: "A" }, { shot: "feature", heading: "看", image: "p.png", to: "立即下載", seconds: 2, ...over }]), { anchorsOf: () => list, pageOf: () => page });
  const run = (...args) => expand(...args).scenes[2].tap;
  const notes = (over) => lintShots(expand(over)).map((w) => w.message ?? w).filter((m) => m.includes("演點一下"));
  assert.deepEqual(run({}), { at: 1.2, x: 0.45, y: 0.515 }, "一半時間停好、再 0.2 秒；點在字的右下角，不是整個按鈕的");
  assert.deepEqual(notes({}), []);
  assert.equal(run({ seconds: 1.6 }), undefined, "blur 晚 0.12 秒開始：按下去後只剩 0.48 秒");
  assert.match(notes({ seconds: 1.6 })[0], /「立即下載」.*加 1 拍/);
  assert.equal(run({ seconds: 1.6, transition: "cut" })?.at, 1, "硬切時放得下");
  assert.equal(run({ shot: "cta", seconds: 1.6 })?.at, 0.92, "4 拍的 cta 配 blur 放得下");
  // 起點就是 to（from 跟 to 一樣，或上一句就是按鈕的字）：不用捲，也要等手機進場停好
  assert.equal(run({ from: "立即下載" })?.at, 0.7);
  assert.equal(run({ from: "立即下載", seconds: 1.2 }), undefined);
  assert.match(notes({ from: "立即下載", seconds: 1.2 })[0], /加 1 拍/);
  assert.match(notes({ from: "立即下載", seconds: 0.8 })[0], /加 2 拍/, "要幾秒也把進場算進去");
  assert.equal(run({ from: "立即下載", seconds: 1.6 })?.at, 0.7, "照提醒加 1 拍就會點");
  assert.equal(run({ to: "主要功能" }), undefined, "不能點的字");
  assert.equal(run({ tap: false }), undefined);
  assert.deepEqual(notes({ tap: false, seconds: 1.2 }), [], "寫了不點就不提醒");
  assert.equal(run({}, null), undefined, "沒有頁面大小");
  assert.equal(run({ shot: "toggle", after: "q.png" }), undefined);
});
