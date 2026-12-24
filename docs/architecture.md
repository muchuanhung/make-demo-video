# 架構與開發說明

給想改程式、加剪法或加鏡頭模板的開發者。怎麼安裝、怎麼用，見 [README](../README.zh-TW.md)。

## 一句話

make-demo-video 是一個 Claude Code plugin，由三塊組成：

- **skill**：寫給 Claude 讀的流程說明，帶它走完四步。
- **mod**：VS Code 旁邊的四步進度面板。
- **一組 Node 腳本**：負責截圖、檢查與算圖。

影片不是錄螢幕。每一格都是「時間 t 的純函式」：瀏覽器打開一頁播放器，腳本逐格呼叫 `window.seek(t)` 並截圖，再交給 ffmpeg 合成 MP4 和 GIF。

## 架構圖

```mermaid
flowchart LR
  user([使用者])
  subgraph CC[Claude Code]
    claude[Claude<br/>照 SKILL.md 與 cut.md 做事]
    panel[mod 面板<br/>hooks/register.tsx]
  end
  subgraph skill[skills/make-demo-video]
    md[SKILL.md<br/>cuts/*/cut.md]
    scripts[scripts/*.mjs]
    player[player/<br/>player.js・player.css]
  end
  subgraph out[輸出資料夾 docs/demo/]
    files[script.md・style.json<br/>storyboard.json 或 reel.html<br/>截圖＋錨點檔]
    result[demo.mp4・demo.gif・demo.html]
  end
  chrome[(Chrome<br/>playwright-core)]
  ffmpeg[(ffmpeg-static)]

  user -- /make-demo-video --> claude
  user -- 按鈕、改字、排序 --> panel
  claude -- 讀 --> md
  claude -- 寫檔、跑腳本 --> files
  claude -- show_options / show_concepts --> panel
  panel -- 從工具呼叫認出進度 --> claude
  panel -- 直接改檔、跑 frames.mjs --> files
  panel -- 按鈕變成下一則訊息 --> claude
  scripts -- 讀 --> files
  scripts -- 組播放器頁面 --> player
  scripts -- 逐格 seek＋截圖 --> chrome
  scripts -- 合成 --> ffmpeg
  ffmpeg --> result
```

三塊之間只透過**輸出資料夾裡的檔案**和**對話訊息**溝通，彼此不呼叫對方的函式：

- Claude 寫檔、跑腳本。
- 面板從 Claude 的工具呼叫認出進度，使用者在面板上的操作要嘛直接改檔，要嘛變成一則訊息送回給 Claude。
- 腳本只讀檔、寫檔。

## 目錄

| 路徑 | 是什麼 |
|---|---|
| `.claude-plugin/` | plugin 與 marketplace 的設定 |
| `hooks/register.tsx` | mod 面板：四步進度、兩個 MCP 工具（`show_options`、`show_concepts`）、所有按鈕 |
| `hooks/register.test.tsx` | 面板的測試，檔案系統與指令都用記憶體裡的假資料 |
| `types/index.d.ts` | 面板狀態的型別（`Run`、`Choice`、`SceneRow`…） |
| `skills/make-demo-video/SKILL.md` | 給 Claude 的四步流程，以及面板會送來的每一種訊息該怎麼處理 |
| `skills/make-demo-video/cuts/<id>/` | 剪法包：`meta.json`、`cut.md`、`thumb.png`，生成式剪法另有 `kit.html` |
| `skills/make-demo-video/styles/` | 內建風格檔與面板用的縮圖 |
| `skills/make-demo-video/player/` | 播放器：分鏡表＋風格 → 任一時間點的畫面 |
| `skills/make-demo-video/export/` | 匯出資料夾時原樣複製給對方的檔案：算圖腳本、英文說明、授權 |
| `skills/make-demo-video/scripts/` | 所有 Node 腳本與它們的測試 |
| `examples/` | 範例分鏡表與 README 的兩支動圖：`showreel/`（招牌片）、`skill-flow/`（面板操作，用 HTML 重建面板，改了 `hooks/register.tsx` 的畫面要跟著改 `flow.html`）。`github-readme.mjs` 把本機的 README 排成 GitHub 上的樣子，給兩支動圖截素材，`webp.mjs` 把成片轉成 README 用的動態 WebP |
| `docs/logo/` | logo（#61）：`logo-*` 有名稱、`mark-*` 只有圖形，`light` 用在淺底、`dark` 用在深底；`favicon.svg` 是 32px 以下用的加粗版，深淺色自動切換。重點色是天藍，深底 `#38bdf8`、淺底 `#0284c7`。名稱是 JetBrains Mono Bold 轉成的外框，字型檔沒有放進來。`social-preview.png` 是貼 repo 連結時顯示的卡片，由 `social-preview.mjs` 產生，改了要自己到 repo 的 Settings 上傳 |

## 兩條算圖管線

剪法分成兩種，算圖的路徑也不同。

### 鏡頭模板剪法（fast-tour、walkthrough）

Claude 只寫高階的分鏡表：每一幕挑一個鏡頭模板（`shot`），再填上字和錨點。從分鏡表到影片的每一步都在程式裡，所以**同一份分鏡表永遠算出同一支片**。

```mermaid
flowchart TD
  sb[storyboard.json<br/>每幕 shot＋heading＋image＋to] --> load
  anchors[截圖旁的錨點檔<br/>home-full.json] --> load
  subgraph load[lib.mjs loadStoryboard]
    exp[shots.mjs expandShots<br/>walkthrough.mjs expandWalk、app-shot.mjs expandApp<br/>模板展開成低階幕 kind]
    val[欄位檢查<br/>錯誤就丟出、擋下算圖]
    cam[planPages → camera.mjs planCamera<br/>page 幕的運鏡排成關鍵格]
    lint[lintShots＋攝影機提醒<br/>提醒不擋算圖]
    exp --> val --> cam --> lint
  end
  load --> build[lib.mjs buildPlayer<br/>分鏡表、風格、截圖 base64、cameraRuntime<br/>全部內嵌進一個 HTML]
  style[style.json 或內建風格] --> build
  build --> html[demo.player.html]
  html --> render[render.mjs<br/>逐格 seek t → 截 PNG（只出 MP4 時截 JPEG）→ ffmpeg stdin]
  html --> frames[frames.mjs<br/>每幕一格縮圖＋lint.json，給面板<br/>畫面檢查 inspect.mjs、transitions.png]
  render --> mp4[demo.mp4]
  render --> gifsrc[GIF 中間檔<br/>同一個 ffmpeg 分一路，無損] --> gif[demo.gif]
  render --> page[result-page.mjs<br/>demo.html 結果頁]
```

