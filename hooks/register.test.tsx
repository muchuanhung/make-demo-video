import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

// 面板走完一次 /make-demo-video：① 在面板上選剪法與設定、② 腳本、③ 分鏡板（縮圖、上下移、刪除、插一句、重畫）、④ 合成影片。
// 檔案系統與指令執行用記憶體裡的假資料代替，hook 在這裡代表 engine。

const STYLES: Record<string, object> = {
  studio: { id: 'studio', name: '暖白解說', colors: { bg: '#fcfaf7', surface: '#fff', text: '#2b2726', accent: '#e2694a' } },
  neon: { id: 'neon', name: '霓虹', colors: { bg: '#120b1f', surface: '#1c1230', text: '#f5eaff', accent: '#ff3ea5' } },
}

const CUTS: Record<string, object> = {
  'fast-tour': { id: 'fast-tour', name: '快節奏導覽', suits: '有網站可截圖的產品', defaults: { aspect: '16:9', seconds: 15 } },
  'pain-point': { id: 'pain-point', name: '痛點解法', suits: '先講問題再秀解法', defaults: { aspect: '9:16', seconds: 30 } },
  signature: { id: 'signature', name: '招牌片', mode: 'generate', suits: '發表會開場', defaults: { aspect: '9:16', seconds: 15 } },
  walkthrough: { id: 'walkthrough', name: '操作示範', fixedShots: true, steps: { min: 3, max: 5 }, aspects: ['16:9'], suits: '有操作流程的網站', defaults: { aspect: '16:9', seconds: 22, beat: 0.5 } },
  'narrated-slides': { id: 'narrated-slides', name: '口述簡報', shots: ['slide-title', 'slide-points'], aspects: ['16:9'], suits: '週報', defaults: { aspect: '16:9', seconds: 60 } },
}

/** failReads：路徑符合時讀取失敗，模擬實機上讀不到檔案。 */
function fakeFs(on: On, failReads?: RegExp) {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  let clock = 1_000
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (clock += 10) })
  for (const [id, style] of Object.entries(STYLES)) {
    put(`STYLES/${id}.json`, JSON.stringify(style))
  }
  for (const [id, meta] of Object.entries(CUTS)) {
    put(`CUTS/${id}/meta.json`, JSON.stringify(meta))
  }
  // 外掛自帶的風格檔、剪法包在 $.plugin.root 底下，測試裡不管 root 是哪裡都對到 STYLES/、CUTS/
  // 相對路徑會被解析成工作目錄底下的絕對路徑，一樣只看 docs/demo/ 之後
  const key = (path: string) =>
    path
      .replace(/^.*\/skills\/make-demo-video\/styles/, 'STYLES')
      .replace(/^.*\/skills\/make-demo-video\/cuts/, 'CUTS')
      .replace(/^.*\/(docs\/demo\/)/, '$1')
  on('fs.read', (_, e) => {
    if (failReads?.test(e.path)) throw new Error('EACCES ' + e.path)
    const f = files.get(key(e.path))
    if (!f) throw new Error('ENOENT ' + e.path)
    return { value: e.as === 'bytes' ? { base64: btoa(f.text) } : f.text }
  })
  on('fs.write', (_, e) => {
    put(key(e.path), e.text)
    return { value: undefined }
  })
  on('fs.exists', (_, e) => ({ value: files.has(key(e.path)) }))
  on('fs.stat', (_, e) => {
    const f = files.get(key(e.path))
    if (!f) throw new Error('ENOENT ' + e.path)
    return { value: { kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false } }
  })
  on('fs.list', (_, e) => {
    const dir = key(e.path)
    const names = new Map<string, 'file' | 'dir'>()
    for (const p of files.keys()) {
      if (!p.startsWith(dir + '/')) continue
      const [name, ...rest] = p.slice(dir.length + 1).split('/')
      names.set(name ?? '', rest.length ? 'dir' : 'file')
    }
    return { value: [...names].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })) }
  })
  return { files, put, key, now: () => clock }
}

/**
 * engine 的其餘部分：送出的訊息記在 submitted，跑過的指令記在 runs。
 * frames.mjs 被呼叫時，照當下的分鏡表幕數「產生」縮圖檔；framesExit 不是 0 時模擬失敗。
 */
function engine(
  on: On,
  fs: ReturnType<typeof fakeFs>,
  opts: {
    /** 專案根目錄；沒給時是 /repo */
    root?: string
    toolStdout?: string | ((command: string) => string)
    framesExit?: number
    framesStderr?: string
    lint?: object[]
    holdFrames?: () => Promise<void>
    /** narrate.mjs --dry-run 的結果（口述簡報）；沒給時當成都已經合成過 */
    narrate?: () => { exitCode: number; stdout?: string; stderr?: string }
  } = {},
) {
  const submitted: string[] = []
  const runs: string[][] = []
  /** 面板傳給 engine 的工具呼叫（面板可能改寫過） */
  const tools: Record<string, unknown>[] = []
  on('clock.now', () => ({ value: fs.now() }))
  on('command.register', () => ({ value: { command: 'demo-panel' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__make-demo-video__show_options' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text ?? '')
    return { text: e.text ?? '' }
  })
  // shell 的 cd 會留到下一個指令：session 的工作目錄跟著變
  const root = opts.root ?? '/repo'
  let cwd = root
  on('session.cwd', () => ({ value: cwd }))
  // 專案根目錄：shell 的 cd 不會動它
  on('session.root', () => ({ value: root }))
  on('tool.call', (_, e) => {
    tools.push({ ...e })
    const command = String((e as { command?: string }).command ?? '')
    const cd = command.match(/^cd\s+(\S+)\s*&&/)?.[1]
    if (cd) cwd = cd.startsWith('/') ? cd : `${cwd}/${cd}`
    const stdout = typeof opts.toolStdout === 'function' ? opts.toolStdout(command) : opts.toolStdout ?? ''
    return { result: { stdout } }
  })
  on('process.run', async (_, e) => {
    const argv = [...e.argv]
    runs.push(argv)
    if (argv.some(a => a.endsWith('narrate.mjs'))) {
      const n = opts.narrate?.() ?? { exitCode: 0, stdout: JSON.stringify({ pending: 0, report: '1 段旁白都已經合成過，不用再付費。' }) }
      return { value: { exitCode: n.exitCode, stdout: n.stdout ?? '', stderr: n.stderr ?? '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    // 模擬 frames.mjs 跑很久：等測試放行才「產生」縮圖
    if (opts.holdFrames && argv.some(a => a.endsWith('frames.mjs'))) await opts.holdFrames()
    const exitCode = opts.framesExit ?? 0
    if (exitCode === 0 && argv.some(a => a.endsWith('frames.mjs'))) {
      const board = fs.files.get(fs.key(argv[argv.indexOf('--storyboard') + 1] ?? ''))
      const out = fs.key(argv[argv.indexOf('--out') + 1] ?? '')
      const count = board ? (JSON.parse(board.text) as { scenes: unknown[] }).scenes.length : 0
      for (let n = 1; n <= count; n++) fs.put(`${out}/scene-${n}.png`, `frame-${n}`)
      if (opts.lint) fs.put(`${out}/lint.json`, JSON.stringify(opts.lint))
    }
    return {
      value: { exitCode, stdout: '', stderr: exitCode ? opts.framesStderr ?? 'Error: 找不到風格「nope」' : '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  return { submitted, runs, tools }
}

const PANE = {
  plugin: 'make-demo-video',
  component: 'Pane',
  requestId: 'make-demo-video',
  surface: 'desktop',
  props: { title: 'make-demo-video', isFocused: true, bodyColumns: 70, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const BOARD = {
  title: 't',
  aspect: '16:9',
  scenes: [
    { kind: 'title', seconds: 3, heading: '台灣天氣，**一頁看完**' },
    { kind: 'browser', seconds: 5, caption: '選縣市' },
    { kind: 'points', seconds: 4, items: ['甲', '乙'] },
    { kind: 'outro', seconds: 3, heading: '打開就能用' },
  ],
}
const SCRIPT = '1. 台灣天氣，一頁看完\n2. 選縣市\n3. 三個重點\n4. 打開就能用\n'

async function begin($: Engine, surface: 'desktop' | 'terminal' | 'vscode' = 'desktop', cwd = '/repo') {
  await $.session.start({ cwd, surface, isInteractive: true })
  await $.prompt.submit({ text: '/make-demo-video 把這個 repo 做成 demo 影片', wait: false, origin: { kind: 'composer' } })
}

/** Claude 寫出腳本與分鏡表（Write 工具），面板會跟著重算縮圖。 */
async function writeBoth($: Engine, fs: ReturnType<typeof fakeFs>, board: object = BOARD, script = SCRIPT) {
  fs.put('docs/demo/script.md', script)
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/script.md', content: script })
  fs.put('docs/demo/storyboard.json', JSON.stringify(board))
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/storyboard.json', content: JSON.stringify(board) })
}

const kinds = (fs: ReturnType<typeof fakeFs>) =>
  (JSON.parse(fs.files.get('docs/demo/storyboard.json')!.text) as { scenes: { kind: string }[] }).scenes.map(s => s.kind)

test('面板跟著四步前進：先選剪法與設定、再寫腳本、分鏡板改順序與刪除、確認後才合成影片', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted, runs } = engine(on, fs, { toolStdout: '算圖中 100%\n完成，花了 13.2 秒（影片 12 秒）' })
  await begin($)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /讀素材中/ }))?.text).toContain('讀素材中')

  // ① Claude 讀完素材呼叫 show_options：推薦剪法與理由；使用者改成 9:16、45 秒、3 幕再按確定
  await $.tool.call({
    tool: 'mcp__make-demo-video__show_options',
    out: 'docs/demo',
    cuts: ['fast-tour', 'nope'],
    reason: '天氣網站截圖完整，適合捲動導覽',
    scenes: 4,
  })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /截圖完整/ }))?.text).toContain('天氣網站')
  expect((await ui.find({ type: 'Text', text: /^推薦$/ }))?.text).toBe('推薦')
  expect(await ui.find({ type: 'Button', key: 'cut-pain-point' })).toBeTruthy()
  // 外觀一律從素材取色，面板不提供內建色票
  expect(await ui.find({ type: 'Button', key: 'style-neon' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'look-palette' })).toBeFalsy()
  await ui.press({ key: 'aspect-9:16' })
  await ui.press({ key: 'sec-45' })
  await ui.press({ key: 'scenes-down' })
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toBe('① 選好了：剪法 快節奏導覽（fast-tour）、比例 9:16、約 45 秒、3 幕')

  // ② Claude 照剪法寫了 script.md：分鏡板出現前，腳本可以逐句改
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /照剪法 快節奏導覽/ }))?.text).toContain('寫腳本中')
  fs.put('docs/demo/script.md', SCRIPT)
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/script.md', content: SCRIPT })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /script\.md・4 句/ }))?.text).toContain('4 句')
  expect(await ui.find({ type: 'Button', key: 'line-del-1' })).toBeTruthy()

  // ③ Claude 寫了 storyboard.json：面板跑 frames.mjs 產生縮圖，① 收成一行，卡片顯示腳本句子
  fs.put('docs/demo/storyboard.json', JSON.stringify(BOARD))
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/storyboard.json', content: JSON.stringify(BOARD) })
  const frames = runs.at(-1)!
  expect(frames[1]).toMatch(/skills\/make-demo-video\/scripts\/frames\.mjs$/)
  expect(frames.slice(2)).toEqual(['--storyboard', '/repo/docs/demo/storyboard.json', '--style', '/repo/docs/demo/style.json', '--out', '/repo/docs/demo/frames'])
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /4 幕 15 秒/ }))?.text).toContain('storyboard.json')
  expect((await ui.find({ type: 'Text', text: /在下方分鏡板編輯/ }))?.text).toContain('4 句')
  expect(await ui.find({ type: 'Button', key: 'line-del-1' })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /^三個重點$/ }))?.text).toBe('三個重點')
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeTruthy()

  // 刪掉第 2 幕：分鏡表與腳本一起改，縮圖重算
  const before = runs.length
  await ui.press({ key: 'del-1' })
  expect(kinds(fs)).toEqual(['title', 'points', 'outro'])
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. 台灣天氣，一頁看完\n2. 三個重點\n3. 打開就能用\n')
  expect(runs.length).toBe(before + 1)

  // 上移第 3 幕、下移第 1 幕
  await ui.redraw()
  await ui.press({ key: 'up-2' })
  expect(kinds(fs)).toEqual(['title', 'outro', 'points'])
  await ui.redraw()
  await ui.press({ key: 'down-0' })
  expect(kinds(fs)).toEqual(['outro', 'title', 'points'])
  expect(await ui.find({ type: 'Button', key: 'down-2' })).toBeFalsy()

  // ④ 按合成影片 → Claude 算圖 → 完成
  await ui.redraw()
  await ui.press({ key: 'compose' })
  expect(submitted.at(-1)).toMatch(/^合成影片：/)
  await $.tool.call({ tool: 'Bash', command: 'node render.mjs --storyboard docs/demo/storyboard.json --style neon --out docs/demo' })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /demo\.mp4・13\.2 秒/ }))?.text).toContain('結果頁已打開')
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()

  // 合成之後 Claude 又改了分鏡表（例如重畫一幕）：要再合成一次
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/storyboard.json', content: JSON.stringify(BOARD) })
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeTruthy()
  await ui.unmount()
})

