// 本機語音的念法：數字、日期、時間、百分比寫成中文（或英文）念法，再交給 PrimeTTS。
import { test } from "node:test";
import assert from "node:assert/strict";
import { toReading, zhNumber, enNumber } from "./local-tts/reading.mjs";

test("zhNumber：萬、億、零，開頭的 2 念「兩」只用在量詞前（由 toReading 決定）", () => {
  assert.equal(zhNumber(0), "零");
  assert.equal(zhNumber(10), "十");
  assert.equal(zhNumber(15), "十五");
  assert.equal(zhNumber(48), "四十八");
  assert.equal(zhNumber(105), "一百零五");
  assert.equal(zhNumber(1534), "一千五百三十四");
  assert.equal(zhNumber(2008), "二千零八");
  assert.equal(zhNumber(30000), "三萬");
  assert.equal(zhNumber(120000), "十二萬");
  assert.equal(zhNumber(1050300), "一百零五萬零三百");
  assert.equal(zhNumber(230000000), "二億三千萬");
});

test("enNumber：英文念法", () => {
  assert.equal(enNumber(0), "zero");
  assert.equal(enNumber(25), "twenty five");
  assert.equal(enNumber(100), "one hundred");
  assert.equal(enNumber(1534), "one thousand five hundred thirty four");
  assert.equal(enNumber(2000000), "two million");
});

test("toReading：週報常見的數字", () => {
  const cases = [
    ["從 4 秒降到 1.2 秒", "從 四 秒降到 一點二 秒"],
    ["新增 1,534 位會員", "新增 一千五百三十四 位會員"],
    ["營收成長 96.8%", "營收成長 百分之九十六點八"],
    ["完成 80%", "完成 百分之八十"],
    ["本季完成 8 項，剩下 2 項", "本季完成 八 項,剩下 兩 項"],
    ["第 2 週、2 月", "第 二 週,二 月"],
    ["第 48 週進度", "第 四十八 週進度"],
    ["10 位同事，100 個帳號", "十 位同事,一百 個帳號"],
    ["2 個人，200 個帳號", "兩 個人,兩百 個帳號"],
    ["2024年3月15日上線", "二零二四年三月十五日上線"],
    ["2025 年 12 月交付", "二零二五 年 十二 月交付"],
    ["12/9 上線", "十二月九日 上線"],
    ["2026/1/5 上線", "二零二六年一月五日 上線"],
    ["會議改到 9:30", "會議改到 九點半"],
    ["下午 3:15 PM 再確認", "下午 三點十五分 再確認"],
    ["3:05 PM 開會", "下午三點零五分 開會"],
    ["14:00 開會", "十四點 開會"],
    ["請撥 02-2345-6789", "請撥 零二 二三四五 六七八九"],
    ["預計 3-5 天", "預計 三到五 天"],
    ["3～5 天", "三到五 天"],
    ["版本 1.2.3 釋出", "版本 一點二點三 釋出"],
    ["訂單 12345678901", "訂單 一二三四五六七八九零一"],
    ["NT$1,299 的方案", "新台幣一千二百九十九元 的方案"],
    ["$49.99 的方案", "四十九點九九美元 的方案"],
    ["室外 28°C", "室外 二十八度"],
    ["A、B 和 C；以及「D」：好。", "A,B 和 C,以及D,好."],
  ];
  for (const [input, want] of cases) assert.equal(toReading(input), want, input);
});

test("toReading：前後都是英文、或整句沒有中文時念英文；夾在中文裡的產品版本念中文", () => {
  assert.equal(toReading("We sold 25 units in 3 days"), "We sold twenty five units in three days");
  assert.equal(toReading("growth was 12.5% this week"), "growth was twelve point five percent this week");
  assert.equal(toReading("iOS 18 和 Android 15"), "iOS 十八 和 Android 十五");
  assert.equal(toReading("Call 0800 for help"), "Call zero eight zero zero for help");
});

test("toReading：週報常見的範圍、金額、負數、季度與點分日期", () => {
  const cases = [
    // 範圍：小數、百分比、時間、年份都要念「到」，小數點不能留成句號
    ["提升 1.5-2 倍", "提升 一點五到兩 倍"],
    ["3.5-4 小時", "三點五到四 小時"],
    ["10%-20% 的用戶", "百分之十到百分之二十 的用戶"],
    ["會議 10:00-12:00", "會議 十點到十二點"],
    ["2024-2025 年", "二零二四到二零二五 年"],
    ["2024~2025年", "二零二四到二零二五年"],
    // 範圍、時間、期間裡的 2 念「兩」；年級、月份、Q2 念「二」
    ["1-2 個月", "一到兩 個月"],
    ["2-3 天", "兩到三 天"],
    ["2~3 週", "兩到三 週"],
    ["下午 2:30", "下午 兩點半"],
    ["下午2點開會", "下午兩點開會"],
    ["已經用了 2 年", "已經用了 兩 年"],
    ["2 年級", "二 年級"],
    ["Q2 營收", "Q二 營收"],
    ["M2 晶片", "M二 晶片"],
    // 金額接萬、億
    ["NT$300 萬", "新台幣三百萬元"],
    ["NT$1.2 億元", "新台幣一點二億元"],
    ["$5 萬美元", "五萬美元"],
    // 負數
    ["營收成長 -5%", "營收成長 負百分之五"],
    ["毛利率 −2.3 個百分點", "毛利率 負二點三 個百分點"],
    ["室外 -3°C", "室外 零下三度"],
    // 點分日期
    ["2026.01.05 上線", "二零二六年一月五日 上線"],
    ["2025.12 上線", "二零二五年十二月 上線"],
    ["B2B 市場", "B to B 市場"],
  ];
  for (const [input, want] of cases) assert.equal(toReading(input), want, input);
});
