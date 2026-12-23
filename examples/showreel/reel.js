// README 示範片的畫面與動態，中英兩版共用；字在各自的 reel.html（COPY）。概念與逐拍見 beats.md。
const COPY = window.COPY;
const W = 1280, H = 720, DURATION = 25;
const CX = W / 2, CY = H / 2;
const COL = { bg: "#0b0f0c", ink: "#f3f7f3", accent: "#22c55e" }; // logo 深底版的三個顏色
// 每一段從第幾秒開始
const AT = { ask: 2, ask2: 3.5, prompt: 5.5, steps: 8, board: 10, cuts: 11.5, redo: 14, time: 17, count: 17.16, wall: 20, end: 22 };
// 關鍵句：完整出現到開始離開的時間，signature.mjs 會檢查停得夠不夠讀
window.SIGNATURE = {
  concept: COPY.concept, width: W, height: H, duration: DURATION, beat: 0.5,
  lines: [
    { text: COPY.questions[0], from: AT.ask + 0.1, to: AT.ask2 },
    { text: COPY.questions[1], from: AT.ask2 + 0.1, to: AT.prompt },
    { text: COPY.command + COPY.answer, from: AT.prompt + 0.95, to: AT.steps },
    { text: COPY.redo.join(" "), from: AT.redo + 0.4, to: AT.time },
    { text: COPY.time.join(" "), from: AT.count + 0.65, to: AT.wall },
    { text: COPY.tagline, from: AT.end + 0.35, to: DURATION - 0.6 },
  ],
};

// ===== 工具函式 =====
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const P = (t, at, dur) => clamp((t - at) / dur);            // t 在 [at, at+dur] 的進度 0–1
const lerp = (a, b, k) => a + (b - a) * k;
const eo = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x));   // 指數減速
const ei = (x) => (x <= 0 ? 0 : Math.pow(2, 10 * x - 10));   // 指數加速
const eio = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x < 0.5 ? Math.pow(2, 20 * x - 10) / 2 : (2 - Math.pow(2, -20 * x + 10)) / 2);
const spring = (sec, w = 14) => (sec <= 0 ? 0 : 1 - (1 + w * sec) * Math.exp(-w * sec)); // 臨界阻尼，不回彈
function rng(seed) { return () => { seed = (seed + 0x6d2b79f5) | 0; let r = Math.imul(seed ^ (seed >>> 15), 1 | seed); r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r; return ((r ^ (r >>> 14)) >>> 0) / 4294967296; }; }

// 形狀變形：任何形狀都取樣成 N 個點，同點數才能互相 mix
const N = 160;
function resample(poly) {
  const pts = [...poly, poly[0]], seg = [0];
  for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = seg[seg.length - 1] || 1, out = new Float64Array(N * 2);
  let j = 1;
  for (let i = 0; i < N; i++) {
    const d = (L * i) / N;
    while (j < seg.length - 1 && seg[j] < d) j++;
    const k = (d - seg[j - 1]) / ((seg[j] - seg[j - 1]) || 1);
    out[i * 2] = lerp(pts[j - 1][0], pts[j][0], k); out[i * 2 + 1] = lerp(pts[j - 1][1], pts[j][1], k);
  }
  return out;
}
function arc(cx, cy, r, a0, a1, n = 48) { const o = []; for (let i = 0; i <= n; i++) { const a = lerp(a0, a1, i / n); o.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return o; }
const circle = (cx, cy, r) => resample(arc(cx, cy, r, -Math.PI / 2, Math.PI * 1.5, 120).slice(0, -1));
function roundRect(cx, cy, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  const l = cx - w / 2, rt = cx + w / 2, tp = cy - h / 2, bt = cy + h / 2;
  return resample([[cx, tp], ...arc(rt - r, tp + r, r, -Math.PI / 2, 0, 12), ...arc(rt - r, bt - r, r, 0, Math.PI / 2, 12), ...arc(l + r, bt - r, r, Math.PI / 2, Math.PI, 12), ...arc(l + r, tp + r, r, Math.PI, Math.PI * 1.5, 12)]);
}
const mix = (a, b, k) => { const o = new Float64Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] + (b[i] - a[i]) * k; return o; };
function toPath(p) { let d = "M" + p[0].toFixed(1) + " " + p[1].toFixed(1); for (let i = 1; i < N; i++) d += "L" + p[i * 2].toFixed(1) + " " + p[i * 2 + 1].toFixed(1); return d + "Z"; }
// 依序套用關鍵格：[{ at, dur, ease, to }]
function chain(start, kfs, t) { let cur = start; for (const k of kfs) { if (t >= k.at + k.dur) { cur = k.to; continue; } if (t > k.at) cur = mix(cur, k.to, k.ease(P(t, k.at, k.dur))); break; } return cur; }

