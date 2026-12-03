import path from '../../lib/path.js';
import launch_app from '../../helpers/launchApp.js';
import refresh_item_container from '../../helpers/refreshItemContainer.js';

export function addLocalFilesWindow(tab) {
    const toolbar = tab.$el_window[0].querySelector('.files-tab .path-actions');
    if (!toolbar || toolbar.querySelector('.puter-open-files-window')) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'path-action-btn puter-open-files-window';
    const zh = (navigator.language || '').startsWith('zh');
    button.title = zh ? '在新文件窗口打开' : 'Open in a new Files window';
    button.setAttribute('aria-label', button.title);
    button.textContent = zh ? '新窗口' : 'New window';
    button.style.whiteSpace = 'nowrap';
    toolbar.appendChild(button);

    const explorerWindows = new Set();
    const folders = new Set();
    const dashboardFolders = new Set();
    let refreshing = false;
    let scheduled = false;
    function scheduleRefresh() {
        if (refreshing || scheduled) return;
        scheduled = true;
        setTimeout(refresh, 100);
    }
    async function refresh() {
        scheduled = false;
        refreshing = true;
        try {
            const affected = new Set(folders);
            folders.clear();
            for (const explorer of explorerWindows) {
                if (!explorer.isConnected) continue;
                const directory = explorer.getAttribute('data-path');
                const container = explorer.querySelector('.window-body.item-container');
                if (container && affected.has(directory)) refresh_item_container(container, { consistency: 'strong' });
            }
            const directory = tab.currentPath;
            if (dashboardFolders.has(directory)) {
                const editingName = tab.$el_window[0].contains(document.activeElement)
                    && document.activeElement.classList.contains('item-name-editor-active');
                if (!editingName && !tab._creatingItem) {
                    dashboardFolders.clear();
                    await tab.renderDirectory(directory);
                }
            } else {
                dashboardFolders.clear();
            }
        } catch (error) {
            console.warn('Could not refresh a local Files window', error);
        } finally {
            refreshing = false;
            if (folders.size || dashboardFolders.size) scheduleRefresh();
        }
    }
    function noteChange(item) {
        if (!explorerWindows.size || !item || item.descendants_only) return;
        const ownChange = window.socket.id && item.original_client_socket_id === window.socket.id;
        for (const changed of [item.path, item.old_path, item.from_path]) {
            if (typeof changed !== 'string' || !changed.startsWith('/')) continue;
            const directory = path.dirname(changed);
            folders.add(directory);
            if (ownChange) dashboardFolders.add(directory);
        }
        if (folders.size) scheduleRefresh();
    }
    for (const event of ['item.added', 'item.updated', 'item.renamed', 'item.moved', 'item.removed']) {
        window.socket.on(event, noteChange);
    }

    button.addEventListener('click', async () => {
        if (!tab.currentPath) return;
        button.disabled = true;
        try {
            const width = Math.min(470, Math.floor(window.innerWidth * 0.54));
            const result = await launch_app({
                name: 'explorer',
                path: tab.currentPath,
                trigger: 'app_icon',
                maximized: false,
                window_options: {
                    window_class: 'puter-files-window',
                    width,
                    height: Math.min(410, window.innerHeight - 80),
                    left: window.innerWidth - width - 16,
                    top: 82,
                },
            });
            const explorer = result?.references?.el_win;
            if (!explorer) return;
            explorerWindows.add(explorer);
            window.jQuery(explorer).one('remove', () => explorerWindows.delete(explorer));
        } catch (error) {
            console.warn('Could not open a local Files window', error);
        } finally {
            button.disabled = false;
        }
    });
}