重點：

- **模板在 Node 端展開**（`shots.mjs`、`walkthrough.mjs`、`app-shot.mjs`），播放器只認得低階幕別（`KINDS`：title、phone、card、page…）。所以加模板通常不用動播放器。
- **錨點檔**是 `capture.mjs --full` 截長圖時一起寫的，記錄頁面上每段標題的位置。分鏡表寫的是「捲到哪段字」，不寫像素；找不到那段字就擋下來，並列出截圖上有哪些字。
- **錯誤和提醒分兩層**：`loadStoryboard` 遇到錯誤會丟出例外，擋下算圖；`lintShots` 和攝影機檢查只回傳提醒，例如字停不夠久、相鄰兩幕太像。提醒交給 Claude 修，`check.mjs` 只跑這一層，不開瀏覽器，一秒內完成。
- **算出來的畫面檢查**（`inspect.mjs`，#58）：分鏡表看不出字實際排出來的位置，所以 `frames.mjs`（面板改分鏡表後自動跑）和 `render.mjs`（截圖前）會開播放器 seek 到幾個時間點，在瀏覽器裡量座標、在 Node 端判斷。提醒的格式跟 `lintShots` 一樣（`{ row, message }`），併進 `lint.json` 讓面板照幕顯示；不擋算圖，檢查本身出錯也只印一行。
  - **字**：每一幕的最後一格（旁白頁加每句字幕的中間）量每段字的每一行，有沒有超出畫面或被 `overflow` 外框切到。播放器的字動畫都是進場後停住，最後一格就是最大範圍；轉場時字被推出畫面是設計，不算。`text-overflow: ellipsis` 是刻意截斷（終端機視窗名稱、網址列），不量。同一幕的同一段字只提醒一次。
  - **手機停住時的 `to`**：展開模板時把 `to` 的錨點記成 `look`（錨點佔截圖寬高的比例、捲到 `to` 的關鍵格時間），跟手機捲動用同一個錨點。在螢幕裡放一個一樣大的透明方塊，量它在手機停好時和最後一格露在畫面上的比例。「停好」照播放器的算法：這一幕的動畫晚 `delay` 秒開始（zoom、blur），還要等轉場和手機進場結束。手機固定轉 3.5 度，轉過的外接框會把露出比例算高，所以量的時候先把轉角拿掉。錨點在截圖左右兩邊外面（x 超出 0–1）就是網頁上藏起來的字。看得到但太小也提醒：一行的高度＝方塊高度 ÷ 行數（`capture.mjs` 記在錨點的 `lines`，上下重疊超過一半算同一行；錨點的 `box` 也只量文字節點的框，不含標籤、徽章的內距。按鈕、連結的 `box` 量整個元素給游標點（有 `aria-label` 的也是），字本身的框另外記在 `textBox`；量字大小時優先用它；`display: contents` 的元素本身沒有框，裡面的字照常算；舊的錨點檔要重截才準，沒有 `lines` 當成一行，只會少報），不到 `MIN_LINE_PX`（14，CSS 像素＝720p 畫面的像素，量的是字框高，約等於 10px 的中文字）就提醒。門檻寫在 `LOOK_VISIBLE`、`LOOK_COVERED`、`MIN_LINE_PX`。手機停在 `to` 多久則在 `lintShots` 檢查（分鏡表就算得出來，不用開瀏覽器）：模板一半時間捲到 `to`（cta 45%、有銜接的 intro 60%），剩下的時間扣掉轉場晚開始的 `delay` 要夠看那段字，`to` 的字數算一半。時間從關鍵格算，錨點檔沒有 `box`（量不了 `look`）也照樣檢查；toggle 前後兩半都停在 `to`，不檢查。
  - **點一下**（#60 第 3 項的簡化版）：手機鏡頭的 `to` 對到能點的錨點（`click`）時，`shots.mjs` 在這一幕寫 `tap`（這一幕動畫的第幾秒、佔截圖寬高的比例），停好（捲到 `to`，而且手機進場的 `TIMING.phoneSettle` 0.5 秒過了；畫面檢查用同一個常數）0.2 秒後點在字的右下角，按下去後剩不到 0.5 秒就不寫，改由 `lintShots` 提醒加幾拍。播放器把觸控點和光圈放在手機螢幕裡，跟著截圖捲動、一起傾斜；點完 0.5 秒內收乾淨，最後一格沒有觸控點，交棒不受影響。只演點的動作，點了之後的畫面留給操作示範與 #59。
  - **App 截圖**（#59，`app-shot.mjs`、`app-layout.mjs`）：`app`、`app-click` 展開成 `page` 幕，跟操作示範用同一台攝影機和游標（`planPages`），所以下一幕用同一張截圖時攝影機接著走。`app-click` 是一句話兩段 `page`（像 `toggle`），`rows` 記 `views: 2`，算節奏時當兩個鏡頭。運鏡是固定秒數，加的拍數全部變成停住的時間。攝影機排好後 `finishApp` 才挑 `heading` 放哪個角落：要點的字（點下去那一刻）和 `to`（最後一格）換算成畫面位置，照左下、左上、右下、右上挑第一個不重疊的，寫進 `captionAt`；卡片大小在 Node 端用字數估（`captionRect`），數字跟 `player.css` 的 `.is-page .caption` 一致，`app-shot.test.mjs` 用瀏覽器量過。截圖不是 `capture.mjs` 截的，錨點檔由 `label-image.mjs` 產生（Claude 看格線圖標位置，再看畫了框的檢查圖），不裝文字辨識；它寫的 JSON 帶 `"by": "label-image"`，只覆蓋有這個記號的檔案。
  - **換鏡頭交棒**（#60 第 4 項）：`shots.mjs` 決定哪些換幕要交棒，把要接的框（佔截圖寬高的比例）寫在這一幕的 `handoff`：上一幕手機記了 `look` 時，zoom（作品卡）、iris（結尾，沒寫 `irisFrom`）接整段 `to`；`stat` 的 `value` 寫在上一幕 `to` 對到的錨點裡時，只接那個數字（`numberBox`，這時轉場改成 iris）。數字的位置是 `capture.mjs` 截圖時記在錨點的 `nums`；比的是截圖上真的有的字，不是分鏡表寫的 `to`，舊的錨點檔沒有 `nums` 就照原本的轉場。畫面上的位置在播放器裡量：手機幕在螢幕裡放一個跟著截圖捲動的透明方塊（`.handoff-probe`），換幕時把上一幕畫在最後一格量方塊的中心和高度（手機是斜的，高度拿掉轉角再量），zoom 往它衝、iris 從它展開，`stat` 的數字從它的大小和位置放大回原位（0.6 秒，兩邊都量字的範圍）。紙卡風格的幕會內縮、歪斜，量到的位置要換算成幕自己的座標。截圖還沒載入時量不準，不記下來，下次再量。
  - **轉場總表** `frames/transitions.png`：每個換幕截換幕前、轉場中間、新一幕進場停好三格。轉場秒數和 `delay` 從播放器的 `window.timeline` 讀，不另外抄一份。
  - **錨點挑錯抓不到**：`look` 跟捲動用同一個錨點，挑錯時方塊也放在挑錯的位置，量起來一定看得到。重複的字靠 `lintShots` 的錨點提醒（#55）。招牌片走 `signature.mjs beats` 自己的檢查（含 clip-path 切字，#54），不經過這裡。
  - **不檢查「哪一格算太久」**：逐格算圖時每格都在等瀏覽器下一次畫面更新（實測三支範例中位數 31–34 ms、p95 35–36 ms，各幕差不多），算得慢只會讓算圖變久，成品不會卡頓。
  - **代價**：`frames.mjs` 多截轉場總表，同一份分鏡表從約 1.2 秒變約 2.2 秒；`render.mjs` 的檢查本身幾十毫秒。