// 元素與動態模糊：pose(t) 回傳 null＝這格不出現；{ x, y, sx, sy, color, text, clip, size }
const stage = document.getElementById("stage");
Object.assign(stage.style, { width: W + "px", height: H + "px" });
const defs = document.getElementById("defs");
const SVGNS = "http://www.w3.org/2000/svg";
function el(parent, css = {}, html = "", cls = "abs") { const e = document.createElement("div"); e.className = cls; Object.assign(e.style, css); if (html) e.innerHTML = html; parent.appendChild(e); return e; }
const text = (parent, s, size, color, weight = 900) => el(parent, { fontSize: size + "px", color, fontWeight: weight }, s, "t");
let fid = 0;
function blurFilter() {
  const f = document.createElementNS(SVGNS, "filter"), id = "mb" + fid++;
  f.setAttribute("id", id); f.setAttribute("x", "-50%"); f.setAttribute("y", "-50%"); f.setAttribute("width", "200%"); f.setAttribute("height", "200%");
  const g = document.createElementNS(SVGNS, "feGaussianBlur"); g.setAttribute("stdDeviation", "0 0"); f.appendChild(g); defs.appendChild(f);
  return { id, g };
}
// 模糊跟著速度與方向
function setBlur(e, f, vx, vy, extra = 0) {
  const bx = Math.min(30, Math.abs(vx) / 240 * 0.9 + extra), by = Math.min(30, Math.abs(vy) / 240 * 0.9 + extra);
  if (bx + by < 0.35) { e.style.filter = "none"; return; }
  f.g.setAttribute("stdDeviation", bx.toFixed(2) + " " + by.toFixed(2)); e.style.filter = `url(#${f.id})`;
}
const actors = [];
function actor(e, pose) { const a = { e, pose, f: blurFilter() }; actors.push(a); return a; }
function drawActor(a, t) {
  const p = a.pose(t);
  if (!p) { a.e.style.display = "none"; return; }
  a.e.style.display = "";
  const { x = 0, y = 0, sx = 1, sy = 1 } = p;
  a.e.style.transform = `translate(${x}px,${y}px) translate(-50%,-50%) scale(${sx},${sy})`;
  if (p.color) a.e.style.color = p.color;
  if (p.text != null) a.e.textContent = p.text;
  a.e.style.clipPath = p.clip || "none";
  const q = a.pose(t - 1 / 240) || p;
  const ds = Math.max(Math.abs(sx - (q.sx ?? 1)), Math.abs(sy - (q.sy ?? 1))) * 240;
  setBlur(a.e, a.f, (x - (q.x ?? x)) * 240, (y - (q.y ?? y)) * 240, Math.min(20, ds * 0.08 * (p.size || 100) / 100));
}
const show = (e, on) => { e.style.display = on ? "" : "none"; };

// ===== 元素 =====
const DIM = "#243028";
const hex2 = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mixHex = (a, b, k) => "#" + hex2(a).map((v, i) => Math.round(v + (hex2(b)[i] - v) * clamp(k)).toString(16).padStart(2, "0")).join("");
const INK70 = mixHex(COL.bg, COL.ink, 0.7);
const img = (src) => { const i = document.createElement("img"); i.src = src; return i; };
const vel = (f, t) => (f(t) - f(t - 1 / 240)) * 240;
const reveal = (k) => `inset(0 0 ${((1 - k) * 100).toFixed(2)}% 0)`;

const bg = el(stage, { width: W + "px", height: H + "px", background: COL.bg });

