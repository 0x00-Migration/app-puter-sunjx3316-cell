import { test, expect } from 'acdev/test'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

function pageChanged(error: unknown) {
  return error instanceof Error && error.message.includes('the page went away')
}

async function navigation(action: () => Promise<unknown>) {
  try {
    await action()
  } catch (error) {
    if (!pageChanged(error)) throw error
  }
}

test('opens the original desktop and edits a UTF-8 file in the installed native window', async ({
  app,
  acde,
  home
}) => {
  async function evaluateWhenPresent(expression: string) {
    try {
      return await app!.evaluate(expression)
    } catch (error) {
      if (!pageChanged(error)) throw error
      return false
    }
  }
  async function openRoute(route: string, ready: string) {
    await navigation(() =>
      app!.evaluate(`setTimeout(() => location.assign(${JSON.stringify(route)}), 50); true`)
    )
    await expect.poll(() => evaluateWhenPresent(ready), { timeout: 45000 }).toBe(true)
  }
  await expect
    .poll(
      async () => {
        return evaluateWhenPresent(`fetch('/version').then(async response => {
      const value = await response.text()
      return response.ok && value.includes('26.07')
    }).catch(() => false)`)
      },
      { timeout: 180000 }
    )
    .toBe(true)
  try {
    await expect
      .poll(
        () => evaluateWhenPresent("Boolean(location.pathname === '/' && window.puterStartedInPlace && window.puter && document.querySelector('.dashboard-sidebar-item[data-section=files]'))"),
        { timeout: 60000 }
      )
      .toBe(true)
  } catch (error) {
    console.log('Puter initial window:', await app!.evaluate(`JSON.stringify({
      path: location.pathname,
      launcher: document.querySelector('#status')?.textContent,
      hasSdk: Boolean(window.puter),
      startedInPlace: Boolean(window.puterStartedInPlace),
    })`))
    throw error
  }
  console.log('Native window opened the original Puter GUI without navigating away from the startup document')
  expect(await app!.evaluate(`(async () => {
    return window.gui_params?.thumbmarkEnabled === false &&
      typeof window.getDeviceFingerprint === 'function' && await window.getDeviceFingerprint() === null;
  })()`)).toBe(true)
  const evidence = path.resolve('.acde/native-evidence')
  await mkdir(evidence, { recursive: true })

  const username = 'native' + Date.now().toString(36)
  const password = 'Device1!' + crypto.randomUUID()
  const folder = '原生文件'
  const filename = '记录.txt'
  const row = (name: string) => app!.locator('.row[data-name=' + JSON.stringify(name) + ']').first()
  await openRoute(
    '/dashboard?action=signup',
    "new URLSearchParams(location.search).get('action') === 'signup' && Boolean(document.querySelector('form.signup-form [data-puter-offline-account]'))"
  )
  const signup = app!.locator('form.signup-form')
  await signup.locator('[data-puter-offline-account]').waitFor()
  await signup.locator('[data-puter-offline-account]').click()
  await signup.locator('[name="username"]').fill(username)
  await app!.screenshot({ path: path.join(evidence, 'native-signup.png') })
  await signup.locator('[name="password"]').fill(password)
  await signup.locator('[name="confirm_password"]').fill(password)
  await navigation(() => signup.locator('.signup-btn').click())
  const ready = "location.pathname === '/dashboard' && !new URLSearchParams(location.search).has('action') && Boolean(document.querySelector('.dashboard-sidebar-item[data-section=files]'))"
  await expect.poll(() => evaluateWhenPresent(ready), { timeout: 60000 }).toBe(true)
  // The pinned test host reinitializes the page session on document navigation.
  // Apply the genuine password login using Puter's usual session update, then
  // exercise Files in that same document.
  const credentials = JSON.stringify(JSON.stringify({ username, password }))
  const signedIn = await app!.evaluate<boolean>(`(async () => {
    const response = await fetch('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: ${credentials},
    });
    if (!response.ok) return false;
    const data = await response.json();
    if (!data.token || data.user?.username !== ${JSON.stringify(username)}) return false;
    await window.update_auth_data(data.token, data.user);
    return window.user?.username === data.user.username;
  })()`)
  expect(signedIn).toBe(true)
  console.log('Native window signed in as the newly registered local account')
  await app!.locator('.dashboard-sidebar-item[data-section="files"]').first().click({ timeout: 45000 })
  // The test's in-document login keeps the previous Files selection. Use the
  // original Home action to open the signed-in account's own directory.
  await app!.locator('.files-tab .directories [data-folder="Home"]').first().click({ timeout: 45000 })
  const currentDirectory = (dir: string) => app!.locator(
    '.files-tab .path-breadcrumbs .dirname[aria-current="page"][data-path=' + JSON.stringify(dir) + ']'
  )
  const homePath = '/' + username
  await currentDirectory(homePath).waitFor({ timeout: 45000 })
  console.log('Native Files opened the new account’s home directory')
  const trashIconsUpdated = await app!.evaluate(`(() => {
    const fixture = document.createElement('div');
    fixture.hidden = true;
    fixture.innerHTML = '<div class="item"><div class="item-icon"><img></div></div>' +
      '<div class="item"><div class="item-icon"><img></div></div>' +
      '<div class="window"><img class="window-head-icon"></div>';
    const [item, shortcut, explorer] = fixture.children;
    item.setAttribute('data-path', window.trash_path);
    shortcut.setAttribute('data-shortcut_to_path', window.trash_path.toUpperCase());
    explorer.setAttribute('data-path', window.trash_path);
    document.body.appendChild(fixture);
    try {
      window.update_trash_icons(false);
      return [...fixture.querySelectorAll('img')].every(img =>
        img.getAttribute('src') === window.icons['trash-full.svg']);
    } finally {
      fixture.remove();
      window.update_trash_icons(true);
    }
  })()`)
  expect(trashIconsUpdated).toBe(true)
  await app!.locator('.files-tab .new-folder-btn').click()
  const input = app!.locator('.files-tab .item-name-editor-active')
  await input.waitFor()
  await input.fill(folder)
  // The pinned Files commits a rename on focusout. Dopame's driver does not
  // generate its legacy Enter keypress, so leave the name field directly.
  await app!.evaluate("document.querySelector('.files-tab .item-name-editor-active').blur(); true")
  await row(folder).waitFor({ timeout: 15000 })
  await row(folder).dblclick()
  await currentDirectory(homePath + '/' + folder).waitFor({ timeout: 15000 })
  const fixture = path.join(home, filename)
  await writeFile(fixture, '第一行\n')
  await acde.chooseFiles([fixture])
  await app!.locator('.files-tab .upload-btn').click()
  await row(filename).waitFor({ timeout: 20000 })
  await row(filename).dblclick()
  const editor = "document.querySelector('.window[data-app=editor] .puter-text-editor')"
  const content = `${editor}?.querySelector('[data-editor-control=content]')`
  await expect
    .poll(
      () => app!.evaluate(`(() => {
        const text = ${content};
        if (!text) return { mounted: false };
        const loaded = !text.disabled && text.value === '第一行\\n';
        const box = text.getBoundingClientRect();
        const win = text.closest('.window');
        const style = getComputedStyle(win);
        const front = document.elementFromPoint(box.left + 8, box.top + 8);
        if (loaded && box.width > 20 && box.height > 20 && style.opacity === '1' && front === text) {
          return true;
        }
        return {
          loaded,
          visible: win.getAttribute('data-is_visible'),
          display: style.display,
          opacity: style.opacity,
          bounds: [box.left, box.top, box.width, box.height],
          hitTag: front?.localName ?? null,
          hitWindow: front?.closest('.window')?.className ?? null,
          progressOpen: Boolean(document.querySelector('.window-progress')),
        };
      })()`),
      { timeout: 20000 }
    )
    .toBe(true)
  // Check the semantic relationships while the editor is in front. Chromium
  // also resolves the same controls by role and exercises them by keyboard.
  const semantics = await app!.evaluate(`(() => {
    const region = ${editor};
    const text = ${content};
    const name = document.getElementById(region.getAttribute('aria-labelledby'));
    const status = document.getElementById(text.getAttribute('aria-describedby'));
    return {
      tag: region.localName,
      name: name && region.contains(name) ? name.textContent : null,
      textLabel: text.getAttribute('aria-label'),
      describesStatus: Boolean(status && region.contains(status) && status.getAttribute('role') === 'status'),
    };
  })()`)
  expect(semantics).toEqual({
    tag: 'section',
    name: filename,
    textLabel: '文本内容',
    describesStatus: true,
  })
  await app!.evaluate(`(() => {
    const text = ${content};
    text.value = '原生保存成功';
    text.dispatchEvent(new Event('input', { bubbles: true }));
    ${editor}.querySelector('[data-editor-control=save]').click();
    return true;
  })()`)
  await expect
    .poll(() => app!.evaluate(`${editor}?.querySelector('[data-editor-control=status]')?.textContent`), {
      timeout: 15000
    })
    .toBe('已保存')
  const filePath = '/' + username + '/' + folder + '/' + filename
  await expect
    .poll(
      () =>
        app!.evaluate(`(async()=>await (await puter.fs.read(${JSON.stringify(filePath)})).text())()`),
      { timeout: 15000 }
    )
    .toBe('原生保存成功')
  console.log('Native Files uploaded, opened and saved Chinese text through the named editor controls')
  await app!.screenshot({ path: path.join(evidence, 'native-saved.png') })
})
