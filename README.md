<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/logo-dark.svg">
    <img src="docs/logo/logo-light.svg" alt="make-demo-video" height="56">
  </picture>
</h1>

English | [繁體中文](/README.zh-TW.md)

A Claude Code skill + mod: turn your material into a demo video (MP4 + GIF) in minutes.

- **Skill**: `/make-demo-video` reads the material, writes a script, lays out a storyboard, then renders it frame by frame in a browser and joins the frames with ffmpeg.
- **Mod**: a progress pane next to the chat. Pick a cut, see a thumbnail of every scene, adjust the storyboard, and press 合成影片 (Render) when it looks right.

[![A 25-second make-demo-video showreel: the braces of the { ▶ } logo open, the play button unfolds into a storyboard, runs through four cuts, redoing a single scene and re-rendering in about 10 seconds, then folds back into { ▶ }](examples/showreel/en/demo.webp)](examples/showreel/)

### How it works

![Making a demo video from the pane in VS Code: type /make-demo-video, pick a cut and a length, check the script and a thumbnail of every scene, move one scene up, press 合成影片 (Render), and the result page opens and plays the video](examples/skill-flow/skill-flow.webp)

The pane's UI is in Traditional Chinese only.

| Step | What happens | Output |
|---|---|---|
| ① Cut | Claude reads the text, documents or URL and recommends a cut with a reason; pick the cut, aspect, length and scene count in the pane; colours always come from the material | `style.json` |
| ② Script | Claude writes the script for the chosen cut (one line per scene) | `script.md` |
| ③ Storyboard | See a thumbnail of every scene on the board; reorder, retime, insert, delete, reword or redo single scenes | `storyboard.json` |
| ④ Render | Render once you confirm | `demo.mp4`, `demo.gif`, result page |

The video is computed from the storyboard, not recorded: change a caption and it re-renders in about 10 seconds. That is for a video of about 25 seconds, MP4 and GIF, on a Mac with an M4 Pro; the signature cut has motion blur and takes a little over 40 seconds. Don't like a scene? Have Claude redo just that scene, or pick a different cut in the pane.

### Four cuts

A cut decides how the video is edited (script shape, shot order, pacing). Cuts live in `skills/make-demo-video/cuts/`, one folder each. In step ① Claude recommends 1–3 of them for your material, with a reason for the first.

| | Fast tour `fast-tour` | Signature `signature` | Walkthrough `walkthrough` | Narrated slides `narrated-slides` |
|---|---|---|---|---|
| | <div align="center"><img src="examples/showreel/assets/en/cut-fast-tour.jpg" alt="Fast tour" width="120"></div> | <div align="center"><img src="examples/showreel/assets/en/cut-signature.jpg" alt="Signature" width="120"></div> | <div align="center"><img src="examples/showreel/assets/en/cut-walkthrough.jpg" alt="Walkthrough" width="120"></div> | <div align="center"><img src="examples/showreel/assets/en/cut-narrated-slides.jpg" alt="Narrated slides" width="120"></div> |
| Answers | **What** the product has | **Who** it is | **How** to use it | **What got done** this week |
| Looks like | A tagline opener, a phone scrolling the site to the proof for each line (for desktop apps, the camera pushes into real screenshots instead), quick-cut cards; counting numbers and question cuts when the material has them | One concept from start to finish, every frame morphing out of the previous one with no hard cuts; motion blur, and a last frame that loops back to the first | The web page fills the frame and one camera follows the cursor: result first, find it, click, zoom into the detail, end on the URL; a quick run of hard cuts through a few results midway, plus one cut when the next page opens | Slides with an AI voice-over: a title slide, then bullets, a big number, a timeline, a progress ring or a quote depending on what each slide says; each appears when the narration reaches it, with captions along the bottom and a waveform that follows the voice |
| Good for | Products and portfolios with a site to screenshot, or desktop apps with a few screenshots; README GIFs | Launches, talk openers, brand reels for social | Sites or tools with a clear flow (search, switch, one-click copy) | Weekly updates, project status, feature explainers for people who can't attend live |
| Material | A website (full-page mobile screenshots) or app screenshots (16:9 only) | Product name, tagline, questions users ask; screenshots optional | A website (desktop, one screenshot per step of the flow), or step-by-step app screenshots | The points you want to cover (typed bullets) or a finished deck (PDF); a `GEMINI_API_KEY` for the best voice (optional) |
| Defaults | 16:9, 15 s, 0.4 s per beat | 9:16, 15 s, 0.5 s per beat | 16:9 only, 22 s, 0.5 s per beat | 16:9 only; length follows the narration |
| How it's built | Combines fixed shot templates | Generative: pick a concept in the pane, and Claude writes a fresh `reel.html` each time | Combines fixed shot templates | Combines fixed shot templates; the voice-over is synthesized with Gemini, or on your machine without a key |