// 主角形狀：播放鍵 → 畫框 → 底線 → 輸入框 → 卡片 → 分鏡格 → 圓 → 全畫面 → 畫框 → 播放鍵
const svg = document.createElementNS(SVGNS, "svg");
svg.setAttribute("width", W); svg.setAttribute("height", H);
Object.assign(svg.style, { position: "absolute", left: "0", top: "0" });
stage.appendChild(svg);
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; };
const cardPaths = [1, 2, 3].map(() => svgEl("path"));
const ringTrack = svgEl("circle", { fill: "none", stroke: COL.ink, "stroke-opacity": "0.12", "stroke-width": "14" });
const ringProg = svgEl("circle", { fill: "none", stroke: COL.accent, "stroke-width": "14", "stroke-linecap": "round" });
const hero = svgEl("path");

// logo 的形狀照 docs/logo/mark-dark.svg（64 格的座標），放大 U 倍
const U = 4.7;
const BRACE = "M20.5 9H19c-5.2 0-8 2.8-8 8v7.2c0 4.6-2 7.8-6.5 7.8 4.5 0 6.5 3.2 6.5 7.8V47c0 5.2 2.8 8 8 8h1.5";
const braces = [1, -1].map(() => svgEl("path", { d: BRACE, fill: "none", stroke: COL.ink, "stroke-width": "5.5", "stroke-linecap": "round", "stroke-linejoin": "round" }));
/** 圓角播放鍵：三個頂點各一段半徑 3 的圓弧，跟 logo 的圓角線條同寬。 */
function play(s, cy = CY) {
  const k = U * s, v = (x, y) => [CX + (x - 32) * k, cy + (y - 32) * k], a = Math.atan2(16, 9.5), r = 3 * k;
  const [p, q, w] = [v(26, 22.5), v(42, 32), v(26, 41.5)];
  return resample([...arc(...p, r, -Math.PI / 2, -a, 8), ...arc(...q, r, -a, a, 24), ...arc(...w, r, a, Math.PI, 24), ...arc(...p, r, Math.PI, Math.PI * 1.5, 16)]);
}

// 分鏡板：6×5 格，中間 4×3 先出現，傾倒成 3D 時外圈長出來
const SCENES = [1, 2, 3, 4, 5, 6].map((n) => `${COPY.tiles}/scene-${n}.jpg`);
const CUT_IDS = Object.keys(COPY.cuts);
const MARK = COPY.root + "../../docs/logo/mark-dark.svg";
const cutImg = (id) => (id === "signature" ? MARK : `${COPY.tiles}/cut-${id}.jpg`);
// 深色和亮色的縮圖交錯排，整面才不會太暗
const TILES = [SCENES[0], SCENES[1], cutImg("narrated-slides"), SCENES[4], cutImg("fast-tour"), SCENES[3], SCENES[2], cutImg("walkthrough"), SCENES[5]];
const world = el(stage, { width: W + "px", height: H + "px", transformOrigin: "50% 50%" });
const worldF = blurFilter();
const tileX = (c) => CX + (c - 2.5) * 288, tileY = (r) => CY + (r - 2) * 170;
const tiles = [];
for (let r = 0; r < 5; r++) for (let c = 0; c < 6; c++) {
  const d = el(world, { left: tileX(c) - 135 + "px", top: tileY(r) - 76 + "px", width: "270px", height: "152px" }, "", "tile");
  d.appendChild(img(TILES[(r * 4 + c + 4) % TILES.length]));
  const central = c >= 1 && c <= 4 && r >= 1 && r <= 3;
  const type = r === 1 && central ? "lead" : central ? "mid" : "outer";
  const wait = type === "lead" ? 0.2 : type === "mid" ? 0.2 + ((r - 2) * 4 + (c - 1)) * 0.03 : 0.6 + (Math.abs(c - 2.5) + Math.abs(r - 2)) * 0.05;
  tiles.push({ d, type, start: AT.board + wait });
}
const hilite = el(world, { width: "278px", height: "160px", border: `4px solid ${COL.accent}`, borderRadius: "14px", boxSizing: "border-box" });

