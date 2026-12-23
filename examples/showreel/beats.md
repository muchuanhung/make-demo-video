大括號打開，播放鍵攤開成分鏡板，再收回 { ▶ }。

README 的示範片：用招牌片剪法做 make-demo-video 自己的 showreel，16:9、25 秒（一拍 0.5 秒）。中英各一支，畫面與動態共用 `reel.js`，字分別在 `reel.html` 與 `en/reel.html`。

數字的出處：剪法 4 包（`skills/make-demo-video/cuts/`）；重算約 10 秒是在 M4 Pro 的 Mac 上連 GIF 一起量的，各跑 3 次，24 秒的範例片 7.5–8.4 秒，26.5 秒的 9.8–10.0 秒。招牌片有動態模糊，每格要截好幾次，單獨算一支 40 多秒。

下表的秒數以 `reel.js` 的 `AT` 為準，改了要一起改這裡。

| 秒 | 畫面 | 腳本 | 技法 |
|---|---|---|---|
| 0–2 | logo 的大括號往兩側打開，播放鍵變形成 16:9 畫框，產品名從框裡升起 | 1 | 形狀變形 |
| 2–5.5 | 畫框壓成底線，兩個問句先後從底線升起，大括號跟著字寬伸縮 | 2、3 | 動態文字 |
| 5.5–8 | 底線長成對話輸入框，打出 `/make-demo-video`，接上答案 | 4 | 形狀變形 |
| 8–10 | 輸入框變成第一張卡，另外三張從它身後滑出；重點色每拍往右移一張 | 5 | 數據或介面 |
| 10–11.5 | 四張卡變成分鏡板第一排，其餘縮圖長出來，整片傾倒成 3D | — | 2D 轉 3D |
| 11.5–14 | 分鏡板往上飛走，四包剪法的卡片從下方升起，底線逐一點名 | 6 | 數據或介面 |
| 14–17 | 一個畫框從下方升起，框裡的片頭由下往上換成重畫後的版本 | 7 | 數據或介面 |
| 17–20 | 圓環畫一圈，數字數到 10 | 8 | 數據或介面 |
| 20–22 | 重拍：重點色漲滿全畫面，所有縮圖排成傾斜的牆上下捲動，MP4＋GIF 升起 | 9 | 全片最強的一刻 |
| 22–25 | 牆落下，重點色收回畫框與標語，最後變回 { ▶ } | 10、1 | 形狀變形 |

## 縮圖怎麼來的

片子裡的縮圖都是分鏡表實際算出來的，素材就是 make-demo-video 自己，配色用 logo 的（`source/style.json`）。

1. `node examples/showreel/source/readme-shot.mjs`：把本機的 README 排成 GitHub 上的樣子再截圖（要網路）。示範片的位置放 reel 的開場畫面，因為截圖時新的 GIF 還沒算好。README 開頭或 logo 改版時才要重跑。
2. `node examples/showreel/tiles.mjs`：用 `source/` 的分鏡表和兩包剪法的範例，算出 `assets/zh`、`assets/en`，順便更新面板和 README 用的剪法縮圖 `cuts/*/thumb.png`。分鏡表只有中文一份，英文版照 `source/en.json` 換字。
3. `node skills/make-demo-video/scripts/signature.mjs beats examples/showreel/reel.html` 檢查，再用 `render` 算圖；英文版換成 `en/reel.html`。
4. `node examples/webp.mjs examples/showreel/demo.mp4`：轉成 README 用的動態 WebP；英文版換成 `en/demo.mp4`。