test('④ 沒有配樂開關，合成影片的訊息不帶 --music；舊指令帶 --music 算完也照常完成', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs, { toolStdout: '--music 已不支援（不再加配樂），略過，照常算圖。\n算圖中 100%\n完成，花了 13.2 秒（影片 12 秒）' })
  await begin($)
  await writeBoth($, fs)
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Button', key: 'music' })).toBeFalsy()
  await ui.press({ key: 'compose' })
  expect(submitted.at(-1)).toMatch(/^合成影片：.*算圖$/)

  await $.tool.call({ tool: 'Bash', command: 'node render.mjs --storyboard docs/demo/storyboard.json --style docs/demo/style.json --out docs/demo --music' })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /demo\.mp4/ }))?.text).toContain('結果頁已打開')
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()
  await ui.unmount()
})

test('分鏡卡：插一句、重畫一幕都交給 Claude，只改那一幕', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  await writeBoth($, fs)
  const ui = await $.ui.mount(PANE)

  await ui.press({ key: 'insert-1' })
  await ui.input({ key: 'insert-input-1', text: '  搜尋任何城市 ', kind: 'submit' })
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. 台灣天氣，一頁看完\n2. 選縣市\n3. 搜尋任何城市\n4. 三個重點\n5. 打開就能用\n')
  expect(submitted.at(-1)).toBe('插入一幕：在第 2 幕後面插入一句「搜尋任何城市」（script.md 已更新）；只為這句補一幕，其他幕不動')

  // 腳本 5 句、分鏡還是 4 幕：提示對不上，可以照腳本重排
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /對不上/ }))?.text).toContain('腳本 5 句、分鏡 4 幕')
  expect(await ui.find({ type: 'Button', key: 'rebuild' })).toBeTruthy()

  await ui.press({ key: 'redo-0' })
  await ui.input({ key: 'redo-input-0', text: '推近到標題', kind: 'submit' })
  expect(submitted.at(-1)).toBe('重畫第 1 幕：推近到標題；只改這一幕，腳本的字不變')
  await ui.redraw()
  await ui.press({ key: 'redo-2' })
  await ui.input({ key: 'redo-input-2', text: '', kind: 'submit' })
  expect(submitted.at(-1)).toBe('重畫第 3 幕：換一個呈現方式；只改這一幕，腳本的字不變')
  await ui.unmount()
})

test('分鏡卡縮圖：終端機用 Image（絕對路徑、generation），VS Code 用 SVG 包 PNG', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($, 'terminal')
  await writeBoth($, fs)

  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const images = (await term.findAll({ type: 'Image' })).filter(found => String(found.props.alt).startsWith('第'))
  expect(images.length).toBe(4)
  expect(images[0]?.props.source).toMatchObject({ file: '/repo/docs/demo/frames/scene-1.png', format: 'png' })
  expect(typeof (images[0]?.props.source as { generation?: number }).generation).toBe('number')
  await term.unmount()

  const code = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const svgs = (await code.findAll({ type: 'Svg' })).filter(found => String(found.props.alt).startsWith('第'))
  expect(svgs.length).toBe(4)
  expect(svgs[1]?.props.source).toContain('data:image/png;base64,' + btoa('frame-2'))
  await code.unmount()
})

test('Claude 重寫分鏡表時，重算縮圖的期間不畫舊縮圖，顯示「產生縮圖中…」；算完才用新的 generation 畫', async ($, on) => {
  const fs = fakeFs(on)
  let release: () => void = () => {}
  let holding = false
  engine(on, fs, { holdFrames: () => (holding ? new Promise<void>(resolve => (release = resolve)) : Promise.resolve()) })
  await begin($, 'terminal')
  await writeBoth($, fs)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const thumbs = async () => (await ui.findAll({ type: 'Image' })).filter(found => String(found.props.alt).startsWith('第'))
  const before = (await thumbs())[0]?.props.source as { generation: number }
  expect(before.generation).toBeGreaterThan(0)

  // Claude 重寫分鏡表（3 幕），frames.mjs 還在跑
  holding = true
  const board = { ...BOARD, scenes: (BOARD as { scenes: unknown[] }).scenes.slice(0, 3) }
  fs.put('docs/demo/storyboard.json', JSON.stringify(board))
  const writing = $.tool.call({ tool: 'Write', file_path: 'docs/demo/storyboard.json', content: JSON.stringify(board) })
  await new Promise(resolve => setTimeout(resolve, 20))
  await ui.redraw()
  expect(await thumbs()).toEqual([])
  expect((await ui.findAll({ type: 'Text', text: /^產生縮圖中…$/ })).length).toBe(3)

  // 算完：3 張縮圖，generation 換新
  release()
  await writing
  await ui.redraw()
  const after = await thumbs()
  expect(after.length).toBe(3)
  expect((after[0]?.props.source as { generation: number }).generation).toBeGreaterThan(before.generation)

  // Claude 用 Edit 改分鏡表也一樣
  holding = true
  fs.put('docs/demo/storyboard.json', JSON.stringify({ ...board, scenes: board.scenes.slice(0, 2) }))
  const editing = $.tool.call({ tool: 'Edit', file_path: 'docs/demo/storyboard.json', old_string: 'a', new_string: 'b' })
  await new Promise(resolve => setTimeout(resolve, 20))
  await ui.redraw()
  expect(await thumbs()).toEqual([])
  release()
  await editing
  await ui.redraw()
  expect((await thumbs()).length).toBe(2)
  await ui.unmount()
})

test('縮圖產生失敗時不擋流程，面板註明原因', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { framesExit: 1 })
  await begin($)
  await writeBoth($, fs)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /分鏡縮圖產生失敗/ }))?.text).toContain('找不到風格')
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeTruthy()
  await ui.unmount()
})

test('沒在跑 /make-demo-video 時，其他工具呼叫不受影響、面板只顯示提示', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { toolStdout: 'ok' })
  const ran = await $.tool.call({ tool: 'Bash', command: 'cat docs/demo/script.md' })
  expect(ran.result).toEqual({ stdout: 'ok' })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /輸入 \/make-demo-video 開始/ }))?.text).toContain('開始')
  await ui.unmount()
})

test('終端機上 ① 剪法卡用 Image 畫縮圖；沒有縮圖的剪法只有按鈕', async ($, on) => {
  const fs = fakeFs(on)
  fs.put('CUTS/fast-tour/thumb.png', 'cut-png')
  engine(on, fs)
  await begin($, 'terminal')
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['fast-tour'] })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const alts = (await ui.findAll({ type: 'Image' })).map(found => found.props.alt)
  expect(alts).toEqual(['快節奏導覽'])
  expect(await ui.find({ type: 'Button', key: 'cut-fast-tour' })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'cut-pain-point' })).toBeTruthy()
  await ui.unmount()
})

test('① 剪法卡順序固定、跟 README 剪法表一樣；推薦的剪法只預選，不挪到前面；沒列在順序裡的剪法照 id 排在最後', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($, 'terminal')
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['narrated-slides', 'walkthrough'] })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const keys = (await ui.findAll({ type: 'Button' }))
    .map(found => String(found.props.key ?? found.key ?? ''))
    .filter(key => key.startsWith('cut-'))
  expect(keys).toEqual(['cut-fast-tour', 'cut-signature', 'cut-walkthrough', 'cut-narrated-slides', 'cut-pain-point'])
  await ui.unmount()
})

test('VS Code 聊天面板沒有 Image：① 剪法卡改用 SVG 包住 PNG 縮圖', async ($, on) => {
  const fs = fakeFs(on)
  fs.put('CUTS/fast-tour/thumb.png', 'png-bytes')
  engine(on, fs)
  await begin($, 'vscode')
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['fast-tour'] })

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Image' })).toBeFalsy()
  const svgs = await ui.findAll({ type: 'Svg' })
  expect(svgs.length).toBe(1)
  expect(svgs[0]?.props.alt).toBe('快節奏導覽')
  expect(svgs[0]?.props.source).toContain('data:image/png;base64,' + btoa('png-bytes'))
  await ui.unmount()
})

test('Bash 一次寫出 script.md 和 storyboard.json、讀檔又失敗時，面板仍從指令內容顯示，並註明讀不到的原因', async ($, on) => {
  const fs = fakeFs(on, /demo-syntax/)
  engine(on, fs)
  await begin($)
  // 檔案在磁碟上存在，但讀取失敗（模擬實機上讀不到的情況）
  fs.put('/abs/docs/demo-syntax/script.md', 'x')
  const command = [
    "cat > /abs/docs/demo-syntax/script.md <<'EOF'",
    '1. 練習寫程式，每次都留下足跡',
    '2. 按下分析，看你用了哪些語法',
    '3. Syntax Atlas，我的語法足跡',
    'EOF',
    "cat > /abs/docs/demo-syntax/storyboard.json <<'EOF'",
    JSON.stringify({ scenes: [{ kind: 'title', seconds: 4, heading: 'a' }, { kind: 'browser', seconds: 7, caption: 'b' }, { kind: 'outro', seconds: 4, heading: 'c' }] }),
    'EOF',
  ].join('\n')
  await $.tool.call({ tool: 'Bash', command })

  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /script\.md・3 句/ }))?.text).toContain('/abs/docs/demo-syntax/script.md')
  expect((await ui.find({ type: 'Text', text: /3 幕 15 秒/ }))?.text).toContain('storyboard.json')
  expect((await ui.find({ type: 'Text', text: /讀不到/ }))?.text).toContain('demo-syntax/script.md')
  await ui.unmount()
})

test('先 cd 到輸出資料夾再寫檔、或只寫檔名時，輸出資料夾不會被當成檔名', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { toolStdout: '完成，花了 11.7 秒' })
  await begin($)
  await $.tool.call({ tool: 'Write', file_path: '/repo/docs/demo-kinutabi/script.md', content: '1. 甲\n2. 乙\n3. 丙\n' })
  const board = JSON.stringify({ scenes: [{ kind: 'title', seconds: 3, heading: '甲' }, { kind: 'outro', seconds: 3, heading: '丙' }] })
  await $.tool.call({ tool: 'Bash', command: `cd docs/demo-kinutabi && cat > storyboard.json <<'EOF'\n${board}\nEOF` })
  await $.tool.call({ tool: 'Bash', command: `cat > storyboard.json <<'EOF'\n${board}\nEOF` })
  await $.tool.call({ tool: 'Bash', command: 'node render.mjs --storyboard docs/demo-kinutabi/storyboard.json --style studio' })

  const ui = await $.ui.mount(PANE)
  // 之前的 bug：輸出資料夾被記成 storyboard.json，畫面出現 storyboard.json/script.md
  for (const [pattern, file] of [[/script\.md・3 句/, 'script.md'], [/2 幕 6 秒/, 'storyboard.json'], [/demo\.mp4/, 'demo.mp4']] as const) {
    const text = (await ui.find({ type: 'Text', text: pattern }))?.text ?? ''
    expect(text).toContain(`docs/demo-kinutabi/${file}`)
    expect(text).not.toContain('storyboard.json/')
  }
  await ui.unmount()
})

test('分鏡板出現前，① 腳本可以刪除、上移、下移、新增一句', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($)
  fs.put('docs/demo/script.md', '1. 甲\n2. 乙\n3. 丙\n')
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/script.md', content: '1. 甲\n2. 乙\n3. 丙\n' })

  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'line-del-1' })
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. 甲\n2. 丙\n')
  await ui.redraw()
  await ui.press({ key: 'line-up-1' })
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. 丙\n2. 甲\n')
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'line-down-1' })).toBeFalsy()
  await ui.press({ key: 'line-down-0' })
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. 甲\n2. 丙\n')
  await ui.redraw()
  await ui.input({ key: 'line-add', text: '  新的一句 ', kind: 'submit' })
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. 甲\n2. 丙\n3. 新的一句\n')
  // 還沒有分鏡板，不需要「照腳本重排」
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'rebuild' })).toBeFalsy()
  await ui.unmount()
})

