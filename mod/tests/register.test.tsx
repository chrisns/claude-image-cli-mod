import { describe, expect, mock, test } from 'claude-code/testing'

// The hooks module end to end: a tool row is drawn through the plugin, with the
// image helper (bin/render.py) and the system's `open` answered by the test.

const ESC = '\u001b'
const BEL = '\u0007'
// A 1x1 PNG.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const name = (text: string) => btoa(text)
const image = (file = 'earth.jpg', args = 'inline=1') => `${ESC}]1337;File=${args};name=${name(file)}:${PNG}${BEL}`

const STORED = {
  ok: true,
  path: '/cache/abc.png',
  named: '/cache/named/abc/earth.jpg',
  format: 'PNG',
  width: 800,
  height: 400,
  frames: 1,
  bytes: 70,
}

type Run = { argv: readonly string[]; init?: { stdin?: string } }
type Helper = {
  calls: string[][]
  opened: string[][]
  fail?: (command: string) => string | undefined
  noMermaid?: boolean
  noPillow?: boolean
  /** Frames the inspected image has: more than one is an animation. */
  frames?: number
  /** Milliseconds a command takes, as the plugin's clock reads them. */
  slow?: (command: string) => number
  clock: ReturnType<typeof mock.clock>
  /** How far the commands have moved the plugin's clock past the mocked one. */
  spent: number
}

/** Answer every process the plugin runs: render.py's commands, and `open`. */
function world(on: any, helper: Partial<Helper> = {}): Helper {
  const state = { calls: [], opened: [], ...helper, spent: 0 } as Helper
  // The plugin reads the mocked time plus what the commands spent. A command
  // that waited on the mocked clock would never end: an advance waits for the
  // draws under way, and a draw would wait for the advance.
  state.clock = mock.clock((event: string, handler: (...args: unknown[]) => unknown) =>
    on(event, event !== 'clock.now' ? handler : async (...args: unknown[]) => {
      const answer = (await handler(...args)) as { value: number }

      return { ...answer, value: answer.value + state.spent }
    }),
  )

  on('process.run', async (_$: unknown, e: Run) => {
    const [program, , command = '', ...rest] = e.argv

    if (program === 'open' || program === 'xdg-open') {
      // The helper opens files: the mod never runs a system opener itself.
      throw new Error(`the mod ran ${program} itself`)
    }

    if (command === 'open') {
      state.opened.push([...rest])
    }

    state.calls.push([command, ...rest])
    state.spent += state.slow?.(command) ?? 0

    const failure = state.fail?.(command)

    if (failure !== undefined) {
      return { value: { exitCode: 1, stdout: JSON.stringify({ ok: false, error: failure }), stderr: '' } }
    }

    const value = (key: string) => rest[rest.indexOf(key) + 1]
    let reply: unknown

    if (command === 'mermaid') {
      reply = { ...STORED, path: '/cache/diagram.png', named: '/cache/named/d/flowchart.png', kind: 'flowchart' }
    } else if (command === 'mermaid-check') {
      reply = { ok: true, mmdc: state.noMermaid ? null : '/usr/local/bin/mmdc', browser: null, pillow: !state.noPillow }
    } else if (command === 'model') {
      reply = {
        ...STORED,
        path: '/cache/views.png',
        named: '/cache/named/v/part views.png',
        model: rest[0],
        triangles: 1108,
        size: [45, 10, 6],
        ...(rest.includes('--data') ? { data: PNG } : {}),
      }
    } else if (command === 'frames') {
      const kind = value('--as')
      const count = state.frames ?? 1
      reply = {
        ok: true,
        loop: 0,
        frames: count < 2 ? [] : Array.from({ length: count }, (_, at) => (kind === 'png' ? { path: `/cache/frames/f.${at}.png`, duration: 80 } : { cells: `cells-${at}`, duration: 80 })),
      }
    } else if (command === 'inspect') {
      reply = { ...STORED, frames: state.frames ?? 1 }
    } else if (command === 'cell') {
      reply = { ok: true, width: 8, height: 16 }
    } else if (command === 'png') {
      reply = { ok: true, path: '/cache/abc.box.png' }
    } else if (command === 'scan') {
      reply = { ok: true, images: [{ ...STORED, args: 'inline=1' }, { ...STORED, path: '/cache/def.png', args: 'inline=1' }] }
    } else if (command === 'cells') {
      const count = Number(value('--columns')) * Number(value('--rows'))
      const words = new Uint32Array(count * 3)

      for (let cell = 0; cell < count; cell++) {
        words.set([0x2588, 0xff8800, 0x01000000], cell * 3)
      }

      reply = { ok: true, cells: new Uint8Array(words.buffer).toBase64() }
    }

    return { value: { exitCode: 0, stdout: `${JSON.stringify(reply)}\n`, stderr: '' } }
  })

  return state
}

