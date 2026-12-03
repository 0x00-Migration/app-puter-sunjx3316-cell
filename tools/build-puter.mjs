import { execFileSync } from 'node:child_process'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const project = fileURLToPath(new URL('../', import.meta.url))
const upstream = path.resolve(process.env.PUTER_UPSTREAM_DIR || path.join(project, 'upstream/puter'))
const expected = '47a7ccf10d7537eb0d79c0a21af04a7831d03ddb'
const actual = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
if (actual !== expected) throw new Error('Puter source checkout does not match ' + expected)

const gui = path.join(upstream, 'src/gui/src')
const adapterPath = path.join(gui, 'UI/Dashboard/puterLocalFiles.js')
const adapter = await readFile(new URL('puter-local-files.js', import.meta.url), 'utf8')

function replace(source, before, after, count = 1) {
  if (source.split(before).length !== count + 1)
    throw new Error('Expected ' + count + ' Puter GUI patch location(s) for ' + before)
  return source.replaceAll(before, () => after)
}
function dashboard(source) {
  const filesImport = "import TabFiles from './TabFiles.js';"
  source = replace(source, filesImport, filesImport + "\nimport { addLocalFilesWindow } from './puterLocalFiles.js';")
  const socketSetup = '    // Upload/download progress tracking'
  return replace(source, socketSetup, '    addLocalFilesWindow(TabFiles);\n\n' + socketSetup)
}
function openItem(source) {
  const windows = 'user_facing_windows($(`.window[data-file_uid="${html_encode(target_file_uid)}"]`))'
  source = replace(source, windows, 'matchingFileWindows()', 2)
  source = replace(source, 'file_launch_in_flight(target_file_uid)', 'file_launch_in_flight(launchKey)')
  source = replace(source, 'launching_file_uids.set(target_file_uid, Date.now())', 'launching_file_uids.set(launchKey, Date.now())')
  source = replace(source, 'if ( target_file_uid ) launch_promise.finally(() => launching_file_uids.delete(target_file_uid));',
    'observeFileLaunch(launch_promise);', 2)
  source = replace(source, 'if ( target_file_uid ) launching_file_uids.delete(target_file_uid);',
    'if ( launchKey ) launching_file_uids.delete(launchKey);')
  const maximize = '                maximized: options.maximized ?? window.is_dashboard_mode,\n'
  source = replace(source, maximize + '                file_uid: file_uid,',
    '                ...fileWindowOptions(default_app.name),\n                file_uid: file_uid,')
  source = replace(source, maximize + '                file_signature: open_item_meta.signature,',
    '                ...fileWindowOptions(suggested_apps[0].name),\n                file_signature: open_item_meta.signature,')

  const identity = '    const target_file_uid = (!is_dir && uid) ? String(uid).toLowerCase() : null;'
  const lines = [
    identity,
    "    const filesView = $el_parent_window.hasClass('puter-files-window') ? String(parent_win_id) : '';",
    "    const launchKey = filesView ? target_file_uid + ':' + filesView : target_file_uid;",
    '    const matchingFileWindows = () => ' + windows + '.filter(el =>',
    "        el.getAttribute('data-app') !== 'editor' || (el.getAttribute('data-puter-files-view') ?? '') === filesView);",
    '    function observeFileLaunch(launch) {',
    '        if ( ! target_file_uid ) return;',
    '        const clear = () => launching_file_uids.delete(launchKey);',
    '        void launch.then(result => {',
    '            const editor = result?.references?.el_win;',
    '            if ( filesView && editor?.getAttribute(\'data-app\') === \'editor\' )',
    "                editor.setAttribute('data-puter-files-view', filesView);",
    '            clear();',
    '        }, clear);',
    '    }',
    '    function fileWindowOptions(appName) {',
    "        if ( appName !== 'editor' || window.innerWidth < 650 || window.innerHeight < 450 || ! document.querySelector('.puter-files-window') )",
    '            return { maximized: options.maximized ?? window.is_dashboard_mode };',
    '        const width = Math.min(500, Math.floor((window.innerWidth - 48) / 2));',
    '        return {',
    '            maximized: false,',
    '            window_options: {',
    '                width, height: Math.min(430, window.innerHeight - 100), top: 50,',
    '                left: filesView ? window.innerWidth - width - 12 : 12,',
    '            },',
    '        };',
    '    }',
  ]
  return replace(source, identity, lines.join('\n'))
}
function itemAdded(source) {
  // The secondary Files window refreshes from committed entries for each
  // relevant event. A separate incremental insertion can race that refresh.
  return replace(source, "atPath('.item-container', item.dirpath);",
    "atPath('.item-container', item.dirpath).not('.puter-files-window .item-container');")
}
function refreshItems(source) {
  const create = '                        UIItem({\n                            appendTo: el_item_container,\n'
  const guard = [
    '                        const icon = await item_icon(fsentry);',
    '                        if ( ! is_current() ) return;',
    "                        if ( el_window.hasClass('puter-files-window') &&",
    '                            $(el_item_container).find(`.item[data-uid="${fsentry.uid}"]`).length ) continue;',
  ].join('\n') + '\n'
  return replace(replace(source, create, guard + create), '                            icon: await item_icon(fsentry),',
    '                            icon,')
}
function trashIcons(source) {
  source = replace(source,
    '$(`.item[data-path="${html_encode(window.trash_path)}" i], .item[data-shortcut_to_path="${html_encode(window.trash_path)}" i]`)',
    "atPath('.item[data-path]', window.trash_path).add(atPath('.item[data-shortcut_to_path]', window.trash_path, 'data-shortcut_to_path'))")
  return replace(source, '$(`.window[data-path="${html_encode(window.trash_path)}" i]`)',
    "atPath('.window[data-path]', window.trash_path)")
}
function trashShortcutIcon(source) {
  const importLine = "import { getWeblinkIcon } from './weblink.js';"
  source = replace(source, importLine, importLine + "\nimport { atPath } from './pathElements.js';")
  return replace(source, '$(`.item[data-path="${html_encode(window.trash_path)}" i] .item-icon-icon`)',
    "atPath('.item[data-path]', window.trash_path).find('.item-icon-icon')")
}
function editorHistory(source) {
  const close = '                if ( ! is_unseen_background_window(this) ) {\n                    pop_dashboard_app_url('
  source = replace(source, close,
    '                if ( ! is_unseen_background_window(this) && ! hasVisibleCompanionEditor(this) ) {\n                    pop_dashboard_app_url(')
  const minimizeDocs = '/**\n * Minimize a window AND do the dashboard URL bookkeeping'
  const companion = [
    '// The two Files editors share one dashboard history entry. Keep it while either editor is visible.',
    'function hasVisibleCompanionEditor (exiting) {',
    "    if ( exiting.getAttribute('data-app') !== 'editor' ) return false;",
    "    return dashboard_app_windows('editor').toArray().some(editor => {",
    "        const minimized = editor.getAttribute('data-is_minimized');",
    '        return editor !== exiting &&',
    "            (editor.hasAttribute('data-puter-files-view') || exiting.hasAttribute('data-puter-files-view')) &&",
    "            window.window_stack.includes(Number(editor.getAttribute('data-id'))) &&",
    "            minimized !== '1' && minimized !== 'true' && ! is_window_hidden(editor);",
    '    });',
    '}',
    '',
    minimizeDocs,
  ].join('\n')
  source = replace(source, minimizeDocs, companion)
  const minimize = "    pop_dashboard_app_url($(el_window).attr('data-app'));"
  return replace(source, minimize, "    if ( ! hasVisibleCompanionEditor(el_window) )\n" + '    ' + minimize)
}