/** 走到分鏡板：① 選快節奏導覽、16:9 30 秒 4 幕，Claude 寫好腳本與分鏡表。 */
async function toBoard($: Engine, fs: ReturnType<typeof fakeFs>, ui: { redraw: () => Promise<void>; press: (target: { key: string }) => Promise<unknown> }) {
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['fast-tour'], scenes: 4, seconds: 30 })
  await ui.redraw()
  await ui.press({ key: 'confirm' })
  await writeBoth($, fs)
  await ui.redraw()
}

test('① 重新選：改了比例、秒數或幕數，請 Claude 照新設定重排', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  await toBoard($, fs, ui)
  await ui.press({ key: 'repick' })
  await ui.redraw()
  await ui.press({ key: 'aspect-9:16' })
  await ui.press({ key: 'sec-15' })
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toBe(
    '① 改選：剪法 快節奏導覽（fast-tour）、比例 9:16、約 15 秒、4 幕（原本 16:9、約 30 秒、4 幕）；照新設定重排分鏡表',
  )
  await ui.unmount()
})

test('① 重新選：換了剪法，請 Claude 照新剪法重寫腳本與分鏡表（剪法決定腳本怎麼寫）', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  await toBoard($, fs, ui)
  await ui.press({ key: 'repick' })
  await ui.redraw()
  await ui.press({ key: 'cut-pain-point' })
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toBe(
    '① 改選：剪法 痛點解法（pain-point）、比例 16:9、約 30 秒、4 幕（原本剪法 快節奏導覽（fast-tour））；照新剪法重寫 script.md 與分鏡表',
  )
  await ui.unmount()
})

test('① 沒給秒數與比例時用剪法的預設', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['pain-point'], scenes: 5 })
  await ui.redraw()
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toBe('① 選好了：剪法 痛點解法（pain-point）、比例 9:16、約 30 秒、5 幕')
  await ui.unmount()
})

test('分鏡卡改字：直接寫回腳本與字幕（title 改 heading、其他改 caption），不經過 Claude', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted, runs } = engine(on, fs)
  await begin($)
  await writeBoth($, fs)
  const ui = await $.ui.mount(PANE)
  const asked = submitted.length
  const ran = runs.length

  await ui.press({ key: 'edit-1' })
  const field = await ui.find({ type: 'Input', key: 'edit-input-1' })
  expect(field?.props.value).toBe('選縣市')
  await ui.input({ key: 'edit-input-1', text: ' 選縣市，馬上看到天氣 ', kind: 'submit' })
  await ui.redraw()
  await ui.press({ key: 'edit-0' })
  await ui.input({ key: 'edit-input-0', text: '台灣天氣一頁看完', kind: 'submit' })

  const board = JSON.parse(fs.files.get('docs/demo/storyboard.json')!.text) as { scenes: Record<string, string>[] }
  expect(board.scenes[1]?.caption).toBe('選縣市，馬上看到天氣')
  expect(board.scenes[0]?.heading).toBe('台灣天氣一頁看完')
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. 台灣天氣一頁看完\n2. 選縣市，馬上看到天氣\n3. 三個重點\n4. 打開就能用\n')
  expect(submitted.length).toBe(asked)
  expect(runs.length).toBe(ran + 2)
  await ui.unmount()
})

test('分鏡卡改字：phone／card 幕的字在 heading（大標題），有 caption 時才改 caption', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($)
  const board = {
    title: 't',
    aspect: '16:9',
    scenes: [
      { kind: 'phone', seconds: 2, heading: '洪睦筌', image: 'home.jpg' },
      { kind: 'card', seconds: 1, heading: 'Weather Board' },
      { kind: 'phone', seconds: 2, heading: '舊標題', caption: '字幕', image: 'home.jpg' },
    ],
  }
  await writeBoth($, fs, board, '1. 洪睦筌\n2. Weather Board\n3. 字幕\n')
  const ui = await $.ui.mount(PANE)

  await ui.press({ key: 'edit-0' })
  await ui.input({ key: 'edit-input-0', text: '把想法做成真的', kind: 'submit' })
  await ui.redraw()
  await ui.press({ key: 'edit-1' })
  await ui.input({ key: 'edit-input-1', text: '曉行 Dawnline', kind: 'submit' })
  await ui.redraw()
  await ui.press({ key: 'edit-2' })
  await ui.input({ key: 'edit-input-2', text: '新字幕', kind: 'submit' })

  const saved = JSON.parse(fs.files.get('docs/demo/storyboard.json')!.text) as { scenes: Record<string, string>[] }
  expect(saved.scenes[0]?.heading).toBe('把想法做成真的')
  expect(saved.scenes[0]?.caption).toBe(undefined)
  expect(saved.scenes[1]?.heading).toBe('曉行 Dawnline')
  expect(saved.scenes[2]?.heading).toBe('舊標題')
  expect(saved.scenes[2]?.caption).toBe('新字幕')
  await ui.unmount()
})

test('Claude 用別的風格算圖時（例如使用者在對話裡說換風格），面板跟著換，縮圖也重算', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs, { toolStdout: '完成，花了 9 秒' })
  await begin($)
  const ui = await $.ui.mount(PANE)
  await toBoard($, fs, ui)

  await $.tool.call({ tool: 'Bash', command: 'node render.mjs --storyboard docs/demo/storyboard.json --style studio --out docs/demo' })
  expect(runs.at(-1)![runs.at(-1)!.indexOf('--style') + 1]).toBe('studio')
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /暖白解說（studio）/ }))?.text).toBeTruthy()

  await $.tool.call({ tool: 'Bash', command: 'node render.mjs --storyboard docs/demo/storyboard.json --style docs/demo/style.json --out docs/demo' })
  expect(runs.at(-1)![runs.at(-1)!.indexOf('--style') + 1]).toBe('/repo/docs/demo/style.json')
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /從素材定義風格/ }))?.text).toBeTruthy()
  await ui.unmount()
})

test('鏡頭模板：分鏡卡顯示模板中文名稱、照拍數換算秒數；改字寫回 heading；自動檢查的提醒顯示在對應的卡上', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, {
    lint: [
      { row: 1, message: '第 2 幕：標題完整出現後只停 0.30 秒，3 個字要停 1.00 秒才讀得完；加 2 拍（beats +2）或刪字' },
      { row: null, message: '平均一個鏡頭 2.6 秒，太慢' },
    ],
  })
  await begin($)
  const board = {
    title: 't',
    aspect: '9:16',
    beat: 0.4,
    scenes: [
      { shot: 'hook', heading: '把想法\n做成真的。' },
      { shot: 'card', beats: 2, heading: '曉行 Dawnline' },
      { shot: 'outro', heading: '洪睦筌' },
      { shot: 'stat', value: '1,534', heading: '個地點' },
    ],
  }
  await writeBoth($, fs, board, '1. 把想法做成真的。\n2. 曉行 Dawnline\n3. 洪睦筌\n4. 個地點\n')
  const ui = await $.ui.mount(PANE)
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /開場標語/ }))?.text).toContain('1 ・ 開場標語')
  const seconds = (await ui.findAll({ type: 'Text', text: /^\s*[\d.]+s\s*$/ })).map(found => found.text.trim())
  expect(seconds).toEqual(['2s', '0.8s', '2s', '2.4s'])
  expect((await ui.find({ type: 'Text', text: /只停 0\.30 秒/ }))?.text).toContain('⚠')
  expect((await ui.find({ type: 'Text', text: /平均一個鏡頭/ }))?.text).toContain('2.6 秒')

  await ui.press({ key: 'edit-1' })
  await ui.input({ key: 'edit-input-1', text: 'Weather Board', kind: 'submit' })
  const saved = JSON.parse(fs.files.get('docs/demo/storyboard.json')!.text) as { scenes: Record<string, string>[] }
  expect(saved.scenes[1]?.heading).toBe('Weather Board')
  expect(saved.scenes[1]?.caption).toBe(undefined)
  await ui.unmount()
})

test('操作示範的鏡頭：分鏡卡顯示中文名稱、照 0.5 秒一拍換算秒數；沒有 heading 的卡（字是網頁上的字）不能改字', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($)
  const board = {
    title: 't',
    aspect: '16:9',
    beat: 0.5,
    scenes: [
      { shot: 'home', image: 'h.png', heading: 'Taiwan weather,' },
      { shot: 'click', image: 'h.png', to: '切換城市' },
      { shot: 'burst', images: [{ image: 'a.png' }, { image: 'b.png' }] },
      { shot: 'dock', heading: 'weather-board' },
    ],
  }
  await writeBoth($, fs, board, '1. Taiwan weather,\n2. 點「切換城市」\n3. 重拍\n4. weather-board\n')
  const ui = await $.ui.mount(PANE)
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /・ 現場/ }))?.text).toContain('1 ・ 現場')
  expect((await ui.find({ type: 'Text', text: /・ 點/ }))?.text).toContain('2 ・ 點')
  const seconds = (await ui.findAll({ type: 'Text', text: /^\s*[\d.]+s\s*$/ })).map(found => found.text.trim())
  expect(seconds).toEqual(['3s', '2.5s', '1.5s', '6s'])
  // 有腳本時卡上是腳本那一句（操作路徑「點「切換城市」」）
  expect((await ui.find({ type: 'Text', text: /^點「切換城市」$/ }))?.text).toBe('點「切換城市」')
  expect(await ui.find({ type: 'Button', key: 'edit-0' })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'edit-1' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'redo-1' })).toBeTruthy()
  await ui.unmount()
})

test('分鏡表沒寫 beat：分鏡卡的秒數照剪法 meta.json 的 defaults.beat 換算（跟 loadStoryboard 一致）', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($)
  const board = { title: 't', aspect: '16:9', cut: 'walkthrough', scenes: [{ shot: 'home', image: 'h.png', heading: 'Taiwan weather,' }] }
  await writeBoth($, fs, board, '1. Taiwan weather,\n')
  const ui = await $.ui.mount(PANE)
  await ui.redraw()
  const seconds = (await ui.findAll({ type: 'Text', text: /^\s*[\d.]+s\s*$/ })).map(found => found.text.trim())
  expect(seconds).toEqual(['3s']) // home 6 拍 × 0.5，不是 × 0.4 的 2.4s
  await ui.unmount()
})

test('幕數上限跟 SKILL.md 一致（12 幕）：腳本 9 句時不會被壓成 8 幕，最多加到 12', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['fast-tour'], scenes: 9 })
  await ui.redraw()
  // 預設是腳本的 9 句；再加 6 次會停在上限 12
  for (let n = 0; n < 6; n++) await ui.press({ key: 'scenes-up' })
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toContain('12 幕')
  await ui.unmount()
})

test('沿用輸出資料夾裡既有的分鏡表（沒有寫檔）：Claude 跑 check.mjs 檢查它之後，分鏡板讀進來並產生縮圖', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs)
  // 上一次留下的腳本與分鏡表，修改時間早於這次開始
  fs.put('docs/demo/script.md', SCRIPT)
  fs.put('docs/demo/storyboard.json', JSON.stringify(BOARD))
  fs.put('elsewhere.txt', '') // 讓時鐘往前走：這次開始的時間晚於舊檔
  await begin($, 'vscode')
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['fast-tour'], scenes: 4 })
  const frameRuns = () => runs.filter(argv => argv.some(a => a.endsWith('frames.mjs'))).length

  // 還沒到 ③：舊的分鏡表不當成這次的分鏡板
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(frameRuns()).toBe(0)
  expect(await ui.find({ type: 'Text', text: /storyboard\.json・4 幕/ })).toBeFalsy()

  // 檢查別的資料夾的分鏡表（例如範例）不算沿用
  await $.tool.call({ tool: 'Bash', command: 'node /x/skills/make-demo-video/scripts/check.mjs --storyboard examples/a/storyboard.json' })
  expect(frameRuns()).toBe(0)

  // ③ Claude 決定沿用、只跑自動檢查（絕對路徑也要對得上 docs/demo）
  await $.tool.call({ tool: 'Bash', command: 'node /x/skills/make-demo-video/scripts/check.mjs --storyboard /repo/docs/demo/storyboard.json' })
  expect(frameRuns()).toBe(1)
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /storyboard\.json・4 幕/ }))?.text).toContain('4 幕')
  const svgs = (await ui.findAll({ type: 'Svg' })).filter(found => String(found.props.alt).startsWith('第'))
  expect(svgs.length).toBe(4)

  // 分鏡表沒變時再檢查一次，不重算縮圖
  await $.tool.call({ tool: 'Bash', command: 'node /x/skills/make-demo-video/scripts/check.mjs --storyboard /repo/docs/demo/storyboard.json' })
  expect(frameRuns()).toBe(1)
  await ui.unmount()
})