Fast tour, walkthrough and narrated slides only combine fixed shot templates, so the same storyboard always renders the same video.

Narrated slides use **your own Gemini API key** when you have one (the `GEMINI_API_KEY` environment variable; the key's account pays), and a local voice when you don't (see below). Before synthesizing, Claude tells you how many passages and roughly how much it costs, and only calls the API after you agree. Synthesized narration is kept in the output folder's `narration/`, so re-rendering costs nothing. In the pane you can switch the provider to Azure or Fish Audio (each needs its own key) and pick a male or female voice (Gemini's Kore female voice by default when you have a key); switching re-synthesizes. Gemini and Fish Audio synthesize the whole script in one go and split it into slides so every slide sounds the same, which means editing any slide re-synthesizes the whole script. Azure and the local voice sound the same on every call, so they synthesize one sentence at a time: editing a sentence re-synthesizes only that sentence, and subtitles follow each sentence's real timing. With Gemini the narration text is sent to Google; with a free-tier key, what you send may be used to improve Google's products. If you already have a deck, give it as an exported PDF or one image per slide: each slide becomes one page of the video, and the deck is converted and rendered on your machine only. Bullets and captions appear when each word is actually spoken once word-level timing is installed (see below); without it, timing is estimated from character counts (within each sentence for Azure and the local voice). You can also start from a recording: talk through what you did, and Claude transcribes it (with Gemini when you have a key, which sends the recording to Google; otherwise on your machine with the word-timing model, nothing sent) and turns it into one line of narration per slide. A glossary of names and product names in the storyboard (`glossary`) keeps their spelling right. The narration can be synthesized, or you can **keep your own voice**: the video plays the recording itself. Claude picks which sentences to use and in what order, cuts only where you pause, and captions follow the time each word is spoken. It all runs on your machine, costs nothing, never uploads the recording and never adds words you didn't say. Cloning your voice from a sample isn't supported yet.

