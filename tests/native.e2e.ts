import { test, expect } from 'acdev/test'

test('starts the packaged Puter server and renders its real GUI', async ({ app }) => {
  await expect.poll(async () => {
    return app!.evaluate(`fetch('/version').then(async response => {
      const value = await response.text()
      return response.ok && value.includes('26.07')
    }).catch(() => false)`)
  }, {timeout: 180000}).toBe(true)
  await app!.evaluate('location.reload(); true')
  await expect.poll(() => app!.evaluate('Boolean(window.puter && document.body && document.body.innerText.trim())'), {timeout: 60000}).toBe(true)
})
