// App 截圖鏡頭（#59）：素材 repo 裡的真實 App 截圖鋪滿畫面，攝影機推近到這句話的證據；app-click 多點一下、換成下一張截圖。
// 展開成 page 幕，攝影機、游標、一鏡到底的銜接都用操作示範那一套（camera.mjs、lib.mjs 的 planPages）；
// 攝影機排好之後的檢查與 heading 放哪個角落在 app-layout.mjs（要用 camera.mjs，分開才不會互相 import）。
// 畫面上只有截圖和 heading：不重畫介面，也不補截圖上沒有的步驟。

export const APP_SHOTS = {
  app: { label: "App 畫面", beats: 6, needs: ["image", "to"], app: true },
  "app-click": { label: "App 點一下", beats: 10, needs: ["image", "click", "after", "to"], app: true },
};

const ZOOM = 1.8;
// 秒數（不跟拍數走：拍數加多時，多的時間全部拿來停住讓人讀）
const T = {
  look: 0.4, // 先看整張截圖
  move: 0.6, // 一次運鏡
  ring: 0.5, // 按下去到換截圖：等光圈淡掉（player.js 的 applyPage）
  swap: 0.3, // 換了截圖先停一下，讓人看到畫面變了
  caption: 0.65, // heading 完整出現（player.js：0.25 秒進場、0.4 秒）
};
const r = (x) => Math.round(x * 1000) / 1000;

/** 這一幕結束時畫面上是哪張截圖。 */
const lastImage = (s) => (s?.shot === "app-click" ? s.after : s?.shot === "app" ? s.image : null);

/**
 * 展開一個 App 截圖鏡頭。
 * @param s 分鏡的這一幕
 * @param ctx.seconds 這一幕幾秒；ctx.beat 一拍幾秒；ctx.prev 前一幕（分鏡原本寫的）；ctx.row 第幾幕；ctx.transition 怎麼接上一幕；ctx.say(問題)
 * @param ctx.delay 這個轉場讓播放器的動畫晚幾秒開始（blur、zoom）；ctx.cover 轉場蓋住畫面幾秒（push），看完整張要等它走完；ctx.note(提醒)
 * @returns { scenes, holdAt, fullIn, views }：holdAt 是停在 to 上的那一刻（這一幕的秒數），views 是看了幾個畫面（算節奏用）
 */
export function expandApp(s, { seconds, beat, prev, row, transition, delay = 0, cover = 0, say, note = () => {} }) {
  const click = s.shot === "app-click";
  if (!click) for (const k of ["click", "after"]) if (s[k]) say(`app 只推近一張截圖，不會用到 ${k}；要點一下、換到下一張，shot 改成 app-click`);
  const unused = ["kicker", "sub", "pill", "tags", "tone"].filter((k) => s[k]);
  if (unused.length) note(`${s.shot} 只放 heading，不會顯示 ${unused.join("、")}；拿掉，或換一種鏡頭`);
  // 接著同一張截圖往下看：攝影機從上一幕停住的地方繼續走，不跳回整張
  const goesOn = Boolean(s.image) && lastImage(prev) === s.image;
  if (goesOn) {
    if (s.transition && s.transition !== "cut") note(`跟上一幕是同一張截圖，攝影機會接著走，不用 ${s.transition} 轉場；拿掉 transition`);
    if (!click && String(prev.to) === String(s.to) && (prev.zoom ?? ZOOM) === (s.zoom ?? ZOOM)) note("跟上一幕停在同一張截圖的同一個地方，畫面不會動；to 換一段字，或換一張截圖");
    delay = cover = 0;
  }
  const look = r(T.look + cover);
  const tooShort = (need) => {
    if (seconds >= need - 1e-6) return false;
    say(`${seconds} 秒太短，${click ? "點一下再換到下一張" : "看整張再推近"}至少要 ${Math.ceil(need / beat - 1e-6)} 拍`);
    return true;
  };
  const zoom = s.zoom ?? ZOOM;
  // to 寫成陣列時（一段字也是）縮放會自動限制在放得下整段字
  const to = [].concat(s.to ?? []);
  const base = { kind: "page", row, shot: s.shot, caption: s.heading };
  const first = { ...base, image: s.image, transition: goesOn ? "cut" : transition, ...(goesOn ? {} : { start: { x: 0.5, y: 0, zoom: 1 } }) };

  if (!click) {
    const holdAt = r(delay + look + T.move);
    if (tooShort(holdAt + 0.3)) return { scenes: [], holdAt, fullIn: r(delay + T.caption), views: 1 };
    return {
      scenes: [{ ...first, seconds, camera: [{ at: look, dur: T.move, to, zoom }], appTo: to, ...(goesOn ? {} : { cursor: false }) }],
      holdAt, fullIn: r(delay + T.caption), views: 1,
    };
  }
  // 推近到要點的地方、游標到了停一拍、點下去，光圈淡掉才換成下一張；換過去之後攝影機、游標都從原地接著走。
  // clickAt 是動畫的秒數（播放器會晚 delay 秒開始），cut、holdAt 是這一幕的秒數
  const clickAt = r(look + T.move + beat);
  const cut = r(delay + clickAt + T.ring);
  const holdAt = r(cut + T.swap + T.move);
  if (tooShort(holdAt + 0.3)) return { scenes: [], holdAt, fullIn: r(delay + T.caption), views: 2 };
  return {
    scenes: [
      { ...first, seconds: cut, camera: [{ at: look, dur: T.move, to: [].concat(s.click ?? []), zoom }], clicks: [{ at: clickAt, to: s.click }] },
      { ...base, settled: true, transition: "cut", image: s.after, seconds: r(seconds - cut), camera: [{ at: T.swap, dur: T.move, to, zoom }], appTo: to },
    ],
    holdAt, fullIn: r(delay + T.caption), views: 2,
  };
}