[![A narrated-slides weekly update in Traditional Chinese, made from a 78-second phone recording: a blue title slide, a load time dropping from 4 s to 1.2 s, bullets on support tickets, a timeline for the new dashboard, an office reminder and next week's focus, with captions along the bottom](examples/weekly-report/demo.gif)](examples/weekly-report/demo.mp4)

A weekly update made from a 78-second phone recording: transcribed on the machine, tidied into six slides and voiced by Gemini (Kore), 53 seconds in total. The GIF has no sound; click it for the [MP4 with the voice-over](examples/weekly-report/demo.mp4). The storyboard and script are in [`examples/weekly-report/`](examples/weekly-report/).

**Local voice.** Without a key (or with `"tts": "local"` in the storyboard), narration is synthesized on your machine with PrimeTTS v2: a Taiwanese Mandarin female voice that can also read English words in a sentence. It costs nothing and the text never leaves your computer, but it sounds flatter than the cloud voices. The first time, Claude asks before downloading about 394 MB (models, word lists and the ONNX runtime; about 575 MB once installed) to `~/.cache/make-demo-video/local-tts`; nothing is added to the plugin install itself. Licenses are Apache-2.0, MIT and the CMU dictionary notice (see [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)). One caveat: PrimeTTS doesn't say which model produced the audio it was trained on; the same voice in PrimeTTS v2.1 comes from Microsoft VibeVoice, which Microsoft says is for research and not recommended for commercial use. That isn't a license term, but judge it yourself before using the local voice in commercial videos, and keep an "AI voice" badge on the video.

**Word-level timing.** After synthesis, every slide's narration audio goes through speech-to-text on your machine (SenseVoice via sherpa-onnx), whatever the provider, and bullets and captions follow the time each word is actually spoken. It costs nothing and the audio never leaves your computer. The first time, Claude asks before downloading about 176 MB (the model, a simplified-traditional character table, a small voice-activity model for transcribing recordings and the sherpa-onnx runtime; about 283 MB once installed) to `~/.cache/make-demo-video/word-timing`. Without it, timing falls back to the character-count estimate. The SenseVoice model is under the FunASR model license, which asks you to credit the source and keep the model name (see [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)).

Walkthrough only renders 16:9, and the pane doesn't offer 9:16. It always has 8 segments, and its script is one tagline plus 3–5 steps: add, remove or reorder the steps in the pane (the tagline stays), then press 照腳本重排分鏡 (re-plan from the script) and Claude lays out the shots again in order; one more step adds another round of click, expand and look closer.

Signature gives a different concept and look every run, and takes about 10 minutes and 100,000-plus tokens from reading the material to the finished video; once it's final, caption changes and re-renders edit the same `reel.html`, and each beat-level edit takes 1–3 minutes.

### Install

```bash
claude plugin marketplace add muchuanhung/make-demo-video
claude plugin install make-demo-video@make-demo-video --scope user
```

Sessions started after the install load it. Needs Node 22 or later and Google Chrome; ffmpeg ships with the package.

### Use

```text
/make-demo-video turn this repo into a demo video for the README
/make-demo-video https://example.com make a 20-second vertical intro video
```

The pane shows thumbnails in the VS Code Claude chat panel and in terminals with kitty graphics (Ghostty, kitty). Where there is no pane (for example `claude -p`), the same questions are asked in a dialog.

Videos render at 720p (1280×720, or 720×1280 vertical) by default. For social posts, slides or full-screen playback, ask for 1080p: Claude adds `"size": 1080` to the storyboard (re-renders keep it), or passes `--size 1080` to `render.mjs` or `signature.mjs render`. The layout stays the same and only the pixel density goes up; the MP4 gets larger and rendering takes longer (measurements in [docs/architecture.md](docs/architecture.md)), and the GIF stays 640 wide.

Contributing a demo to someone else's project? Ask Claude to **export it as a folder**: the player, the text and screenshots, and a small render script, with only two npm dependencies. The maintainers can change the words, swap screenshots and re-render with `npm run render`, without installing this plugin (fast tour and walkthrough only).

Already have a screen recording of your terminal or app? Give Claude the file and ask it to **trim the recording into a GIF**. Typing and clicks play at normal speed, waiting is sped up, idle time is cut, and areas you point out are covered with a solid color. Nothing on screen is redrawn, and the audio and location data in the file are left out.

### Made with make-demo-video

Made a video with it? Post it in [Show and tell](https://github.com/muchuanhung/make-demo-video/discussions/categories/show-and-tell) with a link to your project and the cut you used. Selected ones get listed here.

Stuck, or the cut didn't fit your material? [Open an issue](https://github.com/muchuanhung/make-demo-video/issues/new) with what you gave it and what came out; that's how new cuts get decided.

### Tested

The full flow, pane included, on macOS only. On Linux and Windows, CI renders two sample videos and runs the script tests on every code change. No promise for later Claude Code versions.

- VS Code Claude chat panel (Claude Code 2.1.331): a 9:16, 9-scene video from a URL, steps ① to ④ all driven from the pane.
- `claude -p`: options, redoing one scene and inserting one scene produced the expected results.
- Material: websites (weather-board, 發發菜單, Kinutabi, Syntax Atlas), desktop app screenshots (GoNavi), and this repo itself; both 16:9 and 9:16.
- Linux and Windows (GitHub's machines, 2026-12-24): MP4 and GIF came out right, Chinese text included. Fonts differ from macOS, so letter shapes and weight look slightly different.
- Not tested: the pane in a terminal, and the pane on Windows or Linux.

### Checks

```bash
claude plugin validate .
claude plugin test .
node --test tools/*.test.mjs
cd skills/make-demo-video && npm ci && npm test && node scripts/thumbs.mjs --check
```

To change the code or add a cut or shot template, start with the [architecture notes](docs/architecture.md) (in Traditional Chinese).

### License

MIT, see [LICENSE](/LICENSE). For using the name and logo, see [TRADEMARK.md](/TRADEMARK.md).