test('寫完分鏡表接著跑 check.mjs：縮圖只算一次', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs)
  await begin($)
  await writeBoth($, fs)
  await $.tool.call({ tool: 'Bash', command: 'node skills/make-demo-video/scripts/check.mjs --storyboard docs/demo/storyboard.json' })
  expect(runs.filter(argv => argv.some(a => a.endsWith('frames.mjs'))).length).toBe(1)
})

test('VS Code 分鏡縮圖：有小 JPEG 就用 JPEG；縮圖太多時總量不超過面板輸出上限，超過的不畫', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($, 'vscode')
  await writeBoth($, fs)
  fs.put('docs/demo/frames/scene-1.jpg', 'small-1')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const first = (await ui.findAll({ type: 'Svg' })).find(found => found.props.alt === '第 1 幕')
  expect(first?.props.source).toContain('data:image/jpeg;base64,' + btoa('small-1'))
  await ui.unmount()

  // 12 幕、每張 30KB：base64 後全部放進去會超過 256KB
  const board = { ...BOARD, scenes: Array.from({ length: 12 }, (_, i) => ({ kind: 'title', seconds: 1, heading: `第${i + 1}句` })) }
  const script = board.scenes.map((x, i) => `${i + 1}. ${x.heading}`).join('\n') + '\n'
  await writeBoth($, fs, board, script)
  for (let n = 1; n <= 12; n++) fs.put(`docs/demo/frames/scene-${n}.jpg`, 'x'.repeat(30_000))
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/storyboard.json', content: JSON.stringify(board) })
  for (let n = 1; n <= 12; n++) fs.put(`docs/demo/frames/scene-${n}.jpg`, 'x'.repeat(30_000))
  const big = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const svgs = (await big.findAll({ type: 'Svg' })).filter(found => String(found.props.alt).startsWith('第'))
  const total = svgs.reduce((sum, found) => sum + String(found.props.source).length, 0)
  expect(svgs.length).toBeGreaterThan(0)
  expect(svgs.length).toBeLessThan(12)
  expect(total).toBeLessThan(200_000)
  await big.unmount()
})

const BEATS = {
  concept: '一條腰帶，繞成旅程',
  beat: 0.5,
  duration: 3,
  beats: Array.from({ length: 6 }, (_, k) => ({ beat: k + 1, at: k * 0.5, file: `beats/b0${k}.png`, thumb: `beats/b0${k}.jpg` })),
  problems: [],
}

test('操作示範（鏡頭段數固定）：① 不問幕數；腳本 4 句、分鏡 8 段不算對不上，不出現「照腳本重排」', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)

  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['walkthrough', 'fast-tour'], reason: '有操作路徑', scenes: 8 })
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'scenes-up' })).toBeFalsy()
  // 改選快節奏導覽時幕數又出現，選回操作示範再確定
  await ui.press({ key: 'cut-fast-tour' })
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'scenes-up' })).toBeTruthy()
  await ui.press({ key: 'cut-walkthrough' })
  await ui.redraw()
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toBe('① 選好了：剪法 操作示範（walkthrough）、比例 16:9、約 20 秒')

  // 標語＋3 步操作＝4 句，鏡頭固定 8 段
  const board = {
    title: 't',
    cut: 'walkthrough',
    aspect: '16:9',
    beat: 0.5,
    scenes: [
      { shot: 'reveal', image: 's3.png', to: '夜晚檯燈' },
      { shot: 'home', image: 's1.png', heading: 'Tiny worlds,' },
      { shot: 'seek', image: 's1.png', to: '黏土' },
      { shot: 'burst', images: [{ image: 'a.png' }, { image: 'b.png' }] },
      { shot: 'click', image: 's1.png', to: '黏土' },
      { shot: 'expand', image: 's2.png' },
      { shot: 'focus', image: 's2.png', press: '夜晚檯燈', after: 's3.png' },
      { shot: 'dock', heading: "sui's playground", sub: 'Tiny worlds, many styles' },
    ],
  }
  await writeBoth($, fs, board, '1. Tiny worlds, many styles\n2. 點「黏土」\n3. 看「黏土公仔工作室」\n4. 按「夜晚檯燈」\n')
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /8 幕/ }))?.text).toContain('storyboard.json')
  expect(await ui.find({ type: 'Text', text: /對不上/ })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'rebuild' })).toBeFalsy()
  // ① 收成一行時也不寫幕數
  expect((await ui.find({ type: 'Text', text: /操作示範（walkthrough）・/ }))?.text).not.toContain('幕')

  // ① 重新選只改秒數：照新設定重排，摘要不帶幕數
  await ui.press({ key: 'repick' })
  await ui.redraw()
  await ui.press({ key: 'sec-30' })
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toBe('① 改選：剪法 操作示範（walkthrough）、比例 16:9、約 30 秒（原本 16:9、約 20 秒）；照新設定重排分鏡表')
  await ui.unmount()
})

/** 操作示範的分鏡表：標語＋3 步操作＝4 句，鏡頭固定 8 段。 */
const WALK_BOARD = {
  title: 't',
  cut: 'walkthrough',
  aspect: '16:9',
  beat: 0.5,
  scenes: [
    { shot: 'reveal', image: 's3.png', to: '夜晚檯燈' },
    { shot: 'home', image: 's1.png', heading: 'Tiny worlds,' },
    { shot: 'seek', image: 's1.png', to: '黏土' },
    { shot: 'burst', images: [{ image: 'a.png' }, { image: 'b.png' }] },
    { shot: 'click', image: 's1.png', to: '黏土' },
    { shot: 'expand', image: 's2.png' },
    { shot: 'focus', image: 's2.png', press: '夜晚檯燈', after: 's3.png' },
    { shot: 'dock', heading: "sui's playground", sub: 'Tiny worlds, many styles' },
  ],
}
const WALK_SCRIPT = '1. Tiny worlds, many styles\n2. 點「黏土」\n3. 看「黏土公仔工作室」\n4. 按「夜晚檯燈」\n'

test('操作示範：分鏡板上可以增刪操作步驟（3–5 步、標語不能刪），改完照 cut.md 的鏡頭順序重排', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['walkthrough'], reason: '有操作路徑' })
  await ui.redraw()
  await ui.press({ key: 'confirm' })
  await writeBoth($, fs, WALK_BOARD, WALK_SCRIPT)
  await ui.redraw()

  // 鏡頭段數固定：分鏡卡不給「插一句」（會變成一句補一幕），加步驟改在上方的操作步驟
  expect(await ui.find({ type: 'Button', key: 'insert-0' })).toBeFalsy()
  // 標語一行、操作 3 步；已經是下限，不能刪，也沒有「照腳本重排」
  expect((await ui.find({ type: 'Text', text: /標語/ }))?.text).toContain('Tiny worlds, many styles')
  expect((await ui.find({ type: 'Text', text: /操作步驟/ }))?.text).toContain('3 步')
  expect(await ui.find({ type: 'Button', key: 'step-del-1' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'step-up-1' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'rebuild' })).toBeFalsy()

  // 加兩步到上限 5 步：新增框消失、出現「照腳本重排」
  await ui.input({ key: 'step-add', text: ' 按「拍照」 ', kind: 'submit' })
  expect(fs.files.get('docs/demo/script.md')!.text).toBe(WALK_SCRIPT + '5. 按「拍照」\n')
  await ui.redraw()
  await ui.input({ key: 'step-add', text: '看「相簿」', kind: 'submit' })
  await ui.redraw()
  expect(await ui.find({ type: 'Input', key: 'step-add' })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /操作步驟/ }))?.text).toContain('5 步')

  // 上移、刪除都只動操作步驟，標語一直在第 1 句
  await ui.press({ key: 'step-up-2' })
  await ui.redraw()
  await ui.press({ key: 'step-del-5' })
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. Tiny worlds, many styles\n2. 看「黏土公仔工作室」\n3. 點「黏土」\n4. 按「夜晚檯燈」\n5. 按「拍照」\n')
  await ui.redraw()
  expect(await ui.find({ type: 'Input', key: 'step-add' })).toBeTruthy()

  // 腳本句數跟段數本來就不同，不顯示「對不上」；改過就給重排，訊息要求照 cut.md 的鏡頭順序重配
  expect(await ui.find({ type: 'Text', text: /對不上/ })).toBeFalsy()
  await ui.press({ key: 'rebuild' })
  expect(submitted.at(-1)).toBe(
    '照腳本重排：script.md 已在面板上修改（標語＋4 步操作），依目前的 script.md 照剪法 cut.md 的鏡頭順序重配分鏡表，不砍成一句一幕',
  )

  // Claude 重寫分鏡表後，「照腳本重排」消失
  await writeBoth($, fs, WALK_BOARD, fs.files.get('docs/demo/script.md')!.text)
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'rebuild' })).toBeFalsy()
  await ui.unmount()
})

test('操作示範：分鏡表出現前，② 腳本一樣照標語＋3–5 步的限制增刪', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['walkthrough'], reason: '有操作路徑' })
  await ui.redraw()
  await ui.press({ key: 'confirm' })
  fs.put('docs/demo/script.md', WALK_SCRIPT)
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/script.md', content: WALK_SCRIPT })
  await ui.redraw()

  expect(await ui.find({ type: 'Button', key: 'line-del-0' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'step-del-1' })).toBeFalsy()
  await ui.input({ key: 'step-add', text: '按「拍照」', kind: 'submit' })
  await ui.redraw()
  await ui.press({ key: 'step-del-1' })
  expect(fs.files.get('docs/demo/script.md')!.text).toBe('1. Tiny worlds, many styles\n2. 看「黏土公仔工作室」\n3. 按「夜晚檯燈」\n4. 按「拍照」\n')
  // 還沒有分鏡板，不需要「照腳本重排」
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'rebuild' })).toBeFalsy()
  await ui.unmount()
})

test('Claude 跳過 ①（指令裡已指定剪法）：面板照分鏡表的 cut 認出操作示範，給步驟編輯、不給一句一幕的重排', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  // 沒有 show_options：面板的 ① 還是預設的快節奏導覽
  await writeBoth($, fs, { ...WALK_BOARD, scenes: WALK_BOARD.scenes.slice(0, 6) }, WALK_SCRIPT)
  await ui.redraw()

  expect((await ui.find({ type: 'Text', text: /操作步驟/ }))?.text).toContain('3 步')
  expect(await ui.find({ type: 'Text', text: /對不上/ })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'insert-0' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'rebuild' })).toBeFalsy()
  await ui.input({ key: 'step-add', text: '按「拍照」', kind: 'submit' })
  await ui.redraw()
  await ui.press({ key: 'rebuild' })
  expect(submitted.at(-1)).toContain('照剪法 cut.md 的鏡頭順序重配分鏡表，不砍成一句一幕')
  await ui.unmount()
})

test('沿用輸出資料夾裡的分鏡表（Claude 跑 check.mjs）：面板也照分鏡表的 cut 認剪法', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($)
  fs.put('docs/demo/script.md', WALK_SCRIPT)
  fs.put('docs/demo/storyboard.json', JSON.stringify(WALK_BOARD))
  await $.tool.call({ tool: 'Bash', command: 'node /x/skills/make-demo-video/scripts/check.mjs --storyboard docs/demo/storyboard.json' })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /操作步驟/ }))?.text).toContain('3 步')
  expect(await ui.find({ type: 'Button', key: 'insert-0' })).toBeFalsy()
  await ui.unmount()
})

test('使用者在 ① 改選剪法後、Claude 重寫分鏡表之前，面板不會被舊分鏡表的 cut 改回去', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['walkthrough', 'fast-tour'], reason: '有操作路徑' })
  await ui.redraw()
  await ui.press({ key: 'confirm' })
  await writeBoth($, fs, WALK_BOARD, WALK_SCRIPT)
  await ui.redraw()
  await ui.press({ key: 'repick' })
  await ui.redraw()
  await ui.press({ key: 'cut-fast-tour' })
  await ui.redraw()
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toContain('① 改選：剪法 快節奏導覽（fast-tour）')
  // Claude 先讀 cut.md（一般的工具呼叫），還沒重寫分鏡表
  await $.tool.call({ tool: 'Bash', command: 'cat skills/make-demo-video/cuts/fast-tour/cut.md' })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /快節奏導覽（fast-tour）・/ }))?.text).toContain('快節奏導覽')
  // Claude 先用 Edit 改了分鏡表的一句字（沒動 cut）：也不會改回去
  await $.tool.call({ tool: 'Edit', file_path: 'docs/demo/storyboard.json', old_string: 'Tiny worlds,', new_string: 'Tiny worlds!' })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /快節奏導覽（fast-tour）・/ }))?.text).toContain('快節奏導覽')
  // Edit 改的就是 cut：照分鏡表
  await $.tool.call({ tool: 'Edit', file_path: 'docs/demo/storyboard.json', old_string: '"cut":"fast-tour"', new_string: '"cut":"walkthrough"' })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /操作示範（walkthrough）・/ }))?.text).toContain('操作示範')
  await ui.unmount()
})