/** Stands in for the engine's own row, and keeps the output it was asked to draw. */
function engineRow(on: any) {
  const drawn: unknown[] = []

  on('ui.render', (_$: unknown, e: { component: string; props: { output?: unknown; isExpanded?: boolean } }) => {
    drawn.push(e.component === 'ToolGroup' ? e.props.isExpanded : e.props.output)
    return { type: 'Text', props: {}, children: ['engine row'] }
  })

  return drawn
}

const VIEWPORT = { columns: 100, rows: 40 }
const bash = (stdout: string, extra: Record<string, unknown> = {}) => ({
  tool_use_id: 'row-1',
  tool: 'Bash',
  output: { stdout, stderr: '', ...extra },
  isErrored: false,
})
const mountRow = ($: any, props: unknown, surface = 'terminal') =>
  $.ui.mount({ plugin: 'inline-images', surface, component: 'ToolResult', props, requestId: 'row-1', viewport: VIEWPORT })

describe('a Bash result that printed an image', () => {
  test('draws the picture, a click layer and a caption link, and hides the data', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    world(on)
    const rows = engineRow(on)
    const ui = await mountRow($, bash(`${image()}\n`))

    expect(await ui.find({ type: 'Raster' })).toBeDefined()
    expect((await ui.find({ type: 'Client' }))?.key).toBe('inline-click-row-1-0')

    const link = await ui.find({ type: 'Link' })
    expect(link?.props.href).toBe('file:///cache/named/abc/earth.jpg')
    expect(link?.text).toContain('earth.jpg')
    expect(rows).toEqual([{ stdout: '(inline image)', stderr: '' }])
  })

  test('a click opens the stored copy, never a path the click layer sends', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const ui = await mountRow($, bash(image()))

    await ui.post({ open: '/etc/passwd' })
    expect(helper.opened).toEqual([])

    await ui.pointer({ type: 'down', x: 2, y: 1, button: 'left' })
    await ui.pointer({ type: 'up', x: 2, y: 1, button: 'left' })
    expect(helper.opened).toEqual([['/cache/named/abc/earth.jpg']])
  })

  test('a click that ends outside the picture opens nothing', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const ui = await mountRow($, bash(image()))

    await ui.resize({ columns: 10, rows: 5 })
    await ui.pointer({ type: 'down', x: 2, y: 1, button: 'left' })
    await ui.pointer({ type: 'up', x: 40, y: 1, button: 'left' })
    expect(helper.opened).toEqual([])
  })

  test('a helper failure is tried once more, then shown as a dim line', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on, { fail: command => (command === 'inspect' ? 'no image decoder' : undefined) })
    engineRow(on)
    const ui = await mountRow($, bash(image()))

    expect((await ui.find({ type: 'Text', text: /no preview: no image decoder/ }))?.text).toContain('earth.jpg')
    expect(helper.calls.filter(([command]) => command === 'inspect')).toHaveLength(2)
  })

  test('a cell size check killed by a redraw is asked again at the next draw', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    let killed = 0
    const helper = world(on, { fail: command => (command === 'cell' && killed++ === 0 ? '$.process.run(python3) aborted' : undefined) })
    engineRow(on)
    await mountRow($, bash(image()))
    await $.ui.mount({ plugin: 'inline-images', surface: 'terminal', component: 'ToolResult', props: bash(image()), requestId: 'row-2', viewport: VIEWPORT })
    await $.ui.mount({ plugin: 'inline-images', surface: 'terminal', component: 'ToolResult', props: bash(image()), requestId: 'row-3', viewport: VIEWPORT })

    expect(helper.calls.filter(([command]) => command === 'cell')).toHaveLength(2)
  })

  test('a slow draw that fails asks for one more draw, not an endless loop of them', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    // Two tries of 450 ms: slower than the 800 ms that asks for a redraw.
    const helper = world(on, {
      fail: command => (command === 'inspect' ? 'no image decoder' : undefined),
      slow: command => (command === 'inspect' ? 450 : 0),
    })
    engineRow(on)
    await mountRow($, bash(image()))

    for (let step = 0; step < 5; step++) {
      await helper.clock.advance(200)
    }

    // The first draw (an attempt and its retry), then the one redraw it asked for.
    expect(helper.calls.filter(([command]) => command === 'inspect')).toHaveLength(4)
  })

  test('a row drawn again asks the helper for its box only once', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    await mountRow($, bash(image()))
    const again = await $.ui.mount({ plugin: 'inline-images', surface: 'terminal', component: 'ToolResult', props: bash(image()), requestId: 'row-2', viewport: VIEWPORT })

    expect(await again.find({ type: 'Raster' })).toBeDefined()
    expect(helper.calls.filter(([command]) => command === 'cells')).toHaveLength(1)
  })

  test('an errored row is left alone', async ($, on) => {
    const helper = world(on)
    const rows = engineRow(on)
    await mountRow($, { ...bash(image()), isErrored: true })

    expect(helper.calls).toEqual([])
    expect(rows[0]).toEqual({ stdout: image(), stderr: '' })
  })

  test('a download (inline=0) is not drawn and keeps a note', async ($, on) => {
    const helper = world(on)
    const rows = engineRow(on)
    const ui = await mountRow($, bash(image('report.png', 'inline=0')))

    expect(await ui.find({ type: 'Raster' })).toBeUndefined()
    expect(helper.calls).toEqual([])
    expect(rows[0]).toEqual({ stdout: '[file download: report.png, 70 B, not shown]', stderr: '' })
  })

  test('shell integration codes (OSC 1337 but no image) cost nothing', async ($, on) => {
    const helper = world(on)
    const rows = engineRow(on)
    const text = `${ESC}]1337;CurrentDir=/tmp${BEL}ok`
    await mountRow($, bash(text))

    expect(helper.calls).toEqual([])
    expect(rows[0]).toEqual({ stdout: text, stderr: '' })
  })
})