// 四種剪法
const cutX = (i) => CX + (i - 1.5) * 304;
const drift = (t) => -14 * P(t, AT.cuts + 0.9, 1.6);
CUT_IDS.forEach((id, i) => {
  const p = el(stage, {}, "", "panel"), pic = img(cutImg(id));
  if (id === "signature") pic.className = "mark";
  p.appendChild(pic);
  el(p, { fontSize: COPY.cutSize + "px" }, COPY.cuts[id], "name");
  const start = AT.cuts + 0.15 + i * 0.12, out = AT.redo + i * 0.05;
  actor(p, (t) => (t < start || t >= out + 0.3 ? null : { x: cutX(i), y: lerp(H + 220, CY + 60, spring(t - start, 11)) + drift(t) + (H + 100) * ei(P(t, out, 0.3)), size: 280 }));
});
actor(el(stage, { width: "150px", height: "8px", borderRadius: "4px", background: COL.accent }), (t) => {
  if (t < AT.cuts + 0.75 || t >= AT.redo) return null;
  const pos = [1.1, 1.55, 2.0].reduce((sum, d) => sum + eo(P(t, AT.cuts + d, 0.25)), 0);
  return { x: cutX(pos), y: CY + 60 + drift(t) + 108, sx: eo(P(t, AT.cuts + 0.75, 0.2)) || 0.001 };
});

// 重畫一幕：畫框裡的一幕由下往上換成新的版本
const sframe = el(stage, { width: "600px", height: "338px" }, "", "shot");
const redone = [`${COPY.tiles}/before.jpg`, SCENES[0]].map((s) => { const i = img(s); Object.assign(i.style, { position: "absolute", left: "0", top: "0" }); sframe.appendChild(i); return i; });
actor(sframe, (t) => {
  if (t < AT.redo || t >= AT.time + 0.35) return null;
  const s = 1 + 0.05 * P(t, AT.redo + 0.5, 2.5);
  return { x: CX + 285, y: lerp(H + 260, CY, spring(t - AT.redo, 11)) - 1000 * ei(P(t, AT.time, 0.28)), sx: s, sy: s, size: 300 };
});

// 重拍的牆：所有縮圖排成傾斜的牆，上下捲動
const wall = el(stage, { width: W + "px", height: H + "px", transformOrigin: "50% 50%" });
const wallF = blurFilter();
const cols = [0, 1, 2, 3, 4].map((c) => {
  const col = el(wall, { left: CX + (c - 2) * 350 - 160 + "px", top: "0px", width: "320px" });
  for (let j = 0; j < 10; j++) el(col, { left: "0px", top: j * 198 - 560 + "px", width: "320px", height: "180px" }, "", "shot").appendChild(img(TILES[(c * 4 + j) % TILES.length]));
  return col;
});
const bandY = (t) => lerp(H + 220, CY, spring(t - AT.wall - 0.45, 11)) + 900 * ei(P(t, AT.end, 0.25));
actor(el(stage, { width: "700px", height: "240px", borderRadius: "28px", background: COL.bg }), (t) => (t < AT.wall + 0.45 || t >= AT.end + 0.3 ? null : { x: CX, y: bandY(t), size: 300 }));

// 字（DOM 順序＝關鍵句的閱讀順序）
const S = COPY.size, T = {};
T.name1 = text(stage, COPY.name, 46, COL.bg);
T.q = COPY.questions.map((s) => text(stage, s, S.question, COL.ink));
T.cmd = text(stage, COPY.command, S.prompt, COL.bg, 700);
const caret = el(stage, { width: "4px", height: "48px", background: COL.accent });
T.ans = text(stage, COPY.answer, S.prompt, "#15803d"); // 放在淺色輸入框上，要比重點色深才看得清楚
T.steps = COPY.steps.map((s) => text(stage, s, S.step, COL.ink));
T.arrows = [0, 1, 2].map(() => text(stage, "→", 34, INK70, 700));
T.count = text(stage, String(CUT_IDS.length), 110, COL.accent);
T.cutT = text(stage, COPY.cutTitle, 54, COL.ink);
T.redo = COPY.redo.map((s, i) => text(stage, s, S.redo, i ? COL.accent : COL.ink));
T.edit = text(stage, COPY.time[0], 44, INK70, 700);
T.before = text(stage, COPY.time[1], S.time, COL.ink);
T.secs = text(stage, String(COPY.time[2]), 150, COL.ink);
T.after = text(stage, COPY.time[3], S.time, COL.ink);
T.out = text(stage, COPY.output[0], 112, COL.accent);
T.readme = text(stage, COPY.output[1], 44, COL.ink, 700);
T.name2 = text(stage, COPY.name, 46, COL.bg);
T.tag = text(stage, COPY.tagline, 48, COL.ink);