test('① 開著（使用者正在改選）時 Claude 寫了分鏡表：選到一半的剪法不會被換掉', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['fast-tour', 'walkthrough'], reason: '有網站' })
  await ui.redraw()
  await ui.press({ key: 'cut-fast-tour' })
  await writeBoth($, fs, WALK_BOARD, WALK_SCRIPT)
  await ui.redraw()
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toContain('剪法 快節奏導覽（fast-tour）')
  await ui.unmount()
})

test('Claude 改的是輸出資料夾以外的 storyboard.json：面板的縮圖與剪法都不動，也不重算縮圖', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs)
  await begin($, 'terminal')
  await writeBoth($, fs, { ...BOARD, cut: 'fast-tour' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const count = async () => (await ui.findAll({ type: 'Image' })).filter(found => String(found.props.alt).startsWith('第')).length
  expect(await count()).toBe(4)
  const framesRuns = () => runs.filter(argv => argv.some(a => a.endsWith('frames.mjs'))).length
  const before = framesRuns()
  fs.put('examples/foo/storyboard.json', JSON.stringify(WALK_BOARD))
  // 輸出資料夾的分鏡表也剛好被改成 walkthrough：只有 Edit 的是 docs/demo 時才該讀
  fs.put('docs/demo/storyboard.json', JSON.stringify({ ...BOARD, cut: 'walkthrough' }))
  await $.tool.call({ tool: 'Edit', file_path: 'examples/foo/storyboard.json', old_string: '"cut":"fast-tour"', new_string: '"cut":"walkthrough"' })
  await ui.redraw()
  expect(framesRuns()).toBe(before)
  expect(await count()).toBe(4)
  expect(await ui.find({ type: 'Text', text: /操作步驟/ })).toBeFalsy()
  await ui.unmount()
})

test('Claude 寫了沒有幕的分鏡表：不會一直顯示「產生縮圖中…」', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($)
  await writeBoth($, fs)
  fs.put('docs/demo/storyboard.json', JSON.stringify({ ...BOARD, scenes: [] }))
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/storyboard.json', content: JSON.stringify({ ...BOARD, scenes: [] }) })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /產生縮圖中/ })).toBeFalsy()
  await ui.unmount()
})

test('縮圖正在算（面板上改秒數）時 Claude 重寫分鏡表：先跑完的那一輪不會把舊縮圖畫出來', async ($, on) => {
  const fs = fakeFs(on)
  const waiting: (() => void)[] = []
  let holding = false
  engine(on, fs, { holdFrames: () => (holding ? new Promise<void>(resolve => waiting.push(resolve)) : Promise.resolve()) })
  await begin($, 'terminal')
  await writeBoth($, fs)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const thumbs = async () => (await ui.findAll({ type: 'Image' })).filter(found => String(found.props.alt).startsWith('第'))
  const tick = () => new Promise(resolve => setTimeout(resolve, 20))

  // 面板上按 ＋：第一輪縮圖開始算，停在中間
  holding = true
  const pressing = ui.press({ key: 'longer-0' })
  await tick()
  expect(waiting.length).toBe(1)
  // 這時 Claude 重寫成 3 幕
  const board = { ...BOARD, scenes: (BOARD as { scenes: unknown[] }).scenes.slice(0, 3) }
  fs.put('docs/demo/storyboard.json', JSON.stringify(board))
  const writing = $.tool.call({ tool: 'Write', file_path: 'docs/demo/storyboard.json', content: JSON.stringify(board) })
  await tick()
  // 第一輪（舊分鏡表）跑完：還不能畫縮圖
  waiting.shift()!()
  await tick()
  await ui.redraw()
  expect(await thumbs()).toEqual([])
  // 第二輪（新分鏡表）跑完才畫
  await tick()
  waiting.shift()!()
  await Promise.all([pressing, writing])
  await ui.redraw()
  expect((await thumbs()).length).toBe(3)
  await ui.unmount()
})

test('只做一種比例的剪法（meta.json 的 aspects）：① 不給選別的比例；從直式換過來時比例跟著改', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)

  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['walkthrough', 'fast-tour'], reason: '有操作路徑' })
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'aspect-9:16' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'aspect-16:9' })).toBeTruthy()

  // 快節奏導覽兩種都能選；先選直式，再換回操作示範
  await ui.press({ key: 'cut-fast-tour' })
  await ui.redraw()
  await ui.press({ key: 'aspect-9:16' })
  await ui.press({ key: 'cut-walkthrough' })
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'aspect-9:16' })).toBeFalsy()
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toBe('① 選好了：剪法 操作示範（walkthrough）、比例 16:9、約 20 秒')
  await ui.unmount()
})

test('招牌片（生成式剪法）：① 不問幕數 → ③ 在面板挑概念 → 逐拍分鏡板改一拍 → ④ 合成影片、結果頁', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted, runs } = engine(on, fs, { toolStdout: '算圖中 100%\n完成，花了 92.4 秒（影片 15 秒、60fps、每格 3 個子格）\n結果頁 docs/demo/demo.html' })
  await begin($, 'vscode')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })

  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['signature'], reason: '品牌片', scenes: 7 })
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'scenes-up' })).toBeFalsy()
  await ui.press({ key: 'confirm' })
  expect(submitted.at(-1)).toBe('① 選好了：剪法 招牌片（signature）、比例 9:16、約 15 秒')

  fs.put('docs/demo/script.md', SCRIPT)
  await $.tool.call({ tool: 'Write', file_path: 'docs/demo/script.md', content: SCRIPT })

  // ③ 概念：Claude 呼叫 show_concepts，面板列出概念，使用者按第 2 個
  const concepts = ['太陽滴成雨珠', '一條線連起城市', '溫度計長成地圖']
  await $.tool.call({ tool: 'mcp__make-demo-video__show_concepts', out: 'docs/demo', concepts })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /一條線連起城市/ }))?.text).toContain('一條線連起城市')
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()
  await ui.press({ key: 'concept-1' })
  expect(submitted.at(-1)).toBe('③ 概念選好了：一條線連起城市')

  // Claude 寫好 reel.html、跑 signature.mjs beats：面板讀 beats.json 畫逐拍分鏡板（一小節一排），不跑 frames.mjs
  fs.put('docs/demo/beats/beats.json', JSON.stringify(BEATS))
  for (let k = 0; k < 6; k++) fs.put(`docs/demo/beats/b0${k}.jpg`, `beat-${k}`)
  await $.tool.call({ tool: 'Bash', command: 'cd /repo && node skills/make-demo-video/scripts/signature.mjs beats docs/demo/reel.html' })
  expect(runs.some(argv => argv.some(a => a.endsWith('frames.mjs')))).toBe(false)
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /6 拍・檢查通過/ }))?.text).toContain('reel.html')
  expect((await ui.find({ type: 'Text', text: /第 2 小節/ }))?.text).toBe('第 2 小節')
  const beat = (await ui.findAll({ type: 'Svg' })).find(found => found.props.alt === '第 5 拍')
  expect(beat?.props.source).toContain('data:image/jpeg;base64,' + btoa('beat-4'))

  await ui.press({ key: 'beat-4' })
  await ui.input({ key: 'beat-input-4', text: '太空了，補一個元素', kind: 'submit' })
  expect(submitted.at(-1)).toBe('改第 5 拍（2.0 秒）：太空了，補一個元素；只改這一拍，其他拍不動')

  // ④ 合成：照 reel.html 算圖；算完 ④ 打勾，之後又改了 reel.html 就要再合成
  await ui.redraw()
  await ui.press({ key: 'compose' })
  expect(submitted.at(-1)).toBe('合成影片：逐拍分鏡板確認好了，照目前的 reel.html 算圖')
  await $.tool.call({ tool: 'Bash', command: 'node skills/make-demo-video/scripts/signature.mjs render docs/demo/reel.html' })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /demo\.mp4・92\.4 秒/ }))?.text).toContain('結果頁已打開')
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()
  await $.tool.call({ tool: 'Edit', file_path: 'docs/demo/reel.html', old_string: 'a', new_string: 'b' })
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeTruthy()
  await ui.unmount()
})

test('Claude 中途 cd 進剪法資料夾讀 cut.md 之後才呼叫 show_concepts：out 照專案根目錄解析，逐拍分鏡板照樣出現', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($, 'vscode')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['signature'], reason: '品牌片', scenes: 7 })
  await ui.press({ key: 'confirm' })
  fs.put('docs/demo/script.md', SCRIPT)
  await $.tool.call({ tool: 'Write', file_path: '/repo/docs/demo/script.md', content: SCRIPT })

  // 讀剪法規則：cd 留在剪法資料夾
  await $.tool.call({ tool: 'Bash', command: 'cd /repo/skills/make-demo-video/cuts/signature && cat cut.md' })
  await $.tool.call({ tool: 'mcp__make-demo-video__show_concepts', out: 'docs/demo', concepts: ['太陽滴成雨珠', '一條線連起城市'] })
  await ui.press({ key: 'concept-0' })

  fs.put('docs/demo/beats/beats.json', JSON.stringify(BEATS))
  await $.tool.call({ tool: 'Bash', command: 'cd /repo && node skills/make-demo-video/scripts/signature.mjs beats docs/demo/reel.html' })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /6 拍・檢查通過/ }))?.text).toContain('/repo/docs/demo/reel.html')
  expect(await ui.find({ type: 'Button', key: 'beat-0' })).toBeTruthy()
  await ui.unmount()
})

test('Windows 的路徑：C:\\、C:/、/c/ 三種寫法都認成同一個輸出資料夾', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs, { root: 'C:\\Users\\me\\repo' })
  await begin($, 'vscode', 'C:\\Users\\me\\repo')
  const out = 'C:/Users/me/repo/docs/demo'
  const board = JSON.stringify(BOARD)
  fs.put('docs/demo/script.md', SCRIPT)
  fs.put('docs/demo/storyboard.json', board)
  // Write 工具給的是反斜線
  await $.tool.call({ tool: 'Write', file_path: 'C:\\Users\\me\\repo\\docs\\demo\\script.md', content: SCRIPT })
  await $.tool.call({ tool: 'Write', file_path: 'c:\\Users\\me\\repo\\docs\\demo\\storyboard.json', content: board })
  const boards = () => runs.filter(argv => argv.some(a => a.endsWith('frames.mjs'))).map(argv => argv[argv.indexOf('--storyboard') + 1])
  expect(boards()).toEqual([`${out}/storyboard.json`])
  // Git Bash 指令裡的寫法：同一個資料夾，分鏡表改了就重算到同一個地方
  for (const command of [
    `cat > /c/Users/me/repo/docs/demo/storyboard.json <<'EOF'\n${board}\nEOF`,
    `cd C:/Users/me/repo/docs/demo && cat > storyboard.json <<'EOF'\n${board}\nEOF`,
  ]) {
    await $.tool.call({ tool: 'Bash', command })
    expect(boards().at(-1)).toBe(`${out}/storyboard.json`)
  }
  expect(boards().length).toBe(3)
})

for (const root of ['/Users/小明/my repo', 'C:\\Users\\Ming Li\\小明']) {
  test(`路徑有中文、空白時，Claude 只用 Edit 改分鏡表也認得輸出資料夾（${root}）`, async ($, on) => {
    const fs = fakeFs(on)
    const { runs } = engine(on, fs, { root })
    await begin($, 'vscode', root)
    fs.put('docs/demo/storyboard.json', JSON.stringify(BOARD))
    const sep = root.includes('\\') ? '\\' : '/'
    await $.tool.call({ tool: 'Edit', file_path: [root, 'docs', 'demo', 'storyboard.json'].join(sep), old_string: 'a', new_string: 'b' })
    const frames = runs.find(argv => argv.some(a => a.endsWith('frames.mjs')))
    expect(frames?.[frames.indexOf('--storyboard') + 1]).toBe(`${root.replace(/\\/g, '/')}/docs/demo/storyboard.json`)
  })
}