describe('renderers', () => {
  test('kitty draws real pixels with an Image', async ($, on) => {
    mock.env(on, { TERM: 'xterm-kitty' })
    world(on)
    engineRow(on)
    const ui = await mountRow($, bash(image()))

    expect((await ui.find({ type: 'Image' }))?.props.source).toEqual({ file: '/cache/abc.box.png', format: 'png' })
    expect(await ui.find({ type: 'Raster' })).toBeUndefined()
  })

  test('renderer cells draws cells even in kitty', { options: { renderer: 'cells' } }, async ($, on) => {
    mock.env(on, { TERM: 'xterm-kitty' })
    world(on)
    engineRow(on)
    const ui = await mountRow($, bash(image()))

    expect(await ui.find({ type: 'Raster' })).toBeDefined()
  })

  test('iTerm2 cells carry the overlay marker', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t0p0:ABC' })
    const helper = world(on)
    engineRow(on)
    await mountRow($, bash(image()))

    expect(helper.calls.find(([command]) => command === 'cells')).toContain('--marker')
  })

  test('other terminals get no marker', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    await mountRow($, bash(image()))

    expect(helper.calls.find(([command]) => command === 'cells')).not.toContain('--marker')
  })
})

describe('limits', () => {
  test('one row draws at most 16 pictures and says how many it left out', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const many = Array.from({ length: 20 }, (_, index) => image(`${index}.png`)).join('\n')
    const ui = await mountRow($, bash(many))

    expect(await ui.findAll({ type: 'Raster' })).toHaveLength(16)
    expect((await ui.find({ type: 'Text', text: /4 more inline images not shown/ })) !== undefined).toBe(true)
    expect(helper.calls.filter(([command]) => command === 'inspect').length).toBeLessThanOrEqual(16)
  })
})