// 版面與形狀要等字型載入、量過字寬才算
const CARDX = [-390, -130, 130, 390].map((d) => CX + d);
const card = (x) => roundRect(x, CY, 200, 200, 28);
const tileShape = (c, r) => roundRect(tileX(c), tileY(r), 270, 152, 10);
const frame = (y) => roundRect(CX, y, 480, 270, 22);
let heroKF = [], braceKF = [], L = {};

function layout() {
  const w = (e) => e.offsetWidth;
  L.cmdW = w(T.cmd); L.ansW = w(T.ans);
  L.ansLeft = CX - (L.cmdW + L.ansW) / 2;
  L.countW = w(T.count); L.cutW = w(T.cutT);
  L.cutLeft = CX - (L.countW + 14 + L.cutW) / 2;
  L.redoW = T.redo.map(w);
  L.beforeW = w(T.before); L.afterW = w(T.after);
  const ask = T.q.map(w), pill = L.cmdW + L.ansW + 110;
  heroKF = [
    { at: 0, dur: 0.45, ease: eo, to: play(1.12) },
    { at: 0.5, dur: 0.5, ease: eio, to: frame(CY) },
    { at: AT.ask, dur: 0.4, ease: eo, to: roundRect(CX, CY + 66, ask[0] + 20, 10, 5) },
    { at: AT.ask2, dur: 0.3, ease: eo, to: roundRect(CX, CY + 66, ask[1] + 20, 10, 5) },
    { at: AT.prompt, dur: 0.35, ease: eio, to: roundRect(CX, CY, pill, 104, 52) },
    { at: AT.steps, dur: 0.4, ease: eio, to: card(CARDX[0]) },
    { at: AT.board, dur: 0.3, ease: eo, to: tileShape(1, 1) },
    { at: AT.wall - 0.1, dur: 0.01, ease: (x) => x, to: circle(CX, CY, 150) },
    { at: AT.wall, dur: 0.35, ease: eo, to: roundRect(CX, CY, W + 60, H + 60, 0.01) },
    { at: AT.end, dur: 0.4, ease: eio, to: frame(CY - 60) },
    { at: DURATION - 0.5, dur: 0.4, ease: eio, to: play(1) },
  ];
  // 大括號：離中心多遠（d）、多高（y）、多大（k，1＝logo 的大小）
  const mark = { d: 19.5 * U, y: CY, k: 1 }, away = 900;
  braceKF = [
    { at: 0, dur: 0.45, ease: eo, to: { d: 21.5 * U, y: CY, k: 1.05 } },
    { at: 0.5, dur: 0.5, ease: eio, to: { d: 345, y: CY, k: 1.15 } },
    { at: AT.ask, dur: 0.4, ease: eo, to: { d: ask[0] / 2 + 64, y: CY + 10, k: 0.8 } },
    { at: AT.ask2, dur: 0.3, ease: eo, to: { d: ask[1] / 2 + 64, y: CY + 10, k: 0.8 } },
    { at: AT.prompt, dur: 0.35, ease: eio, to: { d: pill / 2 + 44, y: CY, k: 0.6 } },
    { at: AT.steps, dur: 0.3, ease: ei, to: { d: away, y: CY, k: 0.6 } },
    { at: AT.end - 0.02, dur: 0.01, ease: (x) => x, to: { d: away, y: CY - 60, k: 1.15 } },
    { at: AT.end, dur: 0.5, ease: eo, to: { d: 345, y: CY - 60, k: 1.15 } },
    { at: DURATION - 0.5, dur: 0.4, ease: eio, to: mark },
  ];
  braceKF.start = mark;
}
function bracePose(t) {
  let cur = braceKF.start;
  for (const s of braceKF) {
    if (t <= s.at) break;
    const k = t >= s.at + s.dur ? 1 : s.ease(P(t, s.at, s.dur));
    cur = { d: lerp(cur.d, s.to.d, k), y: lerp(cur.y, s.to.y, k), k: lerp(cur.k, s.to.k, k) };
  }
  return cur;
}