test('Windows 的指令寫法：反斜線、引號裡有空白的 narrate.mjs、local-tts.mjs 也改在前景跑', async ($, on) => {
  const { tools } = engine(on, fakeFs(on))
  await begin($)
  for (const command of [
    'node "C:\\Users\\Ming Li\\scripts\\narrate.mjs" --storyboard docs/demo/storyboard.json',
    'node C:\\x\\scripts\\local-tts.mjs --install',
    "node '/c/Users/Ming Li/scripts/local-tts.mjs' --install",
  ]) {
    await $.tool.call({ tool: 'Bash', command, run_in_background: true })
    expect(tools.at(-1)).toMatchObject({ run_in_background: false, timeout: 600_000 })
  }
})

test('show_concepts 少於兩個概念時拒絕，Claude 會看到原因', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs)
  await begin($)
  const one = await $.tool.call({ tool: 'mcp__make-demo-video__show_concepts', concepts: ['只有一個'] })
  expect(one).toMatchObject({ isError: true, text: expect.stringContaining('至少要給兩個概念') })
})

test('分鏡卡秒數 − ＋：模板幕一次一拍、其他幕一次 0.5 秒，直接改分鏡表、總長跟著變、縮圖重算，到上下限就不顯示', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs)
  await begin($)
  const board = {
    title: 't',
    aspect: '16:9',
    beat: 0.4,
    scenes: [
      { shot: 'feature', image: 'a.png', heading: '功能' },
      { shot: 'card', beats: 1, heading: '作品' },
      { kind: 'title', seconds: 3, heading: '標題' },
    ],
  }
  await writeBoth($, fs, board, '1. 功能\n2. 作品\n3. 標題\n')
  const ui = await $.ui.mount(PANE)
  const saved = () => (JSON.parse(fs.files.get('docs/demo/storyboard.json')!.text) as { scenes: Record<string, unknown>[] }).scenes
  expect((await ui.find({ type: 'Text', text: /3 幕 5 秒/ }))?.text).toContain('storyboard.json')

  // 功能標註預設 5 拍（2s）：＋ 一次加一拍；超過 3.5 秒也能加（自動檢查會提醒），到 12 拍 ＋ 消失
  const before = runs.length
  await ui.press({ key: 'longer-0' })
  expect(saved()[0]?.beats).toBe(6)
  expect(runs.length).toBe(before + 1)
  await ui.redraw()
  await ui.press({ key: 'longer-0' })
  expect(saved()[0]?.beats).toBe(7)
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /3 幕 6 秒/ }))?.text).toContain('3 幕 6 秒')
  for (let n = 8; n <= 12; n++) {
    await ui.press({ key: 'longer-0' })
    await ui.redraw()
  }
  expect(saved()[0]?.beats).toBe(12)
  expect(await ui.find({ type: 'Button', key: 'longer-0' })).toBeFalsy()

  // 作品卡 1 拍：已經最短，沒有 −
  expect(await ui.find({ type: 'Button', key: 'shorter-1' })).toBeFalsy()

  // 不是模板的幕：一次 0.5 秒；其他幕不動
  await ui.press({ key: 'shorter-2' })
  expect(saved()[2]?.seconds).toBe(2.5)
  expect(saved()[1]?.beats).toBe(1)
  await ui.unmount()
})

test('Claude 中途 cd 進輸出資料夾（cd 會留著）、之後用相對路徑寫檔與 sed 改拍數：面板照樣讀得到分鏡表、產生縮圖與提醒', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs, { lint: [{ row: null, message: '平均一個鏡頭 2.8 秒，太慢' }] })
  await begin($, 'vscode')
  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['fast-tour'], scenes: 4 })
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'confirm' })

  // 第一個指令 cd 進去，之後的指令都在 docs/demo 裡跑，路徑只寫檔名
  fs.put('docs/demo/script.md', SCRIPT)
  await $.tool.call({ tool: 'Bash', command: `cd docs/demo && cat > script.md <<'EOF'\n${SCRIPT}EOF` })
  fs.put('docs/demo/storyboard.json', JSON.stringify(BOARD))
  await $.tool.call({ tool: 'Bash', command: `cat > storyboard.json <<'EOF'\n${JSON.stringify(BOARD)}\nEOF\nnode /x/check.mjs --storyboard storyboard.json` })
  const frames = runs.filter(argv => argv.some(a => a.endsWith('frames.mjs')))
  expect(frames.at(-1)?.slice(2)).toEqual(['--storyboard', '/repo/docs/demo/storyboard.json', '--style', '/repo/docs/demo/style.json', '--out', '/repo/docs/demo/frames'])

  // sed 改檔面板認不出內容，但重讀時要讀得到（之前的 bug：相對路徑被解析成 docs/demo/docs/demo/…）
  const edited = { ...BOARD, scenes: BOARD.scenes.map(x => ({ ...x, seconds: 2 })) }
  fs.put('docs/demo/storyboard.json', JSON.stringify(edited))
  await $.tool.call({ tool: 'Bash', command: "sed -i '' 's/x/y/' storyboard.json && node /x/check.mjs --storyboard storyboard.json" })
  await ui.redraw()
  expect((await ui.find({ type: 'Text', text: /4 幕 8 秒/ }))?.text).toContain('/repo/docs/demo/storyboard.json')
  expect((await ui.find({ type: 'Text', text: /平均一個鏡頭/ }))?.text).toContain('2.8 秒')
  const svgs = (await ui.findAll({ type: 'Svg' })).filter(found => String(found.props.alt).startsWith('第'))
  expect(svgs.length).toBe(4)
  await ui.unmount()
})

test('縮圖產生失敗的原因不會被下一個工具呼叫清掉', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { framesExit: 1 })
  await begin($)
  await writeBoth($, fs)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /分鏡縮圖產生失敗/ }))?.text).toContain('找不到風格')
  await ui.unmount()
})

test('連按秒數 ＋：每一下都算到（不會兩下讀到同一份舊分鏡表），縮圖重算不會比按的次數多', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs)
  await begin($)
  const board = { ...BOARD, beat: 0.4, scenes: [{ shot: 'feature', image: 'a.png', heading: '功能' }, { shot: 'outro', heading: '收尾' }] }
  await writeBoth($, fs, board, '1. 功能\n2. 收尾\n')
  const ui = await $.ui.mount(PANE)
  const frameRuns = () => runs.filter(argv => argv.some(a => a.endsWith('frames.mjs'))).length
  const before = frameRuns()
  await Promise.all([ui.press({ key: 'longer-0' }), ui.press({ key: 'longer-0' }), ui.press({ key: 'longer-0' })])
  expect((JSON.parse(fs.files.get('docs/demo/storyboard.json')!.text) as { scenes: { beats?: number }[] }).scenes[0]?.beats).toBe(8)
  // 測試裡的縮圖程式瞬間跑完、不會重疊，這裡只確認重算次數不超過按的次數；重疊時的合併靠 regenFrames 的排隊
  expect(frameRuns() - before).toBeLessThanOrEqual(3)
  await ui.unmount()
})

test('縮圖程式當掉時，面板顯示真正的錯誤，不是最後一行的 Node.js 版本', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, {
    framesExit: 1,
    framesStderr: '<anonymous_script>:1\n\n\nSyntaxError: Unexpected end of JSON input\n    at JSON.parse (<anonymous>)\n\nNode.js v24.21.0\n',
  })
  await begin($)
  await writeBoth($, fs)
  const ui = await $.ui.mount(PANE)
  const text = (await ui.find({ type: 'Text', text: /分鏡縮圖產生失敗/ }))?.text ?? ''
  expect(text).toContain('SyntaxError: Unexpected end of JSON input')
  expect(text).not.toContain('Node.js')
  await ui.unmount()
})

test('縮圖程式因為分鏡表有問題失敗時，面板顯示第一條問題（不只「分鏡表有問題：」）', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, {
    framesExit: 1,
    framesStderr:
      'file:///x/lib.mjs:146\n  if (problems.length) throw new Error(\n                             ^\n\nError: 分鏡表有問題：\n- 剪法 fast-tour 的 meta.json：defaults.beat 要是大於 0 的數字，現在是 0\n- 第 2 幕（card）：少了 heading\n    at loadStoryboard (file:///x/lib.mjs:146:29)\n\nNode.js v24.21.0\n',
  })
  await begin($)
  await writeBoth($, fs)
  const ui = await $.ui.mount(PANE)
  const text = (await ui.find({ type: 'Text', text: /分鏡縮圖產生失敗/ }))?.text ?? ''
  expect(text).toContain('分鏡表有問題：剪法 fast-tour 的 meta.json：defaults.beat 要是大於 0 的數字，現在是 0')
  expect(text).not.toContain('第 2 幕')
  await ui.unmount()
})

test('① 的「確定」連按只送出一則訊息', async ($, on) => {
  const fs = fakeFs(on)
  const { submitted } = engine(on, fs)
  await begin($)
  const ui = await $.ui.mount(PANE)

  await $.tool.call({ tool: 'mcp__make-demo-video__show_options', out: 'docs/demo', cuts: ['fast-tour'], reason: '截圖完整', scenes: 4 })
  await ui.redraw()
  const before = submitted.length
  await Promise.all([ui.press({ key: 'confirm' }), ui.press({ key: 'confirm' })])
  expect(submitted.length).toBe(before + 1)
  expect(submitted.at(-1)).toMatch(/^① 選好了：/)
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'confirm' })).toBeFalsy()
  await ui.unmount()
})

const NARR_BOARD = {
  cut: 'narrated-slides',
  aspect: '16:9',
  beat: 0.5,
  scenes: [
    { shot: 'slide-title', kicker: '產品組週報', heading: '第 48 週進度', narration: '大家好，這是第 48 週的進度。' },
    { shot: 'slide-points', heading: '本週完成', items: ['首頁改版', '付款修正'], narration: '本週完成首頁改版和付款修正。' },
  ],
}
const NARR_SCRIPT = '1. 大家好，這是第 48 週的進度。\n2. 本週完成首頁改版和付款修正。\n'
// narrate.mjs --dry-run --json 的輸出：面板讀 pending，report 照原樣顯示（措辭改了面板不受影響）
const DRY_TODO = JSON.stringify({
  pending: 2,
  report: '語音：Gemini（gemini-3.8-flash-tts，聲音 Kore）\n要合成 2 段（整份一次合成，聲音才會一致）：26 個字，約 4.3 秒的語音，預估不到 US$0.01（照 Gemini 的公開價格估，只當參考；費用由金鑰的帳號付）。\n旁白的文字會送到 Google 的 Gemini API。',
})
const DRY_DONE = JSON.stringify({ pending: 0, report: '語音：Gemini（gemini-3.8-flash-tts，聲音 Kore）\n2 段旁白都已經合成過，不用再付費。' })

test('口述簡報：匯入的簡報頁（slide-image）在分鏡卡顯示「整頁簡報」，長度跟著旁白、一樣有「生成配音」', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { narrate: () => ({ exitCode: 0, stdout: DRY_TODO }) })
  await begin($)
  const board = { ...NARR_BOARD, scenes: [NARR_BOARD.scenes[0], { shot: 'slide-image', heading: '營收', image: 'deck/page-02.png', narration: '本週完成首頁改版和付款修正。' }] }
  await writeBoth($, fs, board, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /整頁簡報/ })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'longer-1' })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /storyboard\.json・2 幕/ }))?.text).toContain('長度跟著旁白')
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeTruthy()
  await ui.unmount()
})

test('口述簡報：數字、時間軸、進度環、引言頁在分鏡卡顯示版型名稱，長度跟著旁白；時間軸能改條列，其他三種只改小標、標題', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { narrate: () => ({ exitCode: 0, stdout: DRY_TODO }) })
  await begin($)
  const said = NARR_BOARD.scenes[1].narration
  const board = {
    ...NARR_BOARD,
    scenes: [
      { shot: 'slide-number', kicker: '01', heading: '載入時間', before: '4 秒', value: '1.2 秒', narration: said },
      { shot: 'slide-timeline', kicker: '02', heading: '下週計畫', items: ['週一：串接', '週五：交付'], narration: said },
      { shot: 'slide-progress', kicker: '03', heading: '本季目標', value: '8／10', narration: said },
      { shot: 'slide-quote', kicker: '04', heading: '不用再等了', by: 'Amy', narration: said },
    ],
  }
  await writeBoth($, fs, board, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)
  for (const label of ['數字頁', '時間軸頁', '進度環頁', '引言頁']) expect(await ui.find({ type: 'Text', text: new RegExp(label) })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'longer-0' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'edit-items-1' })).toBeTruthy()
  for (const i of [0, 2, 3]) {
    expect(await ui.find({ type: 'Button', key: `edit-heading-${i}` })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: `edit-items-${i}` })).toBeFalsy()
  }
  await ui.unmount()
})