describe('large outputs', () => {
  test('a cut output is read from its saved file, and the row counts every picture', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    const rows = engineRow(on)
    const cut = `${ESC}]1337;MultipartFile=inline=1${BEL}${ESC}]1337;FilePart=AAAA`
    const ui = await mountRow($, bash(cut, { persistedOutputPath: '/tmp/out.txt' }))

    expect(await ui.findAll({ type: 'Raster' })).toHaveLength(2)
    expect(helper.calls.filter(([command]) => command === 'scan')).toEqual([['scan', '/tmp/out.txt']])
    expect((rows[0] as { stdout: string }).stdout).toBe('(2 inline images)')
  })

  test('a picture whose stored copy was pruned is scanned again', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    let pruned = true
    const helper = world(on, {
      fail: command => {
        if (command === 'cells' && pruned) {
          pruned = false
          return 'the stored image is gone'
        }

        return undefined
      },
    })
    engineRow(on)
    const cut = `${ESC}]1337;MultipartFile=inline=1${BEL}${ESC}]1337;FilePart=AAAA`
    const ui = await mountRow($, bash(cut, { persistedOutputPath: '/tmp/out.txt' }))

    expect(await ui.findAll({ type: 'Raster' })).toHaveLength(2)
    expect(helper.calls.filter(([command]) => command === 'scan')).toHaveLength(2)
  })
})

// Claude Code 2.1.337 on draws the row from the text the model was handed: the
// image data is already cut out by the mod's own session.append.
describe('a row drawn from the stripped output', () => {
  const note = (key: string) => `[inline image: earth.jpg, 70 B, data left out; the user sees a preview if their terminal can draw it; kept as ${key}]`

  test('reads the images kept under the key its note names', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    const rows = engineRow(on)
    const ui = await mountRow($, bash(note('0123456789abcdef')))

    expect(await ui.findAll({ type: 'Raster' })).toHaveLength(2)
    expect(helper.calls.filter(([command]) => command === 'scan')).toEqual([['scan', '--stash', '0123456789abcdef']])
    expect(rows[0]).toEqual({ stdout: note('0123456789abcdef'), stderr: '' })
  })

  test('in a folded group too', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    world(on)
    engineRow(on)
    const ui = await $.ui.mount({
      plugin: 'inline-images',
      surface: 'terminal',
      component: 'ToolGroup',
      props: { calls: [bash(note('0123456789abcdef'))], isExpanded: false },
      requestId: 'group-1',
      viewport: VIEWPORT,
    })

    expect(await ui.findAll({ type: 'Raster' })).toHaveLength(2)
  })

  test('a cut output reads the file the tool saved', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const stripped = '<persisted-output>\nPreview (first 2KB):\n[inline image data left out here; the user sees a preview if their terminal can draw it]'
    const ui = await mountRow($, bash(stripped, { persistedOutputPath: '/tmp/out.txt' }))

    expect(await ui.findAll({ type: 'Raster' })).toHaveLength(2)
    expect(helper.calls.filter(([command]) => command === 'scan')).toEqual([['scan', '/tmp/out.txt']])
  })

  test('kept images that are gone are not asked for again at every draw', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on, { fail: command => (command === 'scan' ? 'the saved output is missing or too large' : undefined) })
    engineRow(on)
    await mountRow($, bash(note('fedcba9876543210')))
    await $.ui.mount({ plugin: 'inline-images', surface: 'terminal', component: 'ToolResult', props: bash(note('fedcba9876543210')), requestId: 'row-2', viewport: VIEWPORT })

    expect(helper.calls.filter(([command]) => command === 'scan')).toHaveLength(1)
  })

  test('a note without a key, from an older session, draws nothing and costs nothing', async ($, on) => {
    const helper = world(on)
    engineRow(on)
    const ui = await mountRow($, bash('[inline image: earth.jpg, 70 B, data left out; the user sees a preview if their terminal can draw it]'))

    expect(await ui.find({ type: 'Raster' })).toBeUndefined()
    expect(helper.calls).toEqual([])
  })
})

describe('the result line of a tool row', () => {
  test('a cut output counts the pictures of its saved file', async ($, on) => {
    world(on)
    const rows = engineRow(on)
    const cut = `${ESC}]1337;MultipartFile=inline=1${BEL}${ESC}]1337;FilePart=AAAA`
    const props = {
      tool_use_id: 'row-1',
      tool: 'Bash',
      input: {},
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      output: { stdout: cut, stderr: '', persistedOutputPath: '/tmp/out.txt' },
    }
    await $.ui.mount({ plugin: 'inline-images', surface: 'terminal', component: 'ToolUse', props, viewport: VIEWPORT })

    expect((rows[0] as { stdout: string }).stdout).toBe('(2 inline images)')
  })
})