// 卡片的重點色：每拍往右移一張
function cardOn(i, t) {
  if (t < AT.steps) return 1;
  const on = i === 0 ? 1 : eo(P(t, AT.steps + i * 0.5, 0.15));
  const off = i < 3 ? eo(P(t, AT.steps + 0.5 + i * 0.5, 0.15)) : P(t, AT.board, 0.2);
  return on * (1 - off);
}
function heroColor(t) {
  if (t < AT.prompt || t >= AT.board + 0.45) return COL.accent;
  if (t < AT.steps) return mixHex(COL.accent, COL.ink, eo(P(t, AT.prompt, 0.3)));
  return mixHex(COL.ink, mixHex(DIM, COL.accent, cardOn(0, t)), eo(P(t, AT.steps, 0.3)));
}

function initActors() {
  // 1 產品名在畫框裡升起
  actor(T.name1, (t) => {
    if (t < 1 || t >= AT.ask + 0.2) return null;
    const k = eo(P(t, 1, 0.35)), s = 1 + 0.04 * P(t, 1.4, 0.6);
    return { x: CX, y: lerp(CY + 36, CY, k) - 160 * ei(P(t, AT.ask, 0.2)), sx: s, sy: s, clip: reveal(k), size: 50 };
  });
  // 2 問句從底線升起
  T.q.forEach((e, i) => actor(e, (t) => {
    const at = (i ? AT.ask2 : AT.ask) + 0.05, out = i ? AT.prompt : AT.ask2;
    if (t < at || t >= out + 0.2) return null;
    const k = eo(P(t, at, 0.3)), s = 1 + 0.03 * P(t, at + 0.3, 1.6);
    return { x: CX, y: lerp(CY + 66, CY - 8, k) - 160 * ei(P(t, out, 0.2)), sx: s, sy: s, clip: reveal(k), size: 76 };
  }));
  // 3 輸入框打字，接上答案
  const grow = (t) => 1 + 0.025 * P(t, AT.prompt + 1, 1.5);
  const px = (x, t) => CX + (x - CX) * grow(t);
  const out3 = (t) => CY - 150 * ei(P(t, AT.steps, 0.2));
  const typed = (t) => P(t, AT.prompt + 0.3, 0.45);
  actor(T.cmd, (t) => (t < AT.prompt + 0.25 || t >= AT.steps + 0.2 ? null : { x: px(L.ansLeft + L.cmdW / 2, t), y: out3(t), sx: grow(t), sy: grow(t), clip: `inset(-10% ${((1 - typed(t)) * 100).toFixed(2)}% -10% 0)`, size: 42 }));
  actor(caret, (t) => (t < AT.prompt + 0.25 || t >= AT.prompt + 0.8 ? null : { x: L.ansLeft + L.cmdW * typed(t) + 4, y: CY }));
  actor(T.ans, (t) => {
    if (t < AT.prompt + 0.75 || t >= AT.steps + 0.2) return null;
    const k = eo(P(t, AT.prompt + 0.75, 0.25));
    return { x: px(L.ansLeft + L.cmdW + L.ansW / 2, t), y: out3(t) + 30 * (1 - k), sx: grow(t), sy: grow(t), clip: reveal(k), size: 42 };
  });
  // 4 四步
  T.steps.forEach((e, i) => actor(e, (t) => {
    const at = AT.steps + 0.15 + i * 0.08;
    if (t < at || t >= AT.board + 0.15) return null;
    const k = eo(P(t, at, 0.3));
    return { x: CARDX[i], y: CY + 40 * (1 - k) + 60 * ei(P(t, AT.board, 0.15)), color: cardOn(i, t) > 0.5 ? COL.bg : COL.ink, clip: reveal(k), size: 50 };
  }));
  T.arrows.forEach((e, i) => actor(e, (t) => {
    const at = AT.steps + 0.3 + i * 0.08;
    return t < at || t >= AT.board ? null : { x: (CARDX[i] + CARDX[i + 1]) / 2, y: CY + 20 * (1 - eo(P(t, at, 0.25))) };
  }));
  // 6 四種剪法的標題
  const cutY = (t) => lerp(-120, 0, eo(P(t, AT.cuts + 0.05, 0.35))) - 260 * ei(P(t, AT.redo, 0.25));
  const cutOn = (t) => t >= AT.cuts + 0.05 && t < AT.redo + 0.25;
  actor(T.count, (t) => (cutOn(t) ? { x: L.cutLeft + L.countW / 2, y: 118 + cutY(t), text: String(clamp(1 + Math.floor((t - AT.cuts - 0.15) / 0.12), 1, CUT_IDS.length)), size: 110 } : null));
  actor(T.cutT, (t) => (cutOn(t) ? { x: L.cutLeft + L.countW + 14 + L.cutW / 2, y: 132 + cutY(t), size: 54 } : null));
  // 7 重畫一幕
  T.redo.forEach((e, i) => actor(e, (t) => {
    const at = AT.redo + 0.22 + i * 0.05;
    if (t < at || t >= AT.time + 0.25) return null;
    const k = eo(P(t, at, 0.25));
    return { x: 76 + L.redoW[i] / 2, y: CY + (i ? 48 : -44) + 40 * (1 - k) - 400 * ei(P(t, AT.time, 0.25)), clip: reveal(k), size: 60 };
  }));
  // 8 重算
  const count = (e, x, y, wait, set) => actor(e, (t) => {
    const at = AT.count + wait;
    if (t < at || t >= AT.wall + 0.15) return null;
    const g = 1 + 0.05 * P(t, AT.count + 1, 2), k = eo(P(t, at, 0.3));
    return { x: CX + (x() - CX) * g, y: CY + y * g + 30 * (1 - k) - 260 * ei(P(t, AT.wall, 0.15)), sx: g, sy: g, clip: reveal(k), size: 60, ...set?.(t) };
  });
  count(T.edit, () => CX, -232, 0.05);
  count(T.before, () => CX - 182 - L.beforeW / 2, 0, 0.15);
  count(T.secs, () => CX, 4, 0.1, (t) => ({ text: String(Math.round(COPY.time[2] * eo(P(t, AT.count + 0.15, 0.6)))), clip: "none" }));
  count(T.after, () => CX + 182 + L.afterW / 2, 0, 0.2);
  // 9 重拍
  const bandOff = AT.end + 0.3;
  actor(T.out, (t) => (t < AT.wall + 0.5 || t >= bandOff ? null : { x: CX, y: bandY(t) - 30, size: 112 }));
  actor(T.readme, (t) => {
    if (t < AT.wall + 0.8 || t >= bandOff) return null;
    const k = eo(P(t, AT.wall + 0.8, 0.3));
    return { x: CX, y: bandY(t) + 66 + 20 * (1 - k), clip: reveal(k), size: 44 };
  });
  // 10 收尾
  const last = (e, y, off) => actor(e, (t) => {
    if (t < AT.end + 0.3 || t >= DURATION - 0.4) return null;
    const k = eo(P(t, AT.end + 0.3, 0.3)), s = 1 + 0.03 * P(t, AT.end + 0.6, 1.8), gone = eo(P(t, DURATION - 0.6, 0.15));
    return { x: CX, y: y + 30 * (1 - k) + off * gone, sx: s, sy: s, clip: gone > 0 ? `inset(${(gone * 100).toFixed(2)}% 0 0 0)` : reveal(k), size: 50 };
  });
  last(T.name2, CY - 60, -20);
  last(T.tag, CY + 150, 30);
}

