# Demo video

This folder renders `demo.mp4` and `demo.gif`. Everything it needs is here; you can edit and re-render it without any other tool.

## Render

Needs Node 22+ and Google Chrome.

```bash
npm install
npm run render
```

## Edit

Open `player.html` in a browser to preview. It loops the video; reload after each change.

| To change | Edit |
|---|---|
| Words on screen | `heading`, `caption`, `sub`, `kicker`… in `data.js`. `\n` starts a new line, `**bold**` uses the accent color |
| Numbers | A number that counts up: `to`, `prefix`, `suffix` and `decimals` inside `count`. Any other number: `value` |
| Web address | `url`. A QR code, if the video shows one, is a finished image (`qrSvg`) and keeps the old address: rebuild from `storyboard.json` to change it |
| Colors | `style.colors` in `data.js` |
| A screenshot | Replace the file in `images/`. Keep the same width-to-height ratio and layout, because the camera and scroll positions point at places in the old image |

Keep new text about as long as the old text: nothing checks whether it still fits or stays on screen long enough to read. Text can also be slightly wider or narrower on a computer with different fonts installed.

Scene lengths and camera moves in `data.js` are already worked out, so they are hard to change by hand. To add scenes or change the timing, edit `storyboard.json` and rebuild with [make-demo-video](https://github.com/muchuanhung/make-demo-video) (a Claude Code plugin). `style.json` and the `.json` files in `images/` are only used for that. Changes made in `data.js` are not copied back to `storyboard.json`.

## Use it in a README

```markdown
![Demo](demo/demo.gif)
```

Commit `demo.gif`, or host it on your site and link to it there. `node_modules/` is already ignored.

`player.html` and `render.mjs` come from make-demo-video, MIT licensed (see `LICENSE`). The words and screenshots are yours.