describe('delivered files', () => {
  test('an image that SendUserFile delivered is drawn from a copy of the file', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const props = {
      tool_use_id: 'row-1',
      tool: 'SendUserFile',
      isErrored: false,
      output: { attachments: [{ path: '/Users/me/photo.jpg', size: 9, isImage: true, media_type: 'image/jpeg' }] },
    }
    const ui = await mountRow($, props)

    expect(await ui.find({ type: 'Raster' })).toBeDefined()
    expect(helper.calls.find(([command]) => command === 'inspect')).toEqual([
      'inspect',
      '--file',
      '/Users/me/photo.jpg',
      '--name',
      'photo.jpg',
    ])
  })
})

describe('animations', () => {
  const gifRow = { tool_use_id: 'row-1', tool: 'Bash', output: { stdout: `${image('spin.gif')}\n`, stderr: '' }, isErrored: false }
  const blits = (on: any) => {
    const seen: Record<string, unknown>[] = []
    on('ui.blit', (_$: unknown, e: Record<string, unknown>) => {
      seen.push(e)
      return { value: {} }
    })
    return seen
  }

  test('a GIF plays in the block preview, frame after frame', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on, { frames: 3 })
    engineRow(on)
    const seen = blits(on)
    await mountRow($, gifRow)
    await helper.clock.advance(300)

    expect(helper.calls.find(([command]) => command === 'frames')?.slice(0, 4)).toEqual(['frames', '/cache/abc.png', '--as', 'cells'])
    expect(seen.map(blit => blit.cells)).toEqual(['cells-1', 'cells-2', 'cells-0'])
    expect(seen[0]).toMatchObject({ requestId: 'row-1', key: 'inline-image-0' })
  })

  test('in kitty or Ghostty each frame is a PNG swapped into the Image', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'ghostty', TERM: 'xterm-ghostty' })
    const helper = world(on, { frames: 2 })
    engineRow(on)
    const seen = blits(on)
    await mountRow($, gifRow)
    await helper.clock.advance(200)

    expect(helper.calls.find(([command]) => command === 'frames')?.slice(0, 4)).toEqual(['frames', '/cache/abc.png', '--as', 'png'])
    expect(seen[0]).toMatchObject({ key: 'inline-image-0', source: { file: '/cache/frames/f.1.png', format: 'png' } })
  })

  test('under the WezTerm overlay the cells stay still: the overlay plays the GIF', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'WezTerm', WEZTERM_PANE: '3' })
    const helper = world(on, { frames: 3 })
    engineRow(on)
    const seen = blits(on)
    await mountRow($, gifRow)
    await helper.clock.advance(300)

    expect(helper.calls.some(([command]) => command === 'frames')).toBe(false)
    expect(seen).toEqual([])
  })

  test('it stops when the element is gone', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on, { frames: 3 })
    engineRow(on)
    let count = 0
    on('ui.blit', () => {
      count += 1
      return { value: { deny: 'not mounted' } }
    })
    await mountRow($, gifRow)
    await helper.clock.advance(20000)
    const after = count
    await helper.clock.advance(20000)

    // A few tries while the row may still be coming, then none.
    expect(after).toBeGreaterThan(0)
    expect(count).toBe(after)
  })

  test('a still picture plays nothing', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const seen = blits(on)
    await mountRow($, gifRow)
    await helper.clock.advance(300)

    expect(helper.calls.some(([command]) => command === 'frames')).toBe(false)
    expect(seen).toEqual([])
  })
})