test('口述簡報：旁白還沒合成時 ④ 顯示預估費用與「生成配音」，按下交給 Claude；合成完才能合成影片', async ($, on) => {
  const fs = fakeFs(on)
  let synthesized = false
  // Claude 的 Bash 輸出：前景跑完 narrate.mjs 才印「旁白合成完成」；背景執行只回工作編號
  const toolStdout = (command: string) =>
    /run-in-bg/.test(command) ? 'Command running in background with ID: b1' : /narrate\.mjs/.test(command) && !/--dry-run$/.test(command) ? '旁白合成完成：2 段，花了 6 秒。' : ''
  const { submitted, runs, tools } = engine(on, fs, { toolStdout, narrate: () => ({ exitCode: 0, stdout: synthesized ? DRY_DONE : DRY_TODO }) })
  await begin($)
  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)

  // 面板自己估費用（--dry-run，不呼叫 API）
  expect(runs.some(a => a.some(x => x.endsWith('narrate.mjs')) && a.includes('--dry-run') && a.includes('--json'))).toBe(true)
  expect((await ui.find({ type: 'Text', text: /要合成 2 段/ }))?.text).toContain('預估不到 US$0.01')
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()
  // 旁白頁的長度跟著旁白走：不給 − ＋
  expect(await ui.find({ type: 'Button', key: 'longer-0' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /跟著旁白/ })).toBeTruthy()
  // 分鏡板標題：旁白頁的秒數算圖時才照音檔算，不顯示加總出來的「0 秒」
  expect((await ui.find({ type: 'Text', text: /storyboard\.json・2 幕/ }))?.text).toContain('2 幕・長度跟著旁白')
  expect(await ui.find({ type: 'Text', text: /2 幕 0 秒/ })).toBeFalsy()

  await ui.press({ key: 'narrate' })
  expect(submitted.at(-1)).toMatch(/^生成配音：使用者在面板上看過預估費用.*2 段.*narrate\.mjs --storyboard .*docs\/demo\/storyboard\.json/)
  // 帶上估價時的那一家：Claude 的 shell 環境跟面板不同時 narrate.mjs 會停下來，不會換一家付費
  expect(submitted.at(-1)).toMatch(/narrate\.mjs --storyboard \S+ --provider gemini，/)

  // 沒有「背景工作跑完」的事件，面板只能等這次工具呼叫的結果：narrate.mjs 一律改成在前景跑，逾時拉到 600 秒
  const framesSince = (n: number) => runs.slice(n).some(a => a.some(x => x.endsWith('frames.mjs')))
  synthesized = true
  const before = runs.length
  await $.tool.call({ tool: 'Bash', command: 'node /x/skills/make-demo-video/scripts/narrate.mjs --storyboard docs/demo/storyboard.json', run_in_background: true })
  expect(tools.at(-1)).toMatchObject({ run_in_background: false, timeout: 600_000 })
  await ui.redraw()
  expect(framesSince(before)).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeTruthy()

  // 只有輸出寫「旁白合成完成」才算合成好：讀檔、--dry-run、沒跑完（背景工作編號）都不重算縮圖
  for (const command of [
    'cat /x/skills/make-demo-video/scripts/narrate.mjs',
    'grep -n splitDeck narrate.mjs',
    'node narrate.mjs --storyboard docs/demo/storyboard.json --dry-run',
    'node narrate.mjs --storyboard docs/demo/storyboard.json # run-in-bg',
  ]) {
    const n = runs.length
    await $.tool.call({ tool: 'Bash', command })
    expect(framesSince(n)).toBe(false)
  }
  // 先估再合成寫在同一行時，照輸出判斷
  const chained = runs.length
  await $.tool.call({ tool: 'Bash', command: 'node narrate.mjs --storyboard s.json --dry-run && node narrate.mjs --storyboard docs/demo/storyboard.json' })
  expect(framesSince(chained)).toBe(true)
  await ui.unmount()
})

test('口述簡報：保留原音時 ④ 給「切好原音」，不給換供應商與聲音、不給插一句；剪好才能合成影片', async ($, on) => {
  const fs = fakeFs(on)
  let cut = false
  const { submitted } = engine(on, fs, {
    toolStdout: (command: string) => (/narrate\.mjs/.test(command) ? '旁白合成完成：從錄音剪了 2 頁，花了 1 秒。' : ''),
    narrate: () => ({ exitCode: 0, stdout: JSON.stringify({ pending: cut ? 0 : 2, report: '旁白：保留原音（你的錄音）', provider: 'recording', voice: null }) }),
  })
  await begin($)
  await writeBoth($, fs, { ...NARR_BOARD, tts: 'recording' }, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: /保留原音（你的錄音）/ })).toBeTruthy()
  for (const key of ['tts-gemini', 'tts-local', 'voice-Kore', 'insert-0', 'compose']) expect(await ui.find({ type: 'Button', key })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'down-0' })).toBeTruthy()
  await ui.press({ key: 'narrate' })
  expect(submitted.at(-1)).toMatch(/^切好原音：.*2 頁.*narrate\.mjs --storyboard \S+ --provider recording，不用再問$/)

  cut = true
  await $.tool.call({ tool: 'Bash', command: 'node narrate.mjs --storyboard docs/demo/storyboard.json --provider recording' })
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeTruthy()
  await ui.unmount()
})

test('口述簡報：沒有 GEMINI_API_KEY 時顯示怎麼申請，不給生成配音、也不能合成影片；其他剪法不估旁白費用', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs, { narrate: () => ({ exitCode: 1, stderr: '沒有 GEMINI_API_KEY：到 Google AI Studio（aistudio.google.com）的 API keys 頁申請' }) })
  await begin($)
  await writeBoth($, fs)
  expect(runs.some(a => a.some(x => x.endsWith('narrate.mjs')))).toBe(false)

  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /沒有 GEMINI_API_KEY/ })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'install-local' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()
  await ui.unmount()
})

test('口述簡報：本機語音還沒裝時顯示要下載多少、給「下載本機語音」，供應商標在「本機」（照 narrate.mjs 說的，不是預設的 Gemini）', async ($, on) => {
  const fs = fakeFs(on)
  let installed = false
  // Claude 的 Bash 輸出：前景跑完 local-tts.mjs --install 才印「本機語音裝好了」
  const toolStdout = (command: string) =>
    /run-in-bg/.test(command) ? 'Command running in background with ID: b1' : /local-tts\.mjs --install/.test(command) ? '本機語音裝好了（/c），花了 15 秒。' : ''
  const { submitted, runs, tools } = engine(on, fs, {
    toolStdout,
    narrate: () =>
      installed
        ? { exitCode: 0, stdout: JSON.stringify({ ...JSON.parse(DRY_TODO), provider: 'local', voice: 'xinran' }) }
        : {
            exitCode: 1,
            stdout: JSON.stringify({ provider: 'local', voice: 'xinran', install: { mb: 394, diskMb: 575 } }),
            // narrate.mjs 真的印兩行：第二行叫 Claude 問過再裝，面板已經有按鈕，不能顯示這一行
            stderr:
              '本機語音還沒裝：第一次要下載約 394 MB（PrimeTTS 與 g2pW 模型、字表、onnxruntime-node），裝好後佔約 575 MB，放在 /c。\n問過使用者後跑 node scripts/local-tts.mjs --install；不想下載的話，設定 GEMINI_API_KEY 改用 Gemini（到 Google AI Studio 申請）。',
          },
  })
  await begin($)
  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /本機語音還沒裝：要下載約 394 MB（裝好後約 575 MB）/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /問過使用者後跑/ })).toBeFalsy()
  expect((await ui.find({ type: 'Button', key: 'tts-local' }))?.text).toBe('● 本機')
  expect((await ui.find({ type: 'Button', key: 'tts-gemini' }))?.text).toBe('○ Gemini')
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeFalsy()
  expect((await ui.find({ type: 'Button', key: 'install-local' }))?.text).toBe('⬇ 下載本機語音（約 394 MB）')

  await ui.press({ key: 'install-local' })
  expect(submitted.at(-1)).toMatch(/^下載本機語音：使用者在面板上同意下載約 394 MB（裝好後約 575 MB）；跑 local-tts\.mjs --install，不用再問/)

  // 跟生成配音一樣在前景跑、逾時拉到 600 秒；裝好後重估，出現「生成配音」
  installed = true
  const before = runs.length
  await $.tool.call({ tool: 'Bash', command: 'node /x/skills/make-demo-video/scripts/local-tts.mjs --install', run_in_background: true })
  expect(tools.at(-1)).toMatchObject({ run_in_background: false, timeout: 600_000 })
  await ui.redraw()
  expect(runs.slice(before).some(a => a.some(x => x.endsWith('narrate.mjs')))).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'install-local' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeTruthy()

  // 只看狀態、沒跑完（背景）都不重估
  for (const command of ['node /x/skills/make-demo-video/scripts/local-tts.mjs', 'node local-tts.mjs --install # run-in-bg']) {
    const n = runs.length
    await $.tool.call({ tool: 'Bash', command })
    expect(runs.slice(n).some(a => a.some(x => x.endsWith('narrate.mjs')))).toBe(false)
  }
  await ui.unmount()
})

test('口述簡報：看不懂 narrate.mjs --dry-run --json 的輸出時當成還不能合成，不當成都合成好了', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { narrate: () => ({ exitCode: 0, stdout: '要合成 2 段：26 個字（舊版沒有 --json 時印的說明）' }) })
  await begin($)
  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /估不出旁白費用/ })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()
  await ui.unmount()
})

test('口述簡報：旁白頁跟腳本同一條規則認（shot 是 slide- 開頭），之後新增的 slide 模板也長度跟著旁白、會估旁白費用', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs, { narrate: () => ({ exitCode: 0, stdout: DRY_TODO }) })
  await begin($)
  const board = { ...NARR_BOARD, scenes: [{ shot: 'slide-image', heading: '新模板', narration: '這一頁是之後才加的模板。' }] }
  await writeBoth($, fs, board, '1. 這一頁是之後才加的模板。\n')
  const ui = await $.ui.mount(PANE)
  expect(runs.some(a => a.some(x => x.endsWith('narrate.mjs')))).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'longer-0' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /跟著旁白/ })).toBeTruthy()
  await ui.unmount()
})

test('口述簡報：分鏡卡分開改小標、標題、條列，只寫分鏡表，script.md 的旁白與 narration 不動', async ($, on) => {
  const fs = fakeFs(on)
  const { runs } = engine(on, fs, { narrate: () => ({ exitCode: 0, stdout: DRY_DONE }) })
  await begin($)
  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)
  const saved = () => JSON.parse(fs.files.get('docs/demo/storyboard.json')!.text) as { scenes: Record<string, unknown>[] }

  // 一句一幕的「✎ 改字」會把輸入的字寫回 script.md，口述簡報的 script.md 是旁白，不給
  expect(await ui.find({ type: 'Button', key: 'edit-0' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'edit-items-0' })).toBeFalsy()

  await ui.press({ key: 'edit-kicker-0' })
  await ui.input({ key: 'edit-kicker-input-0', text: '產品組日報', kind: 'submit' })
  await ui.press({ key: 'edit-heading-0' })
  await ui.input({ key: 'edit-heading-input-0', text: '本日進度報告', kind: 'submit' })
  expect(saved().scenes[0]).toMatchObject({ kicker: '產品組日報', heading: '本日進度報告', narration: '大家好，這是第 48 週的進度。' })

  // 條列用「｜」分開（「／」常出現在條列裡），前後空白與空項去掉
  await ui.press({ key: 'edit-items-1' })
  expect((await ui.find({ type: 'Input', key: 'edit-items-input-1' }))?.props.value).toBe('首頁改版｜付款修正')
  const before = runs.length
  await ui.input({ key: 'edit-items-input-1', text: '首頁改版｜ iOS／Android 推播 ｜｜修好登入', kind: 'submit' })
  expect(saved().scenes[1]?.items).toEqual(['首頁改版', 'iOS／Android 推播', '修好登入'])
  expect(saved().scenes[1]?.narration).toBe('本週完成首頁改版和付款修正。')
  expect(runs.slice(before).some(a => a.some(x => x.endsWith('frames.mjs')))).toBe(true)

  // 標題、條列清空送出不寫檔；小標是選填，清空就拿掉
  await ui.press({ key: 'edit-heading-1' })
  await ui.input({ key: 'edit-heading-input-1', text: '  ', kind: 'submit' })
  expect(saved().scenes[1]?.heading).toBe('本週完成')
  await ui.press({ key: 'edit-kicker-0' })
  await ui.input({ key: 'edit-kicker-input-0', text: ' ', kind: 'submit' })
  expect('kicker' in (saved().scenes[0] ?? {})).toBe(false)

  expect(fs.files.get('docs/demo/script.md')!.text).toBe(NARR_SCRIPT)
  await ui.unmount()
})

