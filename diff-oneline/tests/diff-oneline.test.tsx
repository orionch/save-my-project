import { test, expect } from 'claude-code/testing'

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

const EDIT_OUTPUT = {
  filePath: 'C:/x/a.txt',
  oldString: 'a',
  newString: 'b\nc',
  originalFile: 'a\n',
  structuredPatch: [
    { oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-a', '+b', '+c'] },
  ],
  userModified: false,
  replaceAll: false,
}

const WRITE_CREATE = {
  type: 'create',
  filePath: 'C:/x/new.txt',
  content: 'one\ntwo\nthree\n',
  structuredPatch: [],
  originalFile: null,
}

// /tools toggles; run it until the session is in the full view.
const fullView = async ($: any) => {
  for (let i = 0; i < 2; i++) {
    const r = await $.command.run({ command: 'tools', args: '' } as never)
    if (/full view/.test((r as { text?: string })?.text ?? '')) return
  }
  throw new Error('/tools never reached the full view')
}

test('result block is empty while one-line rows are on', async $ => {
  const ui = await $.ui.mount({
    plugin: 'diff-oneline',
    surface: 'terminal',
    component: 'ToolResult',
    props: { tool_use_id: 't0', tool: 'Bash', output: { stdout: 'hello', stderr: '' }, isErrored: false },
  })
  expect(await ui.find({ type: 'Text', text: /hello/ })).toBeUndefined()
  await ui.unmount()
})

test('Edit result draws as one line on every surface (full view)', async $ => {
  await fullView($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({
      plugin: 'diff-oneline',
      surface,
      component: 'ToolResult',
      props: { tool_use_id: 't1', tool: 'Edit', output: EDIT_OUTPUT, isErrored: false },
    })
    expect(await ui.find({ type: 'Text', text: /\+2 -1/ })).toBeDefined()
    await ui.unmount()
  }
})

test('new file from Write draws its line count (full view)', async $ => {
  await fullView($)
  const ui = await $.ui.mount({
    plugin: 'diff-oneline',
    surface: 'terminal',
    component: 'ToolResult',
    props: { tool_use_id: 't2', tool: 'Write', output: WRITE_CREATE, isErrored: false },
  })
  expect(await ui.find({ type: 'Text', text: /new file, 3 lines/ })).toBeDefined()
  await ui.unmount()
})

test('errored and non-file results are left to the engine (full view)', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await fullView($)
  const ui = await $.ui.mount({
    plugin: 'diff-oneline',
    surface: 'terminal',
    component: 'ToolResult',
    props: { tool_use_id: 't3', tool: 'Edit', output: EDIT_OUTPUT, isErrored: true },
  })
  expect(await ui.find({ type: 'Text', text: /\+2 -1/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /engine/ })).toBeDefined()
  await ui.unmount()
})
