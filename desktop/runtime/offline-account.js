// Add the device-local identity option to upstream's original signup form.
(() => {
  function addOption(form) {
    if (form.querySelector('[data-puter-offline-account]')) return
    const email = form.elements.namedItem('email')
    const username = form.elements.namedItem('username')
    if (!email || !username) return
    const previous = { email: email.value }
    const label = document.createElement('label')
    label.className = 'dashboard-form-label'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.dataset.puterOfflineAccount = ''
    const language = document.documentElement.lang || navigator.language
    const caption = language.toLowerCase().startsWith('zh')
      ? '使用本机账户（无需邮件）'
      : 'Use a local account (no email delivery)'
    label.append(checkbox, ' ' + caption)
    const field = email.closest('.dashboard-form-field') || email.parentElement
    field.before(label)
    function sync() {
      email.value = username.value ? username.value + '@puter.test' : ''
      email.dispatchEvent(new Event('input', { bubbles: true }))
    }
    checkbox.addEventListener('change', () => {
      email.readOnly = checkbox.checked
      if (checkbox.checked) {
        previous.email = email.value
        sync()
      } else {
        email.value = previous.email
        email.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    username.addEventListener('input', () => {
      if (checkbox.checked) sync()
    })
  }

  function scan() {
    for (const form of document.querySelectorAll('form.signup-form')) addOption(form)
  }
  scan()
  new MutationObserver((mutations) => {
    if (
      mutations.some((mutation) =>
        [...mutation.addedNodes].some(
          (node) =>
            node.nodeType === Node.ELEMENT_NODE &&
            (node.matches('form.signup-form') || node.querySelector('form.signup-form'))
        )
      )
    )
      scan()
  }).observe(document.body, { subtree: true, childList: true })
})()