- **動態模糊**：`--motion-blur N` 讓每格拍 N 張再用 ffmpeg 的 `tmix` 平均，但子格不跨過換幕，硬切才不會疊影。
- **多分頁平行算圖**（`parallel.mjs`）：同一個瀏覽器開 `--pages` 個分頁（預設照 CPU 核心數，最多 8 個），第 i 格固定交給第 i % N 個分頁，算好照順序寫進 ffmpeg。截圖大多在等瀏覽器的下一次畫面更新，多開分頁能把等待疊起來。實測（1280×720，一般剪法）：只量截圖時 8 個分頁的吞吐量 Mac（M4 Pro）約 3.8 倍、GitHub Actions 4 核機器約 2.7 倍；整支算圖（含開瀏覽器與 ffmpeg）在 Mac 上 weather-board 24 秒的片從 17.5 秒變 4.1 秒、操作示範範例從 24.0 秒變 4.5 秒。固定分配是因為 Chrome 放大截圖時的點陣化會受那個分頁先前畫過哪些格影響（最多差 6/255）：分配固定，重算時這些差異不會跟著變，只剩分頁同時點陣化偶發的 1/255。一格一格算（`--pages 1`）重算時本來也偶有細微差異（weather-board 實測 PSNR 52 dB 以上），所以兩種都不保證逐格位元相同。
- **GIF 不從 MP4 轉**（`encode.mjs`）：算圖的 ffmpeg 把截圖分成兩路，一路壓 MP4，另一路縮成 GIF 的寬度和張數、用 ffv1 無損存成中間檔（放在系統暫存資料夾裡用 `mkdtemp` 開的私人資料夾，Linux 共用的 `/tmp` 才不會被別人先放連結），算完再轉 GIF，網點用最細的 bayer（`bayer_scale=5`）。從 MP4 轉時每格都帶著有損壓縮的細微雜訊，GIF「只重畫有變的區塊」（`diff_mode=rectangle`）幾乎省不了；預設粗細的網點則讓平面介面的色塊壓不下去、字邊長出顆粒；完全不加網點，大片漸層又會一圈一圈的色階。最細的 bayer 網點只加在調色盤裡沒有的顏色上，色塊和字一樣乾淨，漸層只鋪一層很淡的網點，檔案比完全不加多 3–10%。所以要做 GIF 時截圖改用 PNG：JPEG 的雜訊一樣會讓 GIF 變大。PNG 用 Chrome 的 `optimizeForSpeed`，像素跟一般 PNG 完全一樣，一張約 17 ms，比 Playwright 的 JPEG（約 34 ms）還快，只是檔案比較大。CDP 截圖要帶 `clip`：招牌片是先開分頁再改尺寸，不帶的話會截到視窗實際的大小。PNG 沒有色彩標記，MP4 要自己標成 BT.601（`bt470bg`），播放器才不會當成 BT.709 解碼。實測（2026-12，Mac M4 Pro）：三支 16:9 快速導覽 GIF 小 15–19%、算圖多 0.6–1.2 秒；weather-board 小 25%；招牌片 showreel（60fps、每格 3 張子格）小 13%，算圖從 18.4 秒變 23.5 秒左右，多約三成。GIF 太大時用 `--gif-colors 64` 再小兩成左右，漸層的網點會粗一點。
- **1080p 只調像素密度**（`outputSize`，#57）：版面一律照 1280×720（直式 720×1280）的 CSS 尺寸排，`--size 1080` 或分鏡表的 `"size": 1080` 只把分頁的 `deviceScaleFactor` 調成 1.5，截出來就是 1920×1080，模板、攝影機、自動檢查都不用改。CDP 截圖的 `clip.scale` 要跟著像素密度，寫死 1 會截回 CSS 尺寸。招牌片要先讀 `SIGNATURE` 的尺寸才知道倍數，所以讀完再用新的像素密度重開分頁；`SIGNATURE` 的寬高限定 1280×720、720×1280、1080×1080（其他尺寸放大 1.5 倍可能變成奇數寬，libx264 不收）。合輯（`reel.mjs`）一律帶 `--size 720`，各段尺寸才接得起來。網頁截圖要夠清楚：手機截圖本來就是 2 倍，桌機截圖用 `capture.mjs --scale 2`；攝影機照「頁面寬佔畫面多少」換算，錨點檔一樣是 CSS 像素，所以 2 倍的截圖不用改分鏡表（同一支操作示範換成 2 倍截圖，構圖 SSIM 平均 0.996）。實測（2026-12，Mac M4 Pro）：GoNavi 快速導覽 MP4 2.15 → 3.57 MB、算圖約 1.9 倍；操作示範約 3 倍；招牌片 showreel 約 2 倍；GIF 大小幾乎不變。
- **匯出資料夾**（`export.mjs`，#67）：給不想依賴這個工具的 repo。分鏡表先照平常的方式展開、排好運鏡，寫成 `data.js`；播放器跟 `buildPlayer` 用同一份 HTML（`playerHtml`），只是資料改讀 `data.js`、截圖改讀 `images/`。只留播放器會讀的欄位，`camera` 這種改了也沒作用的拿掉；播放器多讀一個欄位時，`export.test.mjs` 會提醒要加進清單。截圖只帶畫面用到的；錨點檔拿掉 `url`，截圖時的網址可能是本機、測試站或帶 token。`export/render.mjs` 是另外寫的小腳本，不 import 任何我們的檔案，編碼參數跟 `encode.mjs`、`render.mjs` 一樣，改那邊要一起改，`export.test.mjs` 會比對兩邊的參數；它也會在匯出的資料夾重出一次，跟 `render.mjs` 的結果逐格比對。
- **螢幕錄影剪接**（`screen-recording.mjs`，#66）：唯一不經過瀏覽器算圖的輸出，直接用 ffmpeg 剪使用者的錄影。找剪接點時把錄影縮成 320 寬的灰階、每秒 10 格，切成 8×8 的格子，看哪些格子變了：1.2 秒內沒變過的格子一直出現是動作（打字、移動滑鼠），同一格一直重複變是等待（轉圈），一次變 1% 以上的畫面也算動作（捲動時同一塊也會重複變，只看格子會誤判成等待）。不動的時候跳出新內容，而且之後沒再變，就從那一刻切開，免得留下結果出現前的空等、剪掉結果。結果寫成 `cut.json` 給人改，不直接出片。螢幕錄影在畫面不動時常常不寫新的一格，所以分析、存圖、算圖都先轉成固定格數，三邊看到的才是同一個畫面；轉換時畫面會挪到最近的一格，遮蓋的時間前後各多留 0.05 秒。還沒遮的畫面只放系統暫存資料夾。遮蓋在剪接之前做，時間都用原本錄影的秒數；邊界對齊到偶數像素，因為 yuv420 兩個像素共用一個顏色，不對齊會透出底下的顏色。GIF 跟其他剪法一樣從無損的中間檔轉（`gifArgs`）。實測（2026-12，Mac M4 Pro）：70 秒的終端機錄影剪成 22 秒、GIF 0.4 MB，找剪接點約 1 秒、算圖約 3 秒；上次手動剪同一段是 24 秒。
- **音軌**：只有口述簡報有（旁白），其他剪法輸出無聲 MP4。

