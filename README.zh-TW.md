<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/logo-dark.svg">
    <img src="docs/logo/logo-light.svg" alt="make-demo-video" height="56">
  </picture>
</h1>

[English](https://github.com/muchuanhung/make-demo-video#readme) | 繁體中文

Claude Code 的 skill＋mod：幾分鐘把素材做成 demo 影片（MP4＋GIF）。

- **Skill**：`/make-demo-video` 讀素材、寫腳本、排分鏡，再用瀏覽器逐格算圖、ffmpeg 合成。
- **Mod**：對話旁邊的進度面板。在面板上選剪法、看每一幕的縮圖、調整分鏡，確認後按「合成影片」。

[![make-demo-video 的 25 秒 showreel：logo { ▶ } 的大括號打開，播放鍵攤開成分鏡板，帶過四種剪法、只重畫一幕與約 10 秒重算，再收回 { ▶ }](examples/showreel/demo.webp)](examples/showreel/)

### 怎麼運作

![在 VS Code 裡用面板做一支 demo 影片：輸入 /make-demo-video，選剪法與秒數，看腳本和每一幕的縮圖，把一幕往上移，按「合成影片」，結果頁打開播放成品](examples/skill-flow/skill-flow.webp)

| 步驟 | 做什麼 | 產出 |
|---|---|---|
| ① 剪法 | Claude 讀完文字、文件或網址，推薦剪法並說明理由；在面板選剪法、比例、秒數、幕數，顏色一律從素材取 | `style.json` |
| ② 腳本 | 照選的剪法寫腳本（一句一幕） | `script.md` |
| ③ 分鏡 | 在分鏡板上看每一幕的縮圖，調順序、秒數，插一句、刪除、改字，或重畫某一幕 | `storyboard.json` |
| ④ 合成 | 確認後算圖 | `demo.mp4`、`demo.gif`、結果頁 |

影片是分鏡表算出來的，不是錄螢幕：改一句字幕，約 10 秒就重算好。這是 25 秒左右的影片，在 M4 Pro 的 Mac 上連 GIF 一起算的時間；招牌片有動態模糊，要 40 多秒。不滿意某一幕，可以讓 Claude 只重新產生那一幕，或在面板重新選剪法。

### 四種剪法

剪法決定怎麼剪（腳本寫法、鏡頭順序、節奏），放在 `skills/make-demo-video/cuts/`，一包一個資料夾。① 會依素材推薦 1–3 包，第一個附上理由。

| | 快節奏導覽 `fast-tour` | 招牌片 `signature` | 操作示範 `walkthrough` | 口述簡報 `narrated-slides` |
|---|---|---|---|---|
| | <div align="center"><img src="skills/make-demo-video/cuts/fast-tour/thumb.png" alt="快節奏導覽" width="120"></div> | <div align="center"><img src="skills/make-demo-video/cuts/signature/thumb.png" alt="招牌片" width="120"></div> | <div align="center"><img src="skills/make-demo-video/cuts/walkthrough/thumb.png" alt="操作示範" width="120"></div> | <div align="center"><img src="skills/make-demo-video/cuts/narrated-slides/thumb.png" alt="口述簡報" width="120"></div> |
| 回答 | 這產品**有什麼** | 這產品**是誰** | 這產品**怎麼用** | 這段時間**做了什麼** |
| 畫面 | 標語開場，手機在網站上捲到每句話的證據（桌面 App 改成推近真實截圖），作品卡快切；有數字或使用情境時加數字跳動、問句快切 | 一個概念貫穿到底，每個畫面由前一個變形而來，沒有硬切；動態模糊，首尾相接可循環 | 網頁鋪滿畫面，攝影機帶著游標走一遍：結果先上、找到、點下去、推近看細節、網址收尾；中段連續硬切幾張結果，展開下一頁時再硬切一次 | 一頁一頁的簡報配 AI 旁白：標題頁之後照內容用條列、數字、時間軸、進度環或引言，在旁白念到時出現，底部跟著字幕，聲波跟著旁白跳動 |
| 適合 | 有網站可截圖的產品、作品集，或只有幾張截圖的桌面 App；放 README 的動圖 | 發表會、演講開場、社群上的品牌片 | 有操作流程的網站或工具（搜尋、切換、一鍵複製） | 週報、專案進度、功能說明，給沒辦法即時參加的人看 |
| 素材 | 網站（手機版整頁長圖）或 App 截圖（只做 16:9） | 產品名、標語、使用者會問的問題；截圖可有可無 | 網站（桌機版，操作路徑每一步一張截圖），或一步接一步的 App 截圖 | 要講的幾件事（打字的條列）或做好的簡報（PDF）；要最好的聲音時加自己的 `GEMINI_API_KEY`（可不給） |
| 預設 | 16:9、15 秒、一拍 0.4 秒 | 9:16、15 秒、一拍 0.5 秒 | 只做 16:9、22 秒、一拍 0.5 秒 | 只做 16:9；長度跟著旁白走 |
| 做法 | 組合固定的鏡頭模板 | 生成式：先在面板選概念，Claude 每次從零寫 `reel.html` | 組合固定的鏡頭模板 | 組合固定的鏡頭模板，旁白用 Gemini 合成，沒有金鑰時在本機合成 |

快節奏導覽、操作示範與口述簡報只組合固定的鏡頭模板，同一份分鏡表永遠算出同一支片。

口述簡報的旁白有金鑰時用 Gemini 合成，**金鑰用使用者自己的**（環境變數 `GEMINI_API_KEY`，費用由金鑰的帳號付）；沒有金鑰時用本機語音（見下面）。合成前 Claude 會先說要合成幾段、大約多少錢，問過才呼叫；合成過的旁白存在輸出資料夾的 `narration/`，重新算圖不再付費。供應商可以在面板上換成 Azure 或 Fish Audio（要那一家自己的金鑰），聲音也能選男聲或女聲（有金鑰時預設 Gemini 的 Kore 女聲），換了要重新合成。Gemini、Fish Audio 的旁白整份一次合成再切成每一頁，各頁的聲音才一致，所以改了任何一頁都會整份重新合成；Azure 和本機語音的聲音每次都一樣，一句一句合成，改一句只重新合成那一句，字幕也照每句實際的時間排。用 Gemini 時旁白的文字會送到 Google，用免費額度的金鑰時，送出的內容可能被用來改進 Google 的產品。已經有做好的簡報時，給匯出的 PDF 或每頁一張圖，一頁就是影片的一頁，簡報只在本機轉圖、算圖。裝了逐字時間（見下面）時，條列與字幕照每個字實際念到的時間出現；沒裝時照字數比例估（Azure、本機語音在每一句之內估）。也可以從一段錄音開始：自己講一遍做了什麼，Claude 轉成文字（有金鑰時用 Gemini，錄音會送到 Google；沒有時在本機用逐字時間的模型轉，不送出去），再整理成一頁一行的旁白；分鏡表的詞彙表（`glossary`）讓人名、產品名寫對。旁白可以用 AI 合成，也可以**保留原音**：影片直接用這段錄音的聲音，Claude 挑要用的句子、調順序，在停頓的地方剪接，字幕照每個字念到的時間出現；全程在本機做，不用錢、錄音不送出去，也不會加錄音裡沒有的話。用樣本複製聲音還沒做。

[![口述簡報做的週報：從一段 78 秒的手機錄音做成，藍色標題頁、打開頁面的時間從 4 秒降到 1.2 秒、客服單的條列、新版 dashboard 的時間軸、停電提醒與下週重點，底部有字幕](examples/weekly-report/demo.gif)](examples/weekly-report/demo.mp4)

從一段 78 秒的手機錄音做成的週報：在本機轉成逐字稿，整理成 6 頁，旁白用 Gemini（Kore）合成，全長 53 秒。GIF 沒有聲音，點圖看[有旁白的 MP4](examples/weekly-report/demo.mp4)；分鏡表與腳本在 [`examples/weekly-report/`](examples/weekly-report/)。

**本機語音**：沒有金鑰（或分鏡表寫 `"tts": "local"`）時，旁白在使用者的電腦上用 PrimeTTS v2 合成：台灣腔的女聲，中英夾雜的句子也念得出來。不用錢、文字不會送出去，但聲音比雲端的平。第一次用時 Claude 會先問過，才下載約 394 MB（模型、字表與 ONNX 執行環境；裝好後佔約 575 MB）到 `~/.cache/make-demo-video/local-tts`；安裝外掛本身不會多裝任何東西。授權是 Apache-2.0、MIT 與 CMU 字典的聲明（見 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)）。要注意的一點：PrimeTTS 沒寫訓練音檔是哪個模型合成的；同一個聲音在 PrimeTTS v2.1 寫明來自 Microsoft 的 VibeVoice，而 Microsoft 寫明 VibeVoice 只限研究用途、不建議商用。這不是授權條款，但要拿本機語音做商用影片前請自己評估，影片上也保留「AI 旁白」的標章。

