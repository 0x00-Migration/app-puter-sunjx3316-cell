(() => {
  let editorCount = 0

  function mount(root, url, dismiss, standalone = false) {
    root.innerHTML = `
      <header>
        <div><span class="eyebrow">Puter</span><h1 data-editor-control="name">文本编辑器</h1></div>
        <nav aria-label="文件操作">
          <button data-editor-control="close" type="button">返回文件</button>
          <button data-editor-control="save" type="button" disabled>保存</button>
        </nav>
      </header>
      <div class="editor-status">
        <span data-editor-control="status" role="status">正在打开…</span>
        <button data-editor-control="reload" type="button" hidden>重新载入</button>
      </div>
      <textarea data-editor-control="content" aria-label="文本内容" spellcheck="false" disabled></textarea>
    `
    if (standalone) {
      for (const control of root.querySelectorAll("[data-editor-control]")) {
        control.id = control.dataset.editorControl
      }
    }

    const params = url.searchParams
    const title = root.querySelector('[data-editor-control="name"]')
    const content = root.querySelector('[data-editor-control="content"]')
    const status = root.querySelector('[data-editor-control="status"]')
    const save = root.querySelector('[data-editor-control="save"]')
    const reload = root.querySelector('[data-editor-control="reload"]')
    const close = root.querySelector('[data-editor-control="close"]')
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
    if (!standalone) {
      const prefix = 'puter-editor-' + ++editorCount
      title.id = prefix + '-name'
      status.id = prefix + '-status'
    }
    root.lang = 'zh-CN'
    root.setAttribute('aria-labelledby', title.id)
    content.setAttribute('aria-describedby', status.id)
    if (standalone) document.title = name + ' · Puter'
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
      dismiss()
    })
    reload.addEventListener('click', () => {
      if (reload.textContent !== '放弃草稿并载入') {
        reload.textContent = '放弃草稿并载入'
        return
      }
      reload.textContent = '重新载入'
      load()
    })
    const shortcutTarget = standalone ? document : root
    shortcutTarget.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); store() }
    })
    if (standalone) window.addEventListener('beforeunload', event => { if (content.value !== original) { event.preventDefault(); event.returnValue = '' } })
    load()
  }

  window.mountPuterTextEditor = mount
  const page = document.querySelector("[data-standalone-editor]")
  if (page) {
    const url = new URL(location.href)
    mount(page, url, () => {
      // Keep Puter's existing exit message for the web-rendered app.
      const appInstanceID = url.searchParams.get('puter.app_instance_id')
      if (appInstanceID && parent !== window) {
        parent.postMessage({msg:'exit', appInstanceID, statusCode:0}, location.origin)
      } else if (window.opener) {
        window.close()
      }
    }, true)
  }
})()