### 口述簡報（narrated-slides）

口述簡報也走鏡頭模板這條管線，差別是**每一頁的長度跟著旁白走**。旁白先合成成音檔，`loadStoryboard` 讀音檔長度算出秒數，再展開模板。

```mermaid
flowchart TD
  deck[import-deck.mjs<br/>PDF 或圖片資料夾 → deck/page-NN.png、pages.json] -.-> sb
  rec[transcribe.mjs<br/>錄音 → transcript.md（Gemini 或本機 SenseVoice）<br/>Claude 整理成 script.md] -.-> sb
  sb[storyboard.json<br/>slide-*（標題、條列、數字、時間軸、進度環、引言、整頁簡報）＋narration] --> narrate
  subgraph narrate[narrate.mjs]
    dry[--dry-run：要合成幾段、多少字、大約多少錢] --> ask{使用者同意<br/>有面板：④ 按「生成配音」<br/>沒有面板：Claude 用 AskUserQuestion 問}
    ask -- 同意 --> tts[tts.mjs synthesize<br/>Gemini、Fish：整份一次合成，splitDeck 切回每一頁<br/>Azure、本機：一句一句合成，接成每一頁並記下句界<br/>429 等一下再試；切掉 Gemini 結尾的 C2PA 內容憑證]
    tts --> words[word-timing/recognize.mjs<br/>每一頁的音檔做語音轉文字（本機，裝了才做）<br/>同一個模型、同一個音檔做過的就跳過]
  end
  words --> files[narration/雜湊.wav（每頁）<br/>narration/雜湊.json（逐句合成的句界、逐字時間）<br/>narration/sentences/雜湊.wav（每句）<br/>narration/index.json 記聲音]
  files --> attach[narration.mjs attachNarration<br/>頁長＝留白＋旁白長<br/>條列在旁白念到時出現<br/>字幕與條列：有逐字時間照它（align.mjs 對回原文），沒有時有句界照句界、再沒有照字數比例]
  sb --> attach --> load[lib.mjs loadStoryboard<br/>展開成 title、points、image 幕]
  load --> render[render.mjs<br/>mixdown.mjs mixNarration：旁白放到起點<br/>音軌只有旁白]
```

重點：