describe('3D models', () => {
  const MODEL_TOOL = 'mcp__inline-images__show_model'

  test('show_model draws the model and hands Claude the picture too', async ($, on) => {
    const helper = world(on)
    const answer = await $.tool.call({ tool: MODEL_TOOL, path: '/work/part.stl' } as never)
    const content = (answer as { result: { type: string; text?: string; data?: string }[] }).result

    expect(helper.calls.find(([command]) => command === 'model')).toEqual(['model', '/work/part.stl', '--up', 'z', '--data'])
    expect(content[0]?.text).toContain('part.stl from four sides')
    expect(content[0]?.text).toContain('45 x 10 x 6 mm, 1,108 triangles')
    // The API's own image block: an MCP-style one ({ data, mimeType }) does not reach the model.
    expect(content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } })
  })

  test('show_model passes on a Y-up model, and refuses a call without a path', async ($, on) => {
    const helper = world(on)
    await $.tool.call({ tool: MODEL_TOOL, path: 'scan.obj', up: 'y' } as never)
    const refused = await $.tool.call({ tool: MODEL_TOOL } as never)

    expect(helper.calls.find(([command]) => command === 'model')).toEqual(['model', 'scan.obj', '--up', 'y', '--data'])
    // A refusal reaches Claude as an error result with this text.
    expect((refused as { deny?: string }).deny).toContain('needs { path }')
  })

  test('a model that will not draw tells Claude why', async ($, on) => {
    world(on, { fail: command => (command === 'model' ? 'part.stl: more than 8000000 triangles' : undefined) })
    const refused = await $.tool.call({ tool: MODEL_TOOL, path: '/work/part.stl' } as never)

    expect((refused as { deny?: string }).deny).toContain('more than 8000000 triangles')
  })

  test('the tool is offered only where Pillow can draw it', async ($, on) => {
    const offered: string[] = []
    on('tool.register', (_$: unknown, e: { name: string }) => {
      offered.push(e.name)
      return { value: { tool: `mcp__inline-images__${e.name}` } }
    })
    on('session.start', (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
    mock.env(on, {})
    world(on, { noPillow: true })
    await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })

    expect(offered).toEqual([])
  })

  test('and offered where it can', async ($, on) => {
    const offered: string[] = []
    on('tool.register', (_$: unknown, e: { name: string }) => {
      offered.push(e.name)
      return { value: { tool: `mcp__inline-images__${e.name}` } }
    })
    on('session.start', (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
    mock.env(on, {})
    world(on)
    await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })

    expect(offered).toEqual(['show_model'])
  })

  test("show_model's row draws the picture from its result", async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const props = {
      tool_use_id: 'row-1',
      tool: MODEL_TOOL,
      isErrored: false,
      output: [{ type: 'text', text: 'The person sees part.stl.' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }],
    }
    const ui = await mountRow($, props)

    expect(await ui.find({ type: 'Raster' })).toBeDefined()
    expect(helper.calls.find(([command]) => command === 'inspect')).toEqual(['inspect', '--name', 'model views.png'])
    expect(helper.calls.some(([command]) => command === 'model')).toBe(false)
  })

  test('a model file that SendUserFile delivered is drawn from four sides', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const props = {
      tool_use_id: 'row-1',
      tool: 'SendUserFile',
      isErrored: false,
      output: { attachments: [{ path: '/work/bracket.3mf', size: 900, isImage: false }] },
    }
    const ui = await mountRow($, props)
    // The model is drawn from a timer, which outlives the render hook.
    await helper.clock.advance(1)

    expect(helper.calls.find(([command]) => command === 'model')).toEqual(['model', '/work/bracket.3mf'])
    expect((await ui.find({ type: 'Link' }))?.text).toContain('bracket.3mf from four sides')
    expect(await ui.find({ type: 'Raster' })).toBeDefined()
  })

  test('a delivered model that will not draw says why, once', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on, { fail: command => (command === 'model' ? 'bracket.3mf: the file holds no triangles' : undefined) })
    engineRow(on)
    const props = {
      tool_use_id: 'row-1',
      tool: 'SendUserFile',
      isErrored: false,
      output: { attachments: [{ path: '/work/bracket.3mf', size: 900, isImage: false }] },
    }
    const ui = await mountRow($, props)
    await helper.clock.advance(1)

    expect((await ui.find({ type: 'Text', text: /bracket\.3mf from four sides, no preview: .*no triangles/ })) !== undefined).toBe(true)
    expect(helper.calls.filter(([command]) => command === 'model')).toHaveLength(1)
  })
})

describe('surfaces', () => {
  test('a desktop row is not drawn by the mod, but its data is still hidden', async ($, on) => {
    const helper = world(on)
    const rows = engineRow(on)
    await mountRow($, bash(image()), 'desktop')

    expect(helper.calls).toEqual([])
    expect((rows[0] as { stdout: string }).stdout).not.toContain(PNG)
  })

  test('a folded group with a picture is unfolded on the terminal only', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    world(on)
    const rows = engineRow(on)
    const group = {
      calls: [{ tool_use_id: 'c1', tool: 'Bash', input: {}, isRunning: false, isErrored: false, isInterrupted: false, output: { stdout: image() } }],
      isActive: false,
      isExpanded: false,
    }

    await $.ui.mount({ plugin: 'inline-images', surface: 'desktop', component: 'ToolGroup', props: group, viewport: VIEWPORT })
    await $.ui.mount({ plugin: 'inline-images', surface: 'terminal', component: 'ToolGroup', props: group, viewport: VIEWPORT })
    expect(rows).toEqual([false, true])
  })
})

