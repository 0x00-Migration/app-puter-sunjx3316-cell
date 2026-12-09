// Older Dopame builds lay out the iframe element without loading its page.
(() => {
  if (navigator.userAgent && !/\bacde\//i.test(navigator.userAgent)) return

  import('/_desktop/app-actions.mjs').catch(error => console.warn('Puter Actions unavailable in this host', error))

  const selector = 'iframe[data-app="editor"][src]'
  const mounted = new WeakSet()
  const style = document.createElement('link')
  style.rel = 'stylesheet'
  style.href = '/builtin/editor/editor.css'
  document.head.append(style)

  function mount(frame) {
    if (mounted.has(frame)) return
    const url = new URL(frame.getAttribute('src'), location.href)
    if (url.origin !== location.origin || !/^\/builtin\/editor\/?$/.test(url.pathname)) return
    const editorWindow = frame.closest('.window')
    if (!editorWindow) return

    mounted.add(frame)
    frame.style.display = 'none'
    const editor = document.createElement('section')
    editor.className = 'puter-text-editor'
    frame.after(editor)
    window.mountPuterTextEditor(editor, url, () => window.jQuery(editorWindow).close())

    // Puter focuses the unsupported iframe before it finishes showing the
    // window. Complete only an active launch that was meant to be visible.
    if (editorWindow.classList.contains('window-active') &&
        editorWindow.getAttribute('data-is_visible') === '1' &&
        editorWindow.getAttribute('data-is_minimized') !== '1') {
      const style = getComputedStyle(editorWindow)
      if (style.display === 'none') editorWindow.style.display = 'block'
      if (style.opacity === '0') editorWindow.style.opacity = '1'
    }
  }

  function scan(node) {
    if (node.nodeType !== Node.ELEMENT_NODE) return
    if (node.matches(selector)) mount(node)
    for (const frame of node.querySelectorAll(selector)) mount(frame)
  }

  scan(document.body)
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') scan(record.target)
      for (const node of record.addedNodes) scan(node)
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] })
})()
