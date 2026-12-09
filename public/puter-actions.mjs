function reject(code, message) {
  throw Object.assign(new Error(message), { actionCode: code })
}

function fileName(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 255 ||
      value === '.' || value === '..' || /[/\\\u0000-\u001f\u007f]/u.test(value)) {
    reject('invalid_argument', 'Use a single file or folder name without a path.')
  }
  return value
}

export function createActions(win) {
  const account = () => {
    const user = win.user
    if (!user?.username || user.is_temp) reject('sign_in_required', 'Sign in to your Puter account first.')
    return user
  }

  function openFolder(user) {
    const view = win.dashboard_object
    const path = view?.currentPath
    const home = '/' + user.username
    const trash = home + '/Trash'
    if (!win.puter?.fs || !path || view.loadingFolder || path === view.unreadablePath ||
        (path !== home && !path.startsWith(home + '/')) ||
        path === trash || path.startsWith(trash + '/')) {
      reject('wrong_folder', 'Open a folder in your personal Files area first.')
    }
    return { view, path }
  }

  async function refreshFolder(user, view, path) {
    if (win.user?.username !== user.username || view.currentPath !== path || view.loadingFolder) return
    try { await view.renderDirectory(path) }
    catch (error) { console.warn('Puter could not refresh the listing after a completed action', error) }
  }

  let active = false
  function action(operation) {
    return async (args, call) => {
      if (active) return { error: { code: 'busy', message: 'Another Puter action is in progress.' } }
      active = true
      try {
        if (call?.signal?.aborted) reject('cancelled', 'The action was cancelled.')
        return { ok: true, output: await operation(args ?? {}, account(), call?.signal) }
      } catch (error) {
        if (error?.actionCode) return { error: { code: error.actionCode, message: error.message } }
        if (error?.code === 'conflict' || error?.status === 409) {
          return { error: { code: 'name_taken', message: 'An item with that name already exists.' } }
        }
        return { error: { code: 'operation_failed', message: 'Puter could not complete the operation.' } }
      } finally {
        active = false
      }
    }
  }

  return {
    create_folder: action(async ({ name: value }, user) => {
      const name = fileName(value)
      const { view, path } = openFolder(user)
      const folder = await win.puter.fs.mkdir({ path: path + '/' + name, overwrite: false, dedupeName: false })
      await refreshFolder(user, view, path)
      return { name: folder.name }
    }),
    rename_file: action(async ({ name: value, new_name: replacement }, user) => {
      const name = fileName(value)
      const newName = fileName(replacement)
      const { view, path } = openFolder(user)
      const source = path + '/' + name
      const isListedFile = [...win.document.querySelectorAll('.files-tab .row[data-path]')].some(row =>
        row.getAttribute('data-name') === name && row.getAttribute('data-path') === source &&
        row.getAttribute('data-is_dir') === '0')
      if (!isListedFile) reject('not_found', 'No file with that exact name is listed in the open folder.')
      const file = await win.puter.fs.rename({ path: source, newName })
      await refreshFolder(user, view, path)
      return { name: file.name }
    }),
    append_text: action(async ({ name: value, text }, _user, signal) => {
      const name = fileName(value)
      if (typeof text !== 'string' || !text.length || text.length > 4096) {
        reject('invalid_argument', 'Supply 1 to 4096 characters to append.')
      }
      const editor = win.document.querySelector('.window[data-app="editor"].window-active .puter-text-editor')
      if (!editor?.getClientRects().length) reject('open_editor', 'Open the file in Puter’s text editor first.')
      const control = key => editor.querySelector('[data-editor-control="' + key + '"]')
      if (control('name').textContent !== name) reject('open_editor', 'Bring the editor for that exact file to the front.')
      const content = control('content')
      const status = control('status')
      const save = control('save')
      if (content.disabled || content.readOnly) reject('not_writable', 'The editor is still loading or the file is read-only.')
      if (!save.disabled || !['已载入 · UTF-8', '已保存'].includes(status.textContent)) {
        reject('unsaved_draft', 'Finish saving or resolve the open draft before appending text.')
      }
      const updated = content.value + text.replace(/\r\n?/gu, '\n')
      if (new TextEncoder().encode(updated).length > 1024 * 1024) {
        reject('too_large', 'This would exceed the editor’s 1 MiB text limit.')
      }
      content.value = updated
      content.dispatchEvent(new Event('input', { bubbles: true }))
      save.click()
      const deadline = Date.now() + 15000
      while (status.textContent === '正在保存…' && Date.now() < deadline && !signal?.aborted) {
        await new Promise(resolve => setTimeout(resolve, 80))
      }
      if (status.textContent !== '已保存') {
        reject('save_unconfirmed', 'Puter has not confirmed the save. Check the open editor before retrying.')
      }
      return { name }
    }),
  }
}

if (typeof window === 'object') {
  const { actions } = await import('acde:actions')
  for (const [name, handler] of Object.entries(createActions(window))) actions.handle(name, handler)
}