const COMPOSE = { model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] }

describe('Mermaid diagrams in replies', () => {
  const reply = (text: string) => ({ text, isFirstOfReply: true })
  const mountReply = ($: any, text: string, surface = 'terminal', requestId = 'msg-1') =>
    $.ui.mount({ plugin: 'inline-images', surface, component: 'AssistantMessage', props: reply(text), requestId, viewport: VIEWPORT })
  // Mounted, then the diagrams rendered from a timer and the row drawn again.
  const mountDrawn = async ($: any, helper: { clock: { advance: (ms: number) => Promise<void> } }, text: string, requestId = 'msg-1') => {
    const ui = await mountReply($, text, 'terminal', requestId)
    await helper.clock.advance(1)
    return ui
  }

  test('a complete diagram is drawn in its place, between the texts', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    const rows = engineRow(on)
    const ui = await mountDrawn($, helper, 'Before.\n```mermaid\nflowchart LR\n  A --> B\n```\nAfter.')

    // A reply's row paints no Raster: the cells come as runs of coloured text.
    expect(await ui.find({ type: 'Raster' })).toBeUndefined()
    const runs = await ui.findAll({ type: 'Text', text: /^\u2588+$/ })
    expect(runs.some((run: { props: Record<string, unknown> }) => run.props.color === '#ff8800')).toBe(true)
    expect((await ui.find({ type: 'Link' }))?.text).toContain('flowchart diagram')
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('After.')
    expect(helper.calls.find(([command]) => command === 'mermaid')).toEqual(['mermaid', '--theme', 'default'])
    // Drawn first with a short line while the diagram renders, then with the picture.
    expect(rows.length).toBeGreaterThanOrEqual(1)
  })

  test('a diagram that will not draw shows its source and the reason', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on, { fail: command => (command === 'mermaid' ? 'Mermaid: syntax error in this flowchart diagram' : undefined) })
    engineRow(on)
    const ui = await mountDrawn($, helper, '```mermaid\nflowchart LR\n  A -->\n```')

    expect((await ui.find({ type: 'Markdown' }))?.props.text).toContain('A -->')
    expect((await ui.find({ type: 'Text', text: /not drawn: Mermaid: syntax error/ })) !== undefined).toBe(true)
  })

  test('a diagram that will not draw is not sent to Mermaid again at each redraw', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on, { fail: command => (command === 'mermaid' ? 'Mermaid: syntax error' : undefined) })
    engineRow(on)
    const text = '```mermaid\nflowchart LR\n  A -->\n```'
    await mountDrawn($, helper, text, 'msg-1')
    await mountReply($, text, 'terminal', 'msg-2')
    const ui = await mountReply($, text, 'terminal', 'msg-3')

    expect(helper.calls.filter(([command]) => command === 'mermaid')).toHaveLength(1)
    expect((await ui.find({ type: 'Text', text: /not drawn: Mermaid: syntax error/ })) !== undefined).toBe(true)
  })

  test('the same diagram twice in one reply is drawn twice, each with its own click layer', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const block = '```mermaid\nflowchart LR\n  A --> B\n```'
    const ui = await mountDrawn($, helper, `${block}\nAgain:\n${block}`)
    const layers = await ui.findAll({ type: 'Client' })

    expect(await ui.findAll({ type: 'Link' })).toHaveLength(2)
    expect(new Set(layers.map((layer: { key?: string }) => layer.key)).size).toBe(2)
  })

  test('past 16 diagrams in one reply, the rest stay as their source', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    const helper = world(on)
    engineRow(on)
    const blocks = Array.from({ length: 18 }, (_, index) => `\`\`\`mermaid\nflowchart LR\n  A${index} --> B\n\`\`\``)
    const ui = await mountDrawn($, helper, blocks.join('\n'))
    const texts = (await ui.findAll({ type: 'Markdown' })).map((markdown: { props: { text: string } }) => markdown.props.text).join('\n')

    expect(await ui.findAll({ type: 'Link' })).toHaveLength(16)
    expect(texts).toContain('A16 --> B')
    expect(texts).toContain('A17 --> B')
    expect(texts).not.toContain('A15 --> B')
    expect((await ui.find({ type: 'Text', text: /not shown/ })) === undefined).toBe(true)
  })

    test('a render killed by a redraw is not a failure: the next draw renders it', async ($, on) => {
    mock.env(on, { TERM_PROGRAM: 'Apple_Terminal' })
    let killed = 0
    const helper = world(on, { fail: command => (command === 'mermaid' && killed++ === 0 ? '$.process.run(python3) aborted' : undefined) })
    engineRow(on)
    const text = '```mermaid\nflowchart LR\n  A --> B\n```'
    await mountDrawn($, helper, text, 'msg-1')
    const ui = await mountDrawn($, helper, text, 'msg-2')

    expect(helper.calls.filter(([command]) => command === 'mermaid')).toHaveLength(2)
    expect(await ui.find({ type: 'Text', text: /not drawn/ })).toBeUndefined()
    expect((await ui.find({ type: 'Link' }))?.text).toContain('flowchart diagram')
  })