- **音檔用「供應商、模型、聲音、語氣、文字」的雜湊命名**：改了字的頁就對不到音檔；重新算圖不呼叫 API。
- **供應商與聲音**：分鏡表最上層的 `tts`（gemini、azure、fish、local；沒寫時有 `GEMINI_API_KEY` 用 gemini，沒有用 local）與 `voice`，面板 ④ 的按鈕寫的就是它們；`voice` 沒寫時看各家的環境變數，再沒有用那一家的預設。`tts.mjs` 的 `resolveVoice` 只決定用哪一家、哪個聲音，`pickVoice` 再檢查金鑰。分鏡表寫了 `tts`、`voice` 而且跟 `narration/index.json` 記的不同時，`attachNarration` 照新的找音檔，找不到就當成還沒合成；沒寫 `tts` 時照上次那一家。這裡不看環境變數，算圖時沒帶 `FISH_VOICE` 這類變數、或多了 `GEMINI_API_KEY`，都找得到合成好的音檔。雲端三家都回成 16-bit PCM 的 WAV（Azure 要 `riff-24khz-16bit-mono-pcm`，Fish Audio 要 24kHz PCM 再包檔頭），Gemini、Fish Audio 整份合成後照停頓切頁，Azure 一句一句合成（見下）。
- **Gemini、Fish Audio 整份一次合成再切頁**：每頁各自呼叫 Gemini 時語速、音高都不一樣（2026-12-01 用 4 頁的範例實測：語速差 59%、音高差 3.6 個半音；整份一次合成後是 28%、2.0 個半音）。所以只要有一頁要合成，`narrate.mjs` 就把所有頁用空行接起來只呼叫一次，再由 `splitDeck` 照每頁的拍數估換頁點、在附近最長的停頓下刀；切不出來就停下、不寫音檔，由使用者決定再跑一次還是加 `--per-page` 改成每頁各自合成（自動改逐頁會付到報價的兩倍）。
- **Azure、本機一句一句合成**：這兩家的聲音每次都一樣，`PROVIDERS` 標了 `bySentence`。`sentencesOf` 照句號、問號、驚嘆號、分號切（字幕也照它切，句界才對得上），每句一個音檔放在 `narration/sentences/`（同樣的字、同樣的聲音只合成一次，改一句只重新合成那一句）；`joinSentences` 先修掉每句前後的靜音（Azure 每句後面約帶 0.85 秒，不修的話句間會停 1 秒多），再把一頁的各句接起來、句間停 0.25 秒，頁音檔旁邊同名的 `.json` 記每句的起訖。`--per-page` 對這兩家沒有作用。
- **還沒合成也能看縮圖**：對不到音檔的頁先照字數估長度（每秒 6 字），`check.mjs`、`frames.mjs` 照樣能跑，只給提醒；`render.mjs` 才擋下。
- **聲波**：`waveLevels` 從旁白音檔算出每 0.05 秒一格的音量（0–1），放進分鏡表；播放器照時間取值畫長條，不在瀏覽器裡分析聲音。
- **破音字詞典**：分鏡表的 `pronounce` 只改寫送去合成的文字（`applyPronounce`），快取鍵用改寫後的文字算，所以改詞典只會重新合成用到那個詞的頁；畫面與字幕照原文。
- **字幕與條列的時間**：有句界時（Azure、本機），`planSlide` 先找出在哪一句、再照那一句的字數比例；沒有句界時（Gemini、Fish Audio 整段合成）整頁照字數比例估。裝了逐字時間時，每個字照語音轉文字認出來的時間（`clockOf`），見下一條。
- **逐字時間**（`scripts/word-timing/`）：`narrate.mjs` 合成完，對每一頁的音檔跑一次 SenseVoice（`recognize.mjs`，透過 sherpa-onnx-node；先轉成 16 kHz），認出來的字、每個字開頭的秒數與音檔的指紋（`audio`，內容的 sha256 前 16 碼）存在頁音檔旁的 `.json`（`words`），不管是哪一家合成的，換供應商也不用改。同一個模型、同一個音檔做過的就跳過；音檔換過（重新合成、只重做一頁）指紋就對不上，重做逐字時間，排時間時也不會拿舊的字幕時間套在新音檔上。`align.mjs` 在排時間時把認出來的字對回旁白原文：照編輯距離對齊，簡體字照 OpenCC 的簡繁字表（存在 `words.variants`）算跟繁體一樣，數字對國字算半個錯，縮寫被拆成字母念時整串對回那個詞；對不到的字照前後內插，SenseVoice 的時間比開口早約 0.07 秒（`LEAD`）。原文的字一模一樣的不到三成就當成對不上，退回字數估。模型、字表、執行環境裝在 `~/.cache/make-demo-video/word-timing`（`assets.mjs`，照 sha256 驗證，換模型或升版會重裝）；還沒裝時 `narrate.mjs` 照樣合成，只印出怎麼裝。
- **金鑰**：只從環境變數讀（`GEMINI_API_KEY`、`AZURE_SPEECH_KEY`、`FISH_API_KEY`），只放在請求標頭；費用由金鑰的帳號付。
- **本機語音**（`scripts/local-tts/`）：PrimeTTS v2（MB-iSTFT-VITS，16 kHz）的前處理與推論改寫成 Node，不需要 Python、PyTorch。`reading.mjs` 先把數字、日期、時間、金額寫成念法；`frontend.mjs` 中文用 `g2pw.mjs`（g2pW 的 BERT 模型挑破音字的讀音）轉注音、英文用 `g2p-en.mjs`（CMU 字典，查不到用 g2p_en 的 GRU 推）轉 ARPAbet，再轉成模型的編號；`primetts.mjs` 插空白後送進 ONNX 模型；`engine.mjs` 收到的是 `sentencesOf` 切好的一句，句子裡還有英文句點時再切開分段念（太長的句子模型容易念糊）。改寫時拿 Python 原版的輸出逐字對過（一次性的對照，不在測試裡；之後改念法規則不影響這三個模組）。模型、字表與 onnxruntime-node 都不在 repo、也不在外掛的依賴裡：`assets.mjs` 第一次用時問過使用者才下載到 `~/.cache/make-demo-video/local-tts`，每個檔案照 sha256 驗過才改名；onnxruntime-node 用 npm 裝到同一個資料夾（`--ignore-scripts`），`engine.mjs` 用 `createRequire` 從那裡載入。本機語音一句一句合成（見上面）。各元件的授權與訓練資料的風險見 `THIRD_PARTY_NOTICES`。
- **錄音輸入**（`transcribe.mjs`、`recording.mjs`）：用 ffmpeg 把錄音轉成 16 kHz 單聲道。有 `GEMINI_API_KEY` 時壓成 Opus（24 kbps）直接放進 `generateContent` 的請求（`gemini-3.8-flash`，提示裡帶詞彙表，要求台灣繁體、英文照原樣、數字寫阿拉伯數字、不摘要），送出與 429、5xx 的重試跟旁白合成共用 `http.mjs`；回應只轉了前半段就停（`finishReason` 不是 `STOP`）時照樣寫出來，終端機與逐字稿最後都標出停下的原因；沒有金鑰或 `--provider local` 時在本機轉：Silero VAD 照有沒有人聲切成一段最長 20 秒，每段用逐字時間的 SenseVoice 轉（開反正規化，有標點、阿拉伯數字；輸出簡體字），VAD 跟逐字時間一起裝。逐字稿寫在 `transcript.md`，Claude 再照 `cut.md` 的「錄音輸入」整理成 `script.md`：轉繁體、照詞彙表改人名與產品名都在這一步，不寫程式做。詞彙表是分鏡表的 `glossary` 加上 `--glossary`（不收 `pronounce` 的原文：多半是一般詞）；`glossary` 格式不對時 `check.mjs` 只提醒，不擋算圖。最長 45 分鐘（請求大小的上限）。
- **保留原音**（`original-voice.mjs`、`audio-file.mjs`，#31）：旁白直接用使用者的錄音，只換「每一頁的音檔從哪裡來」，字幕、聲波、逐字時間、算圖都沿用合成旁白的路。`transcribe.mjs --keep-voice` 一律在本機轉，把認出來的字與標點（都帶時間）切成一句一句：標點的地方停 0.12 秒以上、沒標點的地方停 0.35 秒以上才下刀，安靜的門檻照這段錄音自己的底噪與說話音量算。結果存成 `recording.json`（錄音的相對路徑與指紋、整段共用的音量倍數、每句的起訖）。分鏡表寫 `"tts": "recording"`，每頁用 `clips` 選句子；`narrate.mjs` 照編號從原檔剪：編號相連、停頓 0.8 秒以內的連著剪，其他的前後各留最多 0.2 秒原本的環境聲、淡入淡出 0.01 秒。音檔名照錄音的指紋與 `clips` 算，只改字幕不用重剪。以句為單位、不剪句子裡的贅字：SenseVoice 只給每個字的開頭，照字切容易切到字尾。`recording` 不放進 `PROVIDERS`，因為它不是合成的供應商，面板另外認（`ORIGINAL`）。`align.mjs` 的 `compareSaid` 對照字幕與剪好的音檔，連續 4 個字以上對不上時 `check.mjs` 提醒，免得字幕寫了錄音裡沒講的話。
- **用自己的簡報**：`import-deck.mjs` 把 PDF 每頁畫成 PNG（縮放到放進 1920×1080），並取出每頁的字給 Claude 寫旁白。PDF 用 `pdfjs-dist` 在無頭瀏覽器裡畫，`page.route` 從 `node_modules` 供應 pdf.js 與字型對照表，不連外網、不上傳。每頁是 `slide-image`，展開成低階幕 `image`：圖片等比例放滿畫面，比例不同時補底色；頁尾、分頁進度、右上小聲波會蓋到簡報內容，所以不畫。
- **面板**：分鏡表有旁白頁時，面板算縮圖後接著跑 `narrate.mjs --dry-run --json`，讀 `pending`（還要合成幾段）決定給不給按鈕，`report` 照原樣顯示在 ④；按「生成配音」送訊息給 Claude 合成，旁白都合成好之前不顯示「合成影片」。沒寫 `tts` 時用哪一家看執行時的金鑰，面板與 Claude 的 shell 環境可能不同，所以訊息帶上估價時的 `--provider`，`narrate.mjs` 挑到別家就停下來，不會換一家付費。