**逐字時間**：旁白合成好之後，不管用哪一家，每一頁的音檔都在使用者的電腦上做一次語音轉文字（SenseVoice，透過 sherpa-onnx），條列與字幕照每個字實際念到的時間出現。不用錢、聲音不會送出去。第一次用時 Claude 會先問過，才下載約 176 MB（模型、簡繁字表、轉錄音時切段用的小模型與 sherpa-onnx 執行環境；裝好後佔約 283 MB）到 `~/.cache/make-demo-video/word-timing`；沒裝時照字數估。SenseVoice 模型是 FunASR 的模型授權，要求註明出處、保留模型名稱（見 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)）。

操作示範只做 16:9，面板不會給 9:16。鏡頭固定 8 段，腳本是一句標語加 3–5 步操作：在面板上增刪或調整步驟（標語不能刪），再按「照腳本重排分鏡」，Claude 會照鏡頭順序重配，多一步就讓「點 → 展開 → 看細節」再跑一輪。

招牌片每次的概念與畫面都不同，從讀素材到出片約 10 分鐘、十幾萬 token；定稿後改字、重出都從同一份 `reel.html` 改，逐拍修改每次 1–3 分鐘。

### 安裝

```bash
claude plugin marketplace add muchuanhung/make-demo-video
claude plugin install make-demo-video@make-demo-video --scope user
```