test('a diagram still being written is left to the engine', async ($, on) => {
    const helper = world(on)
    engineRow(on)
    const ui = await mountReply($, 'Drawing:\n```mermaid\nflowchart LR')

    expect(await ui.find({ type: 'Raster' })).toBeUndefined()
    expect(helper.calls).toEqual([])
  })

  test('mermaid off leaves replies alone', { options: { mermaid: false } }, async ($, on) => {
    const helper = world(on)
    engineRow(on)
    await mountReply($, '```mermaid\nflowchart LR\n  A --> B\n```')

    expect(helper.calls).toEqual([])
  })

  test('Claude is told it can draw diagrams when mmdc is there', async ($, on) => {
    world(on)
    on('process.spawn', async function* () {
      yield { stream: 'stdout', text: '' }
    })
    on('prompt.compose', () => ({ sections: [{ id: 'base', text: 'You are Claude.', scope: 'shared' }] }))
    on('session.start', (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
    mock.env(on, {})
    await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
    const { sections } = await $.prompt.compose(COMPOSE as never)

    expect(sections.map((section: { id: string }) => section.id)).toEqual(['base', 'inline-images:mermaid'])
  })

  test('and not told when mmdc is missing', async ($, on) => {
    world(on, { noMermaid: true })
    on('prompt.compose', () => ({ sections: [{ id: 'base', text: 'You are Claude.', scope: 'shared' }] }))
    on('session.start', (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
    mock.env(on, {})
    await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
    const { sections } = await $.prompt.compose(COMPOSE as never)

    expect(sections.map((section: { id: string }) => section.id)).toEqual(['base'])
  })
})

describe('the iTerm2 overlay', () => {
  const ITERM = { TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t0p0:ABC' }

  /** Start a session whose overlay writes `lines`, and collect the toasts. */
  async function start($: any, on: any, lines: object[], stored: Record<string, unknown> = {}) {
    const helper = world(on)
    const toasts: string[] = []
    const store: Record<string, unknown> = { ...stored }
    mock.env(on, ITERM)
    // The plugin's own store, in memory, kept where the test can read what was written.
    on('store.get', (_$: unknown, e: { key: string }) => ({ value: store[e.key] }))
    on('store.set', (_$: unknown, e: { key: string; value: unknown }) => {
      store[e.key] = e.value
      return { value: undefined }
    })
    on('ui.toast', (_$: unknown, e: { text: string }) => {
      toasts.push(e.text)
      return { value: undefined }
    })
    on('ui.log', () => ({ value: undefined }))
    on('process.spawn', async function* () {
      yield { stream: 'stdout', text: lines.map(line => `${JSON.stringify(line)}\n`).join('') }
      return { value: { code: 0, signal: null } }
    })
    on('session.start', (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
    await helper.clock.settle()

    return { toasts, store }
  }

  const missing = { ok: false, error: 'the iterm2 Python module is not installed for Python 3.15' }

  test('once live, it is remembered', async ($, on) => {
    const { store, toasts } = await start($, on, [{ ok: true, ready: true }])

    expect(store['overlayWorked:iTerm2']).toBe(true)
    // The overlay then ended (the test's child exits): that is said, as before.
    expect(toasts).toEqual([expect.stringContaining('the iTerm2 overlay stopped')])
  })

  test('a failure after it worked in an earlier session says so', async ($, on) => {
    const { toasts } = await start($, on, [missing], { 'overlayWorked:iTerm2': true })

    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toContain('worked before')
    expect(toasts[0]).toContain('Python 3.15')
  })

  test('a setup never done stays quiet in auto mode', async ($, on) => {
    const { toasts } = await start($, on, [missing])

    expect(toasts).toEqual([])
  })
})
