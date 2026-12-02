import { test, expect } from 'claude-code/testing'
import { cellWidth, fit } from '../hooks/register.js'

const row = (tool: string, input: unknown, extra: Record<string, unknown> = {}) => ({
  tool_use_id: `t-${tool}`,
  tool,
  input,
  isRunning: false,
  isErrored: false,
  isInterrupted: false,
  output: { stdout: 'line1\nline2\nline3', stderr: '', interrupted: false },
  ...extra,
})

test('Bash row draws its description, not the command or output', async $ => {
  const ui = await $.ui.mount({
    plugin: 'diff-oneline',
    surface: 'terminal',
    component: 'ToolUse',
    props: row('Bash', { command: 'cd /c/x && ls -la | head', description: 'list the folder' }),
  })
  expect(await ui.find({ type: 'Text', text: /list the folder/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /ls -la/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /line2/ })).toBeUndefined()
  await ui.unmount()
})

test('Read row draws the file name', async $ => {
  const ui = await $.ui.mount({
    plugin: 'diff-oneline',
    surface: 'terminal',
    component: 'ToolUse',
    props: row('Read', { file_path: 'C:\\proj\\src\\meter.py' }, { output: {} }),
  })
  expect(await ui.find({ type: 'Text', text: /meter\.py/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /proj/ })).toBeUndefined()
  await ui.unmount()
})

test('errored row shows the first line of the error', async $ => {
  const ui = await $.ui.mount({
    plugin: 'diff-oneline',
    surface: 'terminal',
    component: 'ToolUse',
    props: row('Bash', { command: 'x', description: 'try it' }, { isErrored: true, output: '\nusage: x [-h]\nmore' }),
  })
  expect(await ui.find({ type: 'Text', text: /usage: x \[-h\]/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /more/ })).toBeUndefined()
  await ui.unmount()
})

test('Edit row carries its +added -removed', async $ => {
  const ui = await $.ui.mount({
    plugin: 'diff-oneline',
    surface: 'terminal',
    component: 'ToolUse',
    props: row('Edit', { file_path: 'C:/x/a.txt', old_string: 'a', new_string: 'b' }, {
      output: { filePath: 'C:/x/a.txt', structuredPatch: [{ lines: ['-a', '+b', '+c'] }] },
    }),
  })
  expect(await ui.find({ type: 'Text', text: /\+2 -1/ })).toBeDefined()
  await ui.unmount()
})

test('TodoWrite and interrupted rows are left to the engine', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  for (const props of [
    row('TodoWrite', { todos: [] }),
    row('Bash', { command: 'x', description: 'cut off' }, { isInterrupted: true }),
  ]) {
    const ui = await $.ui.mount({ plugin: 'diff-oneline', surface: 'terminal', component: 'ToolUse', props })
    expect(await ui.find({ type: 'Text', text: /engine/ })).toBeDefined()
    await ui.unmount()
  }
})

test('a wide-character tail is measured in cells, so the row still fits one line', async () => {
  expect(cellWidth(' \u00b7 \ud55c\uae00 \ud55c\uae00')).toBe(12)
  expect(cellWidth('Write')).toBe(5)
  // 40 columns: label room = 40 - 5 - 12 - 4 = 19 cells.
  const label = fit('a-very-long-file-name-for-the-test.txt', 40 - cellWidth('Write') - cellWidth(' \u00b7 \ud55c\uae00 \ud55c\uae00') - 4)
  expect(cellWidth(label)).toBeLessThanOrEqual(19)
})