test('口述簡報：沒列出可改欄位的旁白頁不給改字按鈕；輸入框開著時分鏡表被改掉，不退回會寫 script.md 的改字', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { narrate: () => ({ exitCode: 0, stdout: DRY_DONE }) })
  await begin($)
  const board = { ...NARR_BOARD, scenes: [...NARR_BOARD.scenes, { shot: 'slide-image', heading: '整頁', narration: '這一頁是整張圖。' }] }
  await writeBoth($, fs, board, NARR_SCRIPT + '3. 這一頁是整張圖。\n')
  const ui = await $.ui.mount(PANE)
  for (const key of ['edit-2', 'edit-kicker-2', 'edit-heading-2', 'edit-items-2']) expect(await ui.find({ type: 'Button', key })).toBeFalsy()
  // 整頁簡報的 heading 只給面板與檢查用、不畫在畫面上，卡上不寫成「畫面：」
  expect(await ui.find({ type: 'Text', text: /畫面：整頁/ })).toBeFalsy()

  await ui.press({ key: 'edit-heading-0' })
  expect(await ui.find({ type: 'Input', key: 'edit-heading-input-0' })).toBeTruthy()
  // 用 Bash 改的分鏡表不經過 Write，面板不會關掉輸入框
  fs.put('docs/demo/storyboard.json', JSON.stringify({ ...board, scenes: [{ shot: 'hook', heading: '換成開場' }, ...board.scenes.slice(1)] }))
  await $.tool.call({ tool: 'Bash', command: "sed -i '' 's/x/y/' docs/demo/storyboard.json" })
  await ui.redraw()
  expect(await ui.find({ type: 'Input', key: 'edit-input-0' })).toBeFalsy()
  expect(await ui.find({ type: 'Input', key: 'edit-heading-input-0' })).toBeFalsy()
  await ui.unmount()
})

test('口述簡報：輸入框記得是哪一頁，分鏡表被 Bash 重排後不留在換過來的那一頁', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { narrate: () => ({ exitCode: 0, stdout: DRY_DONE }) })
  await begin($)
  const other = { shot: 'slide-points', kicker: '02 — 下週', heading: '下週計畫', items: ['上線'], narration: '下週要上線。' }
  const board = { ...NARR_BOARD, scenes: [...NARR_BOARD.scenes, other] }
  await writeBoth($, fs, board, NARR_SCRIPT + '3. 下週要上線。\n')
  const ui = await $.ui.mount(PANE)

  await ui.press({ key: 'edit-heading-1' })
  expect((await ui.find({ type: 'Input', key: 'edit-heading-input-1' }))?.props.value).toBe('本週完成')
  // 第 2、3 頁對調：第 2 頁還是條列頁，但已經是另一頁
  fs.put('docs/demo/storyboard.json', JSON.stringify({ ...board, scenes: [board.scenes[0], other, board.scenes[1]] }))
  await $.tool.call({ tool: 'Bash', command: "sed -i '' 's/x/y/' docs/demo/storyboard.json" })
  await ui.redraw()
  expect(await ui.find({ type: 'Input', key: 'edit-heading-input-1' })).toBeFalsy()
  // 按一次就打開新的那一頁，不用先按一次關掉看不見的舊輸入框
  await ui.press({ key: 'edit-heading-1' })
  expect((await ui.find({ type: 'Input', key: 'edit-heading-input-1' }))?.props.value).toBe('下週計畫')

  // 同一頁（旁白一樣）換成標題頁：標題頁沒有條列，條列的輸入框不留
  await ui.press({ key: 'edit-items-1' })
  fs.put('docs/demo/storyboard.json', JSON.stringify({ ...board, scenes: [board.scenes[0], { ...other, shot: 'slide-title' }, board.scenes[1]] }))
  await $.tool.call({ tool: 'Bash', command: "sed -i '' 's/x/y/' docs/demo/storyboard.json" })
  await ui.redraw()
  expect(await ui.find({ type: 'Input', key: 'edit-items-input-1' })).toBeFalsy()
  await ui.unmount()
})

test('口述簡報：分鏡卡在旁白下面顯示畫面上的字，改完就更新；② 的提示說改旁白要找 Claude', async ($, on) => {
  const fs = fakeFs(on)
  engine(on, fs, { narrate: () => ({ exitCode: 0, stdout: DRY_DONE }) })
  await begin($)
  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /畫面：產品組週報 · 第 48 週進度$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /畫面：本週完成 · 首頁改版、付款修正$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /在下方分鏡板編輯/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /改旁白請跟 Claude 說/ })).toBeTruthy()

  await ui.press({ key: 'edit-heading-0' })
  await ui.input({ key: 'edit-heading-input-0', text: '本日進度報告', kind: 'submit' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /畫面：產品組週報 · 本日進度報告$/ })).toBeTruthy()
  await ui.unmount()
})

test('口述簡報：改了分鏡表、還在重算縮圖與費用時，不給「合成影片」（上一輪的費用已經不準），標題寫正在估', async ($, on) => {
  const fs = fakeFs(on)
  let release: () => void = () => {}
  let holding = false
  engine(on, fs, {
    narrate: () => ({ exitCode: 0, stdout: DRY_DONE }),
    holdFrames: () => (holding ? new Promise<void>(resolve => (release = resolve)) : Promise.resolve()),
  })
  await begin($)
  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeTruthy()

  // Claude 改了一頁的旁白，frames.mjs 還在跑
  holding = true
  const board = { ...NARR_BOARD, scenes: [{ ...NARR_BOARD.scenes[0], narration: '大家好，改過的開場。' }, NARR_BOARD.scenes[1]] }
  fs.put('docs/demo/storyboard.json', JSON.stringify(board))
  const editing = $.tool.call({ tool: 'Edit', file_path: 'docs/demo/storyboard.json', old_string: 'x', new_string: 'y' })
  await new Promise(resolve => setTimeout(resolve, 20))
  await ui.redraw()
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /估旁白費用中/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /原因見下方/ })).toBeFalsy()
  release()
  await editing
  await ui.unmount()
})

test('口述簡報：④ 可以選 Kore 女聲或 Achird 男聲，選了寫進分鏡表的 voice、重估費用；換聲音要重新生成配音', async ($, on) => {
  const fs = fakeFs(on)
  // 假的 narrate.mjs --dry-run：聲音照分鏡表的 voice（沒寫是 Kore），Kore 合成過、Achird 還沒有
  const boardVoice = () => (JSON.parse(fs.files.get('docs/demo/storyboard.json')?.text ?? '{}') as { voice?: string }).voice ?? 'Kore'
  const { runs } = engine(on, fs, {
    narrate: () => {
      const voice = boardVoice()
      return { exitCode: 0, stdout: JSON.stringify(voice === 'Kore' ? { ...JSON.parse(DRY_DONE), voice } : { ...JSON.parse(DRY_TODO), voice }) }
    },
  })
  await begin($)
  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)

  expect((await ui.find({ type: 'Button', key: 'voice-Kore' }))?.text).toBe('● Kore 女聲')
  expect((await ui.find({ type: 'Button', key: 'voice-Achird' }))?.text).toBe('○ Achird 男聲')
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeTruthy()

  const estimates = () => runs.filter(a => a.some(x => x.endsWith('narrate.mjs'))).length
  const before = estimates()
  await ui.press({ key: 'voice-Achird' })
  await ui.redraw()
  expect(boardVoice()).toBe('Achird')
  expect(estimates()).toBeGreaterThan(before)
  expect((await ui.find({ type: 'Button', key: 'voice-Achird' }))?.text).toBe('● Achird 男聲')
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'compose' })).toBeFalsy()

  // 按已經選的那個不改檔、不重估
  const again = estimates()
  await ui.press({ key: 'voice-Achird' })
  expect(estimates()).toBe(again)
  await ui.unmount()
})

test('口述簡報：④ 可以換供應商（Gemini、Azure、Fish Audio），換了寫進分鏡表的 tts、聲音回到那一家的預設；沒有金鑰時照樣能換回來', async ($, on) => {
  const fs = fakeFs(on)
  const board = () => JSON.parse(fs.files.get('docs/demo/storyboard.json')?.text ?? '{}') as { tts?: string; voice?: string }
  // 假的 narrate.mjs --dry-run：Gemini 有金鑰（都合成過），Azure 沒有金鑰
  engine(on, fs, {
    narrate: () =>
      (board().tts ?? 'gemini') === 'gemini'
        ? { exitCode: 0, stdout: JSON.stringify({ ...JSON.parse(DRY_DONE), provider: 'gemini', voice: board().voice ?? 'Kore' }) }
        : { exitCode: 1, stderr: 'Azure 要 AZURE_SPEECH_KEY 與 AZURE_SPEECH_REGION：到 Azure 入口網站建立「語音服務」資源' },
  })
  await begin($)
  await writeBoth($, fs, { ...NARR_BOARD, voice: 'Achird' }, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)

  expect((await ui.find({ type: 'Button', key: 'tts-gemini' }))?.text).toBe('● Gemini')
  expect((await ui.find({ type: 'Button', key: 'tts-azure' }))?.text).toBe('○ Azure')
  expect((await ui.find({ type: 'Button', key: 'tts-fish' }))?.text).toBe('○ Fish Audio')

  await ui.press({ key: 'tts-azure' })
  await ui.redraw()
  expect(board().tts).toBe('azure')
  expect(board().voice).toBeUndefined()
  // 沒有金鑰：顯示怎麼申請、不給生成配音，但供應商與聲音按鈕還在，可以換回來
  expect(await ui.find({ type: 'Text', text: /AZURE_SPEECH_KEY/ })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'narrate' })).toBeFalsy()
  expect((await ui.find({ type: 'Button', key: 'voice-zh-TW-HsiaoChenNeural' }))?.text).toBe('● HsiaoChen 女聲')
  expect((await ui.find({ type: 'Button', key: 'voice-zh-TW-YunJheNeural' }))?.text).toBe('○ YunJhe 男聲')
  expect(await ui.find({ type: 'Button', key: 'voice-Kore' })).toBeFalsy()

  // Fish Audio 沒有內建聲音：說明用 FISH_VOICE
  await ui.press({ key: 'tts-fish' })
  await ui.redraw()
  expect(board().tts).toBe('fish')
  expect(await ui.find({ type: 'Text', text: /FISH_VOICE/ })).toBeTruthy()

  await ui.press({ key: 'tts-gemini' })
  await ui.redraw()
  expect(board().tts).toBe('gemini')
  expect((await ui.find({ type: 'Button', key: 'voice-Kore' }))?.text).toBe('● Kore 女聲')
  await ui.unmount()
})

test('口述簡報：④ 按的聲音不是分鏡表 tts 那一家的就不寫（同一個畫面連按 Azure 再按 Achird；Claude 改了 tts、面板還沒重讀）', async ($, on) => {
  const fs = fakeFs(on)
  const board = () => JSON.parse(fs.files.get('docs/demo/storyboard.json')?.text ?? '{}') as { tts?: string; voice?: string }
  engine(on, fs, {
    narrate: () => ({ exitCode: 0, stdout: JSON.stringify({ ...JSON.parse(DRY_DONE), provider: board().tts ?? 'gemini', voice: board().voice ?? 'Kore' }) }),
  })
  await begin($)
  await writeBoth($, fs, NARR_BOARD, NARR_SCRIPT)
  const ui = await $.ui.mount(PANE)

  // 兩次按下排進同一個佇列，第二次跑的時候分鏡表已經是 Azure
  await Promise.all([ui.press({ key: 'tts-azure' }), ui.press({ key: 'voice-Achird' })])
  expect(board().tts).toBe('azure')
  expect(board().voice).toBeUndefined()

  fs.put('docs/demo/storyboard.json', JSON.stringify({ ...board(), tts: 'gemini' }))
  await ui.redraw()
  await ui.press({ key: 'voice-zh-TW-YunJheNeural' })
  expect(board().voice).toBeUndefined()
  await ui.unmount()
})