安裝後新開的 session 才會載入。需要 Node 22 以上與 Google Chrome；ffmpeg 已附在套件裡。

### 使用

```text
/make-demo-video 把這個 repo 做成 README 用的 demo 影片
/make-demo-video https://example.com 做一支 20 秒的直式介紹影片
```

面板在 VS Code 的 Claude 聊天面板，以及支援 kitty graphics 的終端機（Ghostty、kitty）顯示縮圖；沒有面板的環境（例如 `claude -p`）會改用對話框問同樣的問題。

影片預設輸出 720p（1280×720，直式 720×1280）。要放社群、簡報或全螢幕播放時，跟 Claude 說要 1080p：它會在分鏡表寫 `"size": 1080`（之後重出也照這個），或在 `render.mjs`、`signature.mjs render` 加 `--size 1080`。版面不變，只提高像素密度；MP4 會變大、算圖會變慢（實測見 [docs/architecture.md](docs/architecture.md)），GIF 一樣是 640 寬。

要把 demo 放進別人的專案時，跟 Claude 說**匯出成資料夾**：裡面有播放器、文字和截圖，加上一支小的算圖腳本，只依賴兩個 npm 套件。對方不用裝這個 plugin，就能改字、換截圖，再用 `npm run render` 重出（目前支援快節奏導覽與操作示範）。

已經有終端機或 App 的螢幕錄影？把檔案給 Claude，說**把這段錄影剪成 GIF**：打字和操作照原速，等待加速，閒置剪掉，你指定的區域蓋上純色。畫面上的內容不會重畫，檔案裡的聲音和地點資訊也不會帶出去。

### 用它做的影片

用它做了影片嗎？歡迎貼到 [Show and tell](https://github.com/muchuanhung/make-demo-video/discussions/categories/show-and-tell)，附上專案連結和用的剪法，精選的會列在這裡。

卡住了，或剪法不適合你的素材？[開個 issue](https://github.com/muchuanhung/make-demo-video/issues/new)，寫你給了什麼、做出來是什麼樣子；下一個剪法就照這些回饋決定。

### 實測過

包含面板的完整流程只在 macOS 上實測過。Linux 與 Windows 由 CI 在每次改程式時跑腳本測試，並實際算兩支範例影片。不保證之後的 Claude Code 版本。

- VS Code 的 Claude 聊天面板（Claude Code 2.1.331）：從網址做一支 9:16、9 幕的影片，① 到 ④ 全程用面板操作。
- `claude -p`：選項、重畫一幕、插入一幕都照預期產出。
- 素材：網站有 weather-board、發發菜單、Kinutabi、Syntax Atlas，桌面 App 截圖有 GoNavi，還有這個 repo 自己；16:9 與 9:16 都算過。
- Linux 與 Windows（GitHub 的機器，2026-12-24）：MP4、GIF 都做得出來，中文正常。字型跟 macOS 不同，字的形狀和粗細會有一點差別。
- 沒測過：終端機裡的面板畫面，以及 Windows、Linux 上的面板。

### 檢查

```bash
claude plugin validate .
claude plugin test .
node --test tools/*.test.mjs
cd skills/make-demo-video && npm ci && npm test && node scripts/thumbs.mjs --check
```

想改程式、加剪法或鏡頭模板，先看[架構與開發說明](docs/architecture.md)。

### 授權

MIT，見 [LICENSE](/LICENSE)。名稱與 logo 的使用方式見 [TRADEMARK.md](/TRADEMARK.md)。
