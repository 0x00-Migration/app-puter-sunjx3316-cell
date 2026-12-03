const params = new URLSearchParams(location.search)
const title = document.querySelector('#name')
const content = document.querySelector('#content')
const status = document.querySelector('#status')
const save = document.querySelector('#save')
const reload = document.querySelector('#reload')
const close = document.querySelector('#close')
const readUrl = params.get('puter.item.read_url')
const writeUrl = params.get('puter.item.write_url')
const name = params.get('puter.item.name') || '文本编辑器'
let version = null
let original = ''
let savedSource = ''
let formatted
let selection
let loading = false
let saving = false
let requestedSave = null

title.textContent = name
document.title = name + ' · Puter'
function canSave() {
  return !loading && Boolean(writeUrl) && version !== null && reload.hidden
}
function update() {
  save.disabled = !canSave() || saving || content.value === original
}
async function api(action, data) {
  const response = await fetch('/_desktop/text/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(localStorage.getItem('auth_token_v2') ? {Authorization:'Bearer '+localStorage.getItem('auth_token_v2')} : {}) },
    body: JSON.stringify({ readUrl, writeUrl, ...data }),
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.error || '请求失败'), { status: response.status })
  return result
}
async function load() {
  loading = true
  try {
    if (!readUrl) throw new Error('请从 Files 双击文本文件。')
    const file = await api('open')
    version = file.version
    savedSource = file.content
    formatted = new EditorText(savedSource)
    selection = undefined
    content.value = formatted.text
    original = content.value
    content.disabled = false
    content.readOnly = !writeUrl
    reload.hidden = true
    status.textContent = writeUrl ? '已载入 · UTF-8' : '只读 · UTF-8'
  } catch (error) {
    status.textContent = error.message
  } finally { loading = false; update() }
}
async function store() {
  if (!canSave() || (!saving && content.value === original)) return
  const draft = content.value
  formatted.update(draft)
  requestedSave = { draft, source: formatted.serialize() }
  if (saving) return

  saving = true
  update()
  status.textContent = '正在保存…'
  try {
    while (requestedSave) {
      const { draft, source } = requestedSave
      requestedSave = null
      if (source === savedSource) continue

      const result = await api('save', { version, content: source, name })
      version = result.version
      original = draft
      savedSource = source
    }
    status.textContent = content.value === original ? '已保存' : '有未保存的更改'
  } catch (error) {
    status.textContent = error.message
    if (error.status === 409) reload.hidden = false
  } finally {
    requestedSave = null
    saving = false
    update()
  }
}
content.addEventListener('beforeinput', () => {
  selection = { start: content.selectionStart, end: content.selectionEnd }
})
content.addEventListener('input', event => {
  // For a backward deletion, identical newlines can match the prefix up to
  // the old caret. The new caret marks where the removed text actually started.
  if (selection && selection.start === selection.end && event.inputType?.endsWith('Backward')) {
    selection.start = content.selectionStart
  }
  if (content.value === original) formatted = new EditorText(savedSource)
  else formatted.update(content.value, selection)
  selection = undefined
  if (reload.hidden && !saving) status.textContent = content.value === original ? '已载入 · UTF-8' : '有未保存的更改'
  update()
})
save.addEventListener('click', store)
close.addEventListener('click', () => {
  if (loading || saving) return
  if (content.value !== original && close.textContent !== '放弃更改并关闭') {
    close.textContent = '放弃更改并关闭'
    return
  }
  // Puter's public exit message identifies the requesting app instance.
  const appInstanceID = params.get('puter.app_instance_id')
  if (appInstanceID && parent !== window) {
    parent.postMessage({msg:'exit', appInstanceID, statusCode:0}, location.origin)
  } else if (window.opener) {
    window.close()
  }
})
reload.addEventListener('click', () => {
  if (reload.textContent !== '放弃草稿并载入') {
    reload.textContent = '放弃草稿并载入'
    return
  }
  reload.textContent = '重新载入'
  load()
})
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); store() }
})
window.addEventListener('beforeunload', event => { if (content.value !== original) { event.preventDefault(); event.returnValue = '' } })
load()