// ===== seek =====
function seek(t) {
  t = clamp(t, 0, DURATION);
  window.__t = t;

  const heroOn = t < AT.board + 0.45 || t >= AT.wall;
  hero.style.display = heroOn ? "" : "none";
  if (heroOn) { hero.setAttribute("d", toPath(chain(play(1), heroKF, t))); hero.setAttribute("fill", heroColor(t)); }
  const b = bracePose(t);
  braces.forEach((e, i) => {
    const dir = i ? -1 : 1, k = U * b.k;
    e.style.display = b.d < W / 2 + 120 ? "" : "none";
    e.setAttribute("transform", `translate(${(CX - dir * b.d).toFixed(2)} ${b.y.toFixed(2)}) scale(${(dir * k).toFixed(4)} ${k.toFixed(4)}) translate(-12.5 -32)`);
  });

  // 另外三張卡
  cardPaths.forEach((p, j) => {
    const i = j + 1, at = AT.steps + 0.12;
    if (t < at || t >= AT.board + 0.45) { p.style.display = "none"; return; }
    p.style.display = "";
    const c = card(lerp(CARDX[0], CARDX[i], spring(t - at, 12)));
    p.setAttribute("d", toPath(t < AT.board ? c : mix(card(CARDX[i]), tileShape(i + 1, 1), eo(P(t, AT.board, 0.3)))));
    p.setAttribute("fill", mixHex(DIM, COL.accent, cardOn(i, t)));
  });

  // 分鏡板
  const worldOn = t >= AT.board + 0.2 && t < AT.cuts + 0.4;
  world.style.display = worldOn ? "" : "none";
  if (worldOn) {
    const k3 = eio(P(t, AT.board + 0.55, 0.75)), push = 1 + 0.025 * P(t, AT.board + 0.45, 0.4);
    const up = (x) => -1500 * ei(P(x, AT.cuts, 0.38));
    world.style.transform = `translateY(${up(t).toFixed(1)}px) perspective(1400px) rotateX(${(52 * k3).toFixed(2)}deg) rotateZ(${(-26 * k3).toFixed(2)}deg) scale(${(push * (1 + 0.3 * k3)).toFixed(4)}) translateY(${(-50 * P(t, AT.board + 0.55, 0.95)).toFixed(1)}px)`;
    setBlur(world, worldF, 0, vel(up, t));
    for (const tl of tiles) {
      if (t < tl.start) { tl.d.style.display = "none"; continue; }
      tl.d.style.display = "";
      if (tl.type === "lead") tl.d.style.clipPath = reveal(eo(P(t, tl.start, 0.25)));
      else tl.d.style.transform = `scale(${spring(t - tl.start, 12).toFixed(4)})`;
    }
    const hk = eo(P(t, AT.board + 0.5, 0.35));
    hilite.style.display = t >= AT.board + 0.45 ? "" : "none";
    hilite.style.left = lerp(tileX(1), tileX(3), hk) - 139 + "px";
    hilite.style.top = lerp(tileY(1), tileY(2), hk) - 80 + "px";
  }

  // 重畫一幕：由下往上刷
  redone[1].style.clipPath = `inset(${((1 - eo(P(t, AT.redo + 1.1, 0.3))) * 100).toFixed(2)}% 0 0 0)`;

  // 圓環
  const ringOn = t >= AT.count && t < AT.wall;
  ringTrack.style.display = ringProg.style.display = ringOn ? "" : "none";
  if (ringOn) {
    const r = 150 * spring(t - AT.count, 12) * (1 + 0.05 * P(t, AT.count + 1, 2)), C = 2 * Math.PI * r;
    for (const c of [ringTrack, ringProg]) { c.setAttribute("cx", CX); c.setAttribute("cy", CY); c.setAttribute("r", Math.max(0.1, r).toFixed(2)); }
    ringProg.setAttribute("transform", `rotate(-90 ${CX} ${CY})`);
    ringProg.setAttribute("stroke-dasharray", C.toFixed(2));
    ringProg.setAttribute("stroke-dashoffset", (C * (1 - eo(P(t, AT.count + 0.15, 0.6)))).toFixed(2));
  }

  // 牆
  const wallOn = t >= AT.wall + 0.1 && t < AT.end + 0.3;
  wall.style.display = wallOn ? "" : "none";
  if (wallOn) {
    const y = (x) => lerp(900, 0, spring(x - AT.wall - 0.1, 10)) + 1200 * ei(P(x, AT.end, 0.25));
    wall.style.transform = `translateY(${y(t).toFixed(1)}px) perspective(1300px) rotateX(28deg) rotateZ(-14deg) scale(1.3)`;
    setBlur(wall, wallF, 0, vel(y, t));
    cols.forEach((col, c) => { col.style.transform = `translateY(${((c % 2 ? 1 : -1) * 140 * (t - AT.wall) + c * 40).toFixed(1)}px)`; });
  }

  for (const a of actors) drawActor(a, t);
}
window.seek = seek;

// 字型和縮圖都載入、量過字寬才排版
window.ready = false;
const words = JSON.stringify(COPY) + "→0123456789";
Promise.all([
  ...[700, 900].map((w) => document.fonts.load(`${w} 100px "Noto Sans TC"`, words).catch(() => {})),
  ...[...document.images].map((i) => i.decode()),
]).then(() => document.fonts.ready).then(() => { layout(); initActors(); seek(0); window.ready = true; });