### 生成式剪法（signature）

招牌片沒有鏡頭模板。Claude 從 `cuts/signature/kit.html` 複製骨架，每次從零寫一份 `reel.html`，只改 `SIGNATURE`、元素和 `seek` 三段。不同的片子概念不同，但定稿後的 `reel.html` 重算永遠是同一支片。

```mermaid
flowchart LR
  script[script.md<br/>鎖住的文案] --> beats
  reel[reel.html<br/>window.SIGNATURE＋seek t] --> beats
  subgraph beats[signature.mjs beats]
    s1[靜態檢查<br/>不准用 CSS animation、計時器<br/>載入的本機 JS、CSS 一起看]
    s2[每拍一張縮圖<br/>beats/beats.json・beats-sheet.png]
    s3[自動檢查<br/>畫面上的字都來自腳本<br/>關鍵句在指定時間看得到整句<br/>每拍都有動作 PSNR ≤ 50<br/>clip-path 沒切到字形<br/>最後一格接回第一格]
  end
  beats -- 檢查通過 --> panel[面板畫逐拍分鏡板]
  panel -- 合成影片 --> render[signature.mjs render<br/>60fps・動態模糊・無聲]
  render --> outv[demo.mp4・demo.gif・demo.html]
```

`reel.html` 跟播放器遵守同一個合約：`window.seek(t)` 畫出第 t 秒，`window.ready` 表示字型載入完、可以開始截圖。

### 結果頁（兩條管線共用）

`result-page.mjs` 產生 `demo.html`，兩條管線算完都會呼叫它：

- 顏色、字型、圓角取自這支影片的風格；招牌片沒有 `style.json`，由 `signature.mjs` 的 `resultLook` 從 `reel.html` 讀到的配色與字型組出一份風格，標題取腳本第一句。卡片上的灰字和重點色上的字一律經過 `readableMuted`、`readableOnAccent`，對比不到 4.5 時自動換成看得清楚的顏色（深底招牌片也看得到字）。
- 版面：直式影片是左影片右介紹。橫式和 1:1 是影片全寬，下面寬螢幕左邊放 QR 卡、右邊兩張下載卡上下排，QR 圖跟著放大；手機上排成一欄，QR 卡在下載卡上面；兩種 QR 都沒有時下載卡占滿整排。
- 分鏡表有 `url` 時放一張 QR 卡片；角落的「用 make-demo-video 做的」出處卡由 `loadCredit` 讀 `.claude-plugin/plugin.json` 的 `repository` 產生，影片本身就指向這個 repo 時不重複放，不是以 plugin 形式安裝時不放。
- 從本機（`file://`）打開時瀏覽器不理會 `<a download>`，所以頁面裡的小段 script 把下載按鈕改成直接開本機影片；放到網站上時照舊下載。
- 介面文字中英兩套：中文寫在內容裡、英文放在 `data-en`（`aria-label` 的英文放 `data-en-label`）。頁面打開時看瀏覽器偏好的第一個語言，不是中文就換成英文，網址加 `?lang=en`／`?lang=zh` 可以指定。影片標題不翻；風格說明是第 ① 步寫的中文，英文介面整段藏起來（`data-zh-only`）；英文介面的風格名稱用風格的 `id`。

## 共同的合約：每一格是 t 的純函式

播放器（`player/player.js`）和每一份 `reel.html` 都只能照 `t` 算出畫面：

- 不用 CSS animation、`transition`、`setTimeout` 或 `requestAnimationFrame`；預覽用的循環播放例外，它不參與算圖。
- 隨機數用固定種子。
- 字型載入、量好字寬以後才把 `window.ready` 設好。

這樣算圖才能隨意跳到任一格、加子格做動態模糊，面板的縮圖也跟成片一致。改播放器時，`shots.mjs` 的 `TIMING` 和 `player.js` 的時間常數要一起改。

## mod 面板

面板在 `hooks/register.tsx`，用 Claude Code 的 mod API 寫成，狀態只有一個 atom：`run`，型別是 `types/index.d.ts` 的 `Run`。

### 面板怎麼知道進度

面板不靠 Claude 回報進度，而是從工具呼叫裡認出來：

| 事件 | 面板做什麼 |
|---|---|
| `prompt.submit` 開頭是 `/make-demo-video` | 開始一次新的執行，打開面板 |
| `tool.call` 是 Skill（make-demo-video） | 同上，給「Claude 自己決定用這個 skill」的情況 |
| `tool.call` 寫了 `script.md`（Write 或 `cat > … <<EOF`） | 更新 ② 腳本，順便記下輸出資料夾 |
| `tool.call` 寫了 `storyboard.json`，或跑了 `check.mjs --storyboard` | 更新 ③ 分鏡板，並在背景跑 `frames.mjs` 重算縮圖 |
| `tool.call` 跑了 `signature.mjs beats` | 讀 `beats/beats.json`，畫逐拍分鏡板 |
| `tool.call` 用 node 跑 `narrate.mjs`，輸出裡有「旁白合成完成」 | 面板先把這個 Bash 呼叫改成在前景跑（逾時 600 秒；沒有背景工作跑完的事件可以接）。合成好了就重算縮圖，並重跑 `narrate.mjs --dry-run` 更新 ④ 的預估費用與「生成配音」按鈕 |
| `tool.call` 跑了 `render.mjs` 或 `signature.mjs render`，輸出裡有「花了 N 秒」 | ④ 完成；之後再改分鏡表或 `reel.html`，面板會標成「要重新合成」 |
| `tool.run` `show_options` / `show_concepts` | 展開 ① 的選項或 ③ 的三個概念 |