const inputs = [
  [path.join(gui, 'UI/Dashboard/UIDashboard.js'), dashboard],
  [path.join(gui, 'UI/UIWindow.js'), editorHistory],
  [path.join(gui, 'helpers/openItem.js'), openItem],
  [path.join(gui, 'helpers/applyItemAddedToContainers.js'), itemAdded],
  [path.join(gui, 'helpers/refreshItemContainer.js'), refreshItems],
  [path.join(gui, 'helpers.js'), trashIcons],
  [path.join(gui, 'helpers/itemIcon.js'), trashShortcutIcon],
  [path.join(gui, 'UI/UIDesktop.js'), source => replace(source,
    '$(`.window[data-path="${html_encode(window.trash_path)}" i]`)',
    "atPath('.window[data-path]', window.trash_path)")],
]
const sources = await Promise.all(inputs.map(async ([file, transform]) => {
  const original = await readFile(file, 'utf8')
  const updated = transform(original.replace(/\r\n/g, '\n'))
  return { file, original, updated }
}))
for (const script of [adapter, ...sources.map(source => source.updated)])
  execFileSync(process.execPath, ['--check', '--input-type=module'], { input: script, stdio: ['pipe', 'inherit', 'inherit'] })

if (!process.argv.includes('--check')) {
  await writeFile(adapterPath, adapter, { flag: 'wx' })
  const written = []
  try {
    for (const source of sources) {
      await writeFile(source.file, source.updated)
      written.push(source)
    }
    for (const task of ['build', 'build:workerLib'])
      execFileSync('npm', ['run', task], { cwd: upstream, stdio: 'inherit', shell: process.platform === 'win32' })
  } finally {
    const restored = await Promise.allSettled(written.map(async ({ file, original, updated }) => {
      if (await readFile(file, 'utf8') !== updated) throw new Error('Puter source changed during the build: ' + file)
      await writeFile(file, original)
    }))
    await unlink(adapterPath)
    const failed = restored.find(result => result.status === 'rejected')
    if (failed) throw failed.reason
  }
}
