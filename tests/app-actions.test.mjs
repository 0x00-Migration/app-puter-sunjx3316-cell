import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createActions } from '../desktop/runtime/app-actions.mjs'

function fixture() {
  const calls = []
  const controls = {
    name: { textContent: 'notes.txt' },
    content: { value: 'Seed\n', dispatchEvent: () => calls.push('input') },
    save: { disabled: true, click: () => { controls.status.textContent = '已保存' } },
    status: { textContent: '已载入 · UTF-8' },
  }
  const editor = { getClientRects: () => [{}], querySelector: (selector) => controls[selector.split('"')[1]] }
  const row = { getAttribute: (name) => ({ 'data-name': 'notes.txt', 'data-path': '/local/Work/notes.txt', 'data-is_dir': '0' })[name] }
  const view = { currentPath: '/local/Work', renderDirectory: async (path) => calls.push(['refresh', path]) }
  const win = {
    user: { username: 'local', is_temp: false },
    document: { querySelector: () => editor, querySelectorAll: () => [row] },
    dashboard_object: view,
    puter: { fs: {
      mkdir: async (details) => { calls.push(['mkdir', details]); return { name: details.path.split('/').at(-1) } },
      rename: async (details) => { calls.push(['rename', details]); return { name: details.newName } },
    } },
  }
  return { win, controls, calls, actions: createActions(win) }
}

test('file operations stay in the open personal folder and refresh its original listing', async () => {
  const { win, calls, actions } = fixture()
  assert.deepEqual(await actions.create_folder({ name: '新资料' }), { ok: true, output: { name: '新资料' } })
  assert.deepEqual(await actions.rename_file({ name: 'notes.txt', new_name: 'updated.txt' }),
    { ok: true, output: { name: 'updated.txt' } })
  assert.deepEqual(calls, [
    ['mkdir', { path: '/local/Work/新资料', overwrite: false, dedupeName: false }], ['refresh', '/local/Work'],
    ['rename', { path: '/local/Work/notes.txt', newName: 'updated.txt' }], ['refresh', '/local/Work'],
  ])
  assert.equal((await actions.create_folder({ name: '../elsewhere' })).error.code, 'invalid_argument')
  assert.equal((await actions.rename_file({ name: 'gone.txt', new_name: 'next.txt' })).error.code, 'not_found')
  win.dashboard_object.currentPath = '/another-user/Work'
  assert.equal((await actions.create_folder({ name: 'private' })).error.code, 'wrong_folder')
  win.user.is_temp = true
  assert.equal((await actions.create_folder({ name: 'private' })).error.code, 'sign_in_required')
  assert.equal(calls.length, 4)
})

test('append uses the open editor save control and protects existing drafts', async () => {
  const { controls, calls, actions } = fixture()
  controls.status.textContent = '有未保存的更改'
  assert.equal((await actions.append_text({ name: 'notes.txt', text: 'Tail' })).error.code, 'unsaved_draft')
  assert.equal(controls.content.value, 'Seed\n')
  controls.status.textContent = '已载入 · UTF-8'
  controls.content.dispatchEvent = () => { calls.push('input'); controls.save.disabled = false }
  assert.deepEqual(await actions.append_text({ name: 'notes.txt', text: 'Tail' }),
    { ok: true, output: { name: 'notes.txt' } })
  assert.equal(controls.content.value, 'Seed\nTail')
  assert.deepEqual(calls, ['input'])
})