因為是從指令文字認路徑，指令前面先 `cd` 時要接上那個資料夾（見 `pathArg`、`writesIn`）。比 `startedAt` 還舊的 `storyboard.json` 不算這次的產出，除非 Claude 用 `check.mjs` 明確沿用它。

### 使用者的操作去哪裡

```mermaid
sequenceDiagram
  actor U as 使用者
  participant P as 面板
  participant F as 輸出資料夾
  participant C as Claude
  C->>P: show_options（推薦的剪法、理由）
  U->>P: 選剪法、比例、秒數，按「確定」
  P->>C: 下一則訊息「① 選好了：…」
  C->>F: style.json、script.md、storyboard.json
  P->>F: 看到寫檔 → 跑 frames.mjs
  F-->>P: frames/scene-N.jpg、lint.json
  U->>P: ↑ ↓ ✕、改字、秒數 − ＋
  P->>F: 直接改 storyboard.json、script.md（不經過 Claude）
  U->>P: ＋ 插一句、⟳ 重畫這一幕
  P->>C: 訊息「插入一幕：…」「重畫第 N 幕：…」
  C->>F: 只改那一幕
  U->>P: ▶ 合成影片
  P->>C: 訊息「合成影片：…用風格 X 算圖」
  C->>F: render.mjs → demo.mp4、demo.gif、demo.html
```

規則：**能確定怎麼改的就由面板直接改檔**（排序、刪除、改字、改拍數），**需要判斷的就交給 Claude**（插一句、重畫、換剪法）。面板送出的每一種訊息開頭都是固定字樣，Claude 該怎麼處理寫在 `SKILL.md` 的「面板送來的訊息」表格。新增按鈕時，兩邊要一起改。

### 面板的限制

- VS Code 的面板沒有 Image 元件，縮圖要包成 base64 SVG，而面板輸出上限是 256KB。所以縮圖一律用小 JPEG，總量也有上限（`SVG_BUDGET`），超過的改顯示文字。
- 面板上的編輯會照順序一個一個做（`serial`），連按時才不會讀到舊內容、互相蓋掉。
- 沒有面板的環境（例如 `claude -p`）沒有 `show_options` 工具，Claude 會照 `SKILL.md` 改用 AskUserQuestion 問同樣的問題。

## 輸出資料夾的檔案

| 檔案 | 誰寫 | 誰讀 |
|---|---|---|
| `style.json` | Claude（① 從素材取色） | render、frames、結果頁 |
| `script.md` | Claude（②），面板改字時也會改（口述簡報的頁改小標、標題、條列時不改） | 面板、`signature.mjs beats`（檢查畫面上的字） |
| `<name>-full.png` ＋ `<name>-full.json` | `capture.mjs` | 分鏡表的 `image`、`to`；`shots.mjs` 找錨點 |
| `storyboard.json` | Claude（③），面板排序、刪除、改拍數時也會改 | `check.mjs`、`frames.mjs`、`render.mjs` |
| `frames/scene-N.jpg`、`frames/lint.json` | `frames.mjs` | 面板 |
| `frames/transitions.png` | `frames.mjs` | Claude（沒有面板時看轉場） |
| `reel.html`、`beats.md` | Claude（招牌片） | `signature.mjs` |
| `beats/beats.json`、`beats-sheet.png` | `signature.mjs beats` | 面板、Claude |
| `narration/<雜湊>.wav`、`narration/<雜湊>.json`（句界、逐字時間）、`narration/index.json` | `narrate.mjs`（口述簡報） | `loadStoryboard`、`render.mjs` |
| `deck/page-NN.png`、`deck/pages.json` | `import-deck.mjs`（口述簡報用自己的簡報） | 分鏡表的 `image`；Claude 讀 `pages.json` 的字寫旁白 |
| `transcript.md` | `transcribe.mjs`（口述簡報的錄音輸入） | Claude 整理成 `script.md` |
| `recording.json` | `transcribe.mjs --keep-voice`（保留原音） | `narrate.mjs`（剪音檔）、`loadStoryboard`（算長度、檢查 `clips`） |
| `demo.player.html` | `render.mjs` | 瀏覽器預覽，會循環播放 |
| `demo.mp4`、`demo.gif`、`demo.html` | `render.mjs` / `signature.mjs render` | 使用者 |

## 擴充

### 新增一包剪法

1. 開一個資料夾 `skills/make-demo-video/cuts/<id>/`。
2. 寫 `meta.json`：
   - 必填：`id`（跟資料夾同名）、`version`、`name`、`description`、`suits`、`needs`、`defaults`（`aspect`、`seconds`、`beat`；分鏡表沒寫 `beat` 時用這裡的 `defaults.beat`，招牌片的則是 `SIGNATURE.beat` 的建議值；不排拍數的口述簡報不寫 `beat`）、`shots`。`defaults` 要跟 README 中英文剪法表的「預設」列一致，`panel-lists.test.mjs` 會對照。
   - 選填：`fixedShots: true`（鏡頭段數固定）、`steps`（`fixedShots` 剪法的操作步數上下限，`script.md` 第 1 句是標語）、`aspects`（只做得出某些比例時才寫）。
   - `shots` 只能列 `shots.mjs` 的 `SHOTS` 或 `walkthrough.mjs` 的 `WALK_SHOTS` 裡已有的模板。
3. 寫 `cut.md` 給 Claude 讀，至少要有「## 腳本」「## 鏡頭順序」「## 拍數」三節；生成式剪法則是「## 腳本」「## 概念」「## 逐拍」「## 檢查與修改」。
4. 生成式剪法（`"mode": "generate"`）的 `shots` 留空陣列，另外附一份 `kit.html` 骨架。
5. 做一張 `thumb.png`（320×180）：用 `sample/storyboard.json` 跑 `frames.mjs`，挑最能代表這種剪法的一格。內建四包的縮圖由 `examples/showreel/tiles.mjs` 一起算，配色跟 logo 一樣。
6. 在 `SKILL.md` 的剪法表加一列，README 的剪法表也一起更新。

