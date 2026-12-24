// App 截圖鏡頭排好攝影機之後的一步：heading 放哪個角落才不蓋住要看的字，停住時字夠不夠大、截圖會不會糊。
import { cameraAt, targetOf, toScreen, clampCamera } from "./camera.mjs";
import { APP_SHOTS } from "./app-shot.mjs";

// ---------- heading 放哪個角落 ----------
// 跟 player.css 的 .is-page .caption 一致（1280×720 的像素；橫式 1rem＝20px）：離邊 3rem、字 2.8rem、行高 1.15、內距 0.7／1.3rem、框線 1px。
const CAP = { edge: 60, font: 56, line: 1.15, padX: 26, padY: 14, border: 1 };
const CLEAR = 16; // 跟要看的字至少隔這麼多
const CORNERS = ["bottom-left", "top-left", "bottom-right", "top-right"];

// 一行字大概多寬：emoji 1.4 個字寬、ASCII 以外和 m、W、@ 這類寬的字一律 1.02（Windows 的字型比一個字寬一點點）、大寫和數字 0.72、其他 0.62，寧可估寬一點。app-shot.test.mjs 用瀏覽器對過
function lineWidth(line) {
  let em = Math.ceil(line.split("**").length / 2 - 0.5) * 0.4; // **重點** 兩側各有 0.2em 內距（mark）
  for (const ch of line.replace(/\*\*/g, "")) em += /\p{Emoji_Presentation}/u.test(ch) ? 1.4 : /[^\x00-\x7f]|[mwMW@%&]/.test(ch) ? 1.02 : /[A-Z0-9#+]/.test(ch) ? 0.72 : 0.62;
  return em * CAP.font;
}

const roomOf = (frame) => frame.w - CAP.edge * 2; // player.css 的 max-width 也是這個寬
const widthOf = (line) => lineWidth(line) + (CAP.padX + CAP.border) * 2;

/** heading 那張卡在畫面上估計多大、放在哪（像素，[左, 上, 右, 下]）。 */
export function captionRect(text, corner, frame) {
  const lines = String(text ?? "").split("\n");
  const room = roomOf(frame), inner = room - (CAP.padX + CAP.border) * 2;
  const w = Math.min(room, Math.max(...lines.map(widthOf)));
  // 放不下的行會自動折行：高度照折完的行數算（折在詞與詞之間，每行多留 15%）
  const rows = lines.reduce((n, l) => n + (widthOf(l) > room ? Math.ceil((lineWidth(l) * 1.15) / inner) : 1), 0);
  const h = rows * CAP.font * CAP.line + (CAP.padY + CAP.border) * 2;
  const x = corner.endsWith("left") ? CAP.edge : frame.w - CAP.edge - w;
  const y = corner.startsWith("top") ? CAP.edge : frame.h - CAP.edge - h;
  return [x, y, x + w, y + h];
}

const overlaps = (a, b) => a[0] < b[2] + CLEAR && b[0] < a[2] + CLEAR && a[1] < b[3] + CLEAR && b[1] < a[3] + CLEAR;

const MIN_LINE_PX = 14; // 跟手機停住時的下限一樣（inspect.mjs）
const MAX_UPSCALE = 2;

/**
 * 攝影機排好之後：替 heading 挑一個不蓋住「要點的」和「要看的」的角落，並檢查停住時字夠不夠大、截圖會不會糊。
 * @param scenes 展開後的分鏡（App 截圖幕已經有 cam）；挑好的角落寫進 scene.captionAt
 * @param opts.pageOf (圖檔) => 錨點檔；opts.findAnchor；opts.sameImage (圖檔 a, 圖檔 b) => 兩張看起來一不一樣；opts.outputWidth 輸出影片的寬
 * @returns 提醒 [{ row, message }]
 */
export function finishApp(scenes, { pageOf, frame, findAnchor, sameImage = () => false, outputWidth = frame.w }) {
  const out = [];
  const rows = new Map();
  for (const s of scenes) if (s.shot in APP_SHOTS && s.kind === "page" && s.cam) rows.set(s.row, [...(rows.get(s.row) || []), s]);
  for (const [row, parts] of rows) {
    const say = (m) => out.push({ row, message: `第 ${row + 1} 幕：${m}` });
    const keep = []; // 不能被 heading 蓋住的框（畫面像素）
    for (const s of parts) {
      const data = pageOf(s.image);
      const page = { w: data.width, h: data.height, anchors: data.anchors };
      const on = (to, t) => {
        const hit = targetOf({ to }, page, findAnchor);
        if (!hit.rect) return null;
        const cam = clampCamera(cameraAt(s.cam, t), frame, page);
        const a = toScreen({ x: hit.rect[0], y: hit.rect[1] }, cam, frame, page), b = toScreen({ x: hit.rect[2], y: hit.rect[3] }, cam, frame, page);
        return [a.x * frame.w, a.y * frame.h, b.x * frame.w, b.y * frame.h];
      };
      for (const c of s.clicks || []) keep.push(on(c.to, c.at));
      if (!s.appTo) continue;
      keep.push(on(s.appTo, s.seconds));
      const z = s.cam.at(-1).z;
      const small = s.appTo.map((to) => {
        const a = findAnchor(page.anchors, to);
        return a?.box ? { to, px: (((a.textBox || a.box)[3] / (a.lines || 1)) * z * frame.w) / page.w } : null;
      }).find((x) => x && x.px < MIN_LINE_PX - 1e-6);
      if (small) say(`停住時「${small.to}」在畫面上一行只有 ${Math.floor(small.px)}px 高，看不清楚；zoom 調大（現在 ${Math.round(z * 100) / 100}），或 to 換成大一點、短一點的字`);
      const up = (z * outputWidth) / (page.w * (data.scale || 1));
      if (up > MAX_UPSCALE + 1e-6) say(`${s.image} 只有 ${page.w * (data.scale || 1)}px 寬，推近後放大 ${up.toFixed(1)} 倍，字會糊；zoom 調小、換解析度高一點的截圖，或輸出 720p`);
    }
    if (parts.length === 2) {
      const [a, b] = parts.map((s) => pageOf(s.image));
      if (Math.abs(a.width / a.height - b.width / b.height) > 0.01) say(`${parts[0].image} 和 ${parts[1].image} 的寬高比不一樣，換過去時畫面會跳；換成同一個視窗大小截的兩張`);
      if (sameImage(parts[0].image, parts[1].image)) say(`${parts[0].image} 和 ${parts[1].image} 看起來一樣，點下去像沒反應；after 換成點了之後的截圖，沒有就改用 app`);
    }
    const text = parts[0].caption;
    if (String(text ?? "").split("\n").some((l) => widthOf(l) > roomOf(frame))) say("標題一行放不下，會自己折行；用 \\n 分行，或縮短");
    const free = (corner) => !keep.some((k) => k && overlaps(captionRect(text, corner, frame), k));
    const corner = CORNERS.find(free);
    if (!corner) say("heading 放哪個角落都會蓋住要看的字；標題縮短、分行，或 to 換短一點的字");
    for (const s of parts) s.captionAt = corner ?? CORNERS[0];
  }
  return out;
}