面板會自己掃 `cuts/` 底下的資料夾，不用改面板。`cuts.test.mjs` 會檢查上面這些欄位和段落。

### 新增一個鏡頭模板

1. 在 `shots.mjs` 的 `SHOTS` 加一個模板：必填欄位、預設拍數，以及它怎麼展開成低階幕（`expandShots`）。操作示範的模板放 `walkthrough.mjs`，App 截圖的放 `app-shot.mjs`。面板 `hooks/register.tsx` 的 `SHOTS` 也要加（`panel-lists.test.mjs` 會對照）。
2. 只用得到現有低階幕別就不用動播放器；需要新的畫面時，才在 `lib.mjs` 的 `KINDS` 和 `player.js` 加新的幕別。
3. 需要的話，在 `lintShots` 加這個模板的檢查，例如字停多久、畫面有沒有對上這句話。
4. 在 `shots.test.mjs` 加測試，再更新 `SKILL.md` ③ 的鏡頭表，讓 Claude 知道有這個模板。

### 新增一個內建風格

在 `styles/` 加一份風格檔，欄位見 `SKILL.md` 的「風格檔格式」，再跑 `node skills/make-demo-video/scripts/thumbs.mjs` 重算縮圖和 `manifest.json`。

## 測試與檢查

```bash
# 腳本的單元測試（node:test）
cd skills/make-demo-video && npm ci && npm test

# tools/ 的單元測試（金鑰掃描、版本號檢查、配音試聽）
node --test tools/*.test.mjs

# 面板的測試，以及 plugin 結構檢查（不用登入；validate 原本就有幾條警告，結束碼仍是 0）
claude plugin test .
claude plugin validate .

# 風格縮圖是否跟風格檔同步
node skills/make-demo-video/scripts/thumbs.mjs --check

# 金鑰掃描、plugin.json 與 package.json 的版本號是否一致
node tools/check-secrets.mjs
node tools/check-version.mjs
```

### CI（GitHub Actions）

開 PR、合併進 `main` 時，GitHub Actions 會自動跑上面這些檢查，沒過會在 PR 上顯示是哪一項：

| workflow | 什麼時候跑 | 跑什麼 |
|---|---|---|
| `.github/workflows/ci.yml` | PR（只改文件的跳過）、每次合併進 `main` | Linux 與 Windows 各跑一次的：「腳本測試與風格縮圖」：`npm ci`、`npm test`、`thumbs.mjs --check`；「實際算圖」：`tools/smoke-render.mjs`；「tools 測試與版本號」：`node --test tools/*.test.mjs`、`check-version.mjs`。只在 Linux 跑的：「面板測試與 plugin 結構」：`claude plugin test .`、`claude plugin validate .` |
| `.github/workflows/secrets.yml` | 每個 PR、每次合併進 `main`（不看改了哪些檔案） | 「金鑰掃描」：`check-secrets.mjs` |
| `.github/workflows/release.yml` | 合併進 `main` 的 commit 改了 `plugin.json` 或 `package.json` | 版本號一致時打 tag `v<版本號>` 並建 GitHub Release；tag 已經存在就跳過 |

- **只改文件的 PR 跳過 `ci.yml`**：只改了 `.md` 或 `docs/` 底下的檔案就不跑。`SKILL.md`、`cut.md` 是 skill 本身，`README.md`、`README.zh-TW.md` 的剪法表有測試對照，這幾個改了照樣跑。金鑰最容易貼進文件，所以金鑰掃描另外放在 `secrets.yml`，每個 PR 都跑。
- **CI 不放任何金鑰**：PR 會在 CI 裡執行投稿者的程式，有金鑰就可能被讀走。測試都不呼叫 API；`ci.yml`、`secrets.yml` 只有讀 repo 的權限。發版只用 GitHub 內建的 token，寫入權限只給 `release.yml` 打 tag 的那個 job。
- **發版**：把 `.claude-plugin/plugin.json` 與 `skills/make-demo-video/package.json` 的 `version` 改成同一個新版本號，合併進 `main` 後就會自動建 Release。兩個不一致時 PR 的 CI 會先失敗。
- CI 裝的 Claude Code CLI 是固定版本（寫在 `ci.yml`）；面板用到新版 CLI 才有的 API 時，要一起升 `ci.yml` 裡的版本。

### 仍要在本機跑的

CI 會把兩支範例實際算成影片，但只檢查尺寸、長度、聲音和畫面不是空白，好不好看要人看。成片與抽出來的畫面在那次執行的 artifact（`smoke-ubuntu-latest`、`smoke-windows-latest`，留 7 天）。改了播放器或鏡頭模板時，請另外在本機算一次，看一下成片：

```bash
node skills/make-demo-video/scripts/render.mjs --storyboard examples/weather-board/storyboard.json --style studio --out /tmp/demo-check --no-open
```

要金鑰的功能（AI 配音等）也只能在本機用自己的金鑰實測。

## 開發時的幾條規則

- **Claude 執行 skill 時不改 skill 本身**：`SKILL.md` 規定 Claude 只寫輸出資料夾。開發者改 `player/`、`scripts/` 是正常的，但 Claude 跑流程時遇到做不到的效果，應該停下來回報，而不是改播放器繞過檢查。
- **畫面上的字只能來自腳本**：鏡頭模板把 `heading` 原樣放上畫面；招牌片則由 `signature.mjs` 比對畫面上每段字和 `script.md`。新功能不要讓 Claude 有機會在畫面上自己編字。
- **檢查寫成純函式**：`signatureProblems`、`lintShots`、`planCamera`、`page-actions.mjs` 都不需要瀏覽器，測試直接呼叫。要量畫面的檢查（`inspect.mjs`）也拆成兩半：瀏覽器裡只量座標，判斷寫成純函式（`textProblems`、`lookProblems`）。新的檢查請照這個寫法。
- **錯誤訊息要指到「哪一幕、哪個欄位、怎麼改」**：讀錯誤訊息的通常是 Claude，它要能照著修。
- **金鑰不進 repo**：AI 語音這類要金鑰的功能，一律從使用者的環境變數讀，誰用誰付費；repo 是公開的，金鑰被 commit 進來任何人都能拿去用。`node tools/check-secrets.mjs` 掃描整個 repo；`git config core.hooksPath .githooks` 啟用後，每次 commit 前會自動檢查，有金鑰就擋下。

## 已知限制

- 只在 macOS 上實測過。
- 操作示範只做 16:9。
