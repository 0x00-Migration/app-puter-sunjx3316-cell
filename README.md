# Puter for Dopame OS

本项目将 [HeyPuter/puter 的 26.07 版本](https://github.com/HeyPuter/puter/tree/47a7ccf10d7537eb0d79c0a21af04a7831d03ddb) 移植到 Dopame Linux x86-64。子模块固定到 `47a7ccf10d7537eb0d79c0a21af04a7831d03ddb`。安装包包含原版桌面、Files、账户服务、SQLite、本地对象存储、Puter.js、Node.js 24 及运行依赖。原版、桌面适配代码和本地编辑器均按 AGPL-3.0 发布。迁移使用了 OpenAI Codex。

## 使用

在 GitHub Actions 的对应构建中下载 `puter-linux-x86_64` 构件。解开外层 ZIP 后，再用 `tar -xf puter-linux-x86_64.tar` 解开安装包，用 Dopame 打开包含 `package.json` 的目录。首次打开会显示本机准备页，随后进入 Puter。[构建与安装包](https://github.com/0x00-Migration/app-puter-sunjx3316-cell/actions/workflows/check.yml)

1. 在原版注册页勾选“使用本机账户”，填用户名和密码。邮箱会随用户名生成，例如用户名 `lin` 对应 `lin@puter.test`。这是本机保留地址，使用密码即可登录，账号记录仍标记邮箱未经验证。取消勾选可恢复普通邮箱注册，其他邮箱和既有邮件占位账户沿用上游的确认流程。
2. 在 Files 新建目录，然后上传文件。双击文本文件会打开包内编辑器。点击“保存”或按 Ctrl+S，点击“返回文件”回到原窗口。文件和账户保存在应用私有数据目录。
3. 用同一账号打开第二个 Files 窗口，可以观察改名和移入回收站。保存进行中再次按 Ctrl+S，会在当前写入成功后保存最后一次明确请求的版本。两个编辑器修改同一版本时，先成功保存的内容会保留。后保存的窗口会显示冲突并保留当前草稿，可以复制草稿或明确选择重新载入。
4. 在 Files 顶部打开视图菜单，选择 **Grid**（网格）。关闭应用所有窗口后重新打开，用原账号登录，Files 应保留网格视图，打开原目录即可读回已保存的文件。

Files 的「新建文件夹」和「上传」可用 Tab 聚焦，再按 Enter 操作。辅助技术可按文件名定位编辑区域，找到「文本内容」和「保存」，并读取载入、保存或冲突状态。

SQLite 版上游未预置可用的文本打开器。此移植把新编写的离线编辑器登记为真实 Files 文件处理器，取代指向在线 Notepad 的用途。它通过 Puter 签发的单文件读写链接访问文件，支持最大 1 MiB 的有效 UTF-8 文本，保留 UTF-8 BOM、LF、CRLF、旧式 CR 以及混排文件中保留的换行符。云 AI、在线应用商店和外部邮箱服务不在离线验收内。

## 相对固定上游的新增功能

| 功能 | 用途与复现 |
| --- | --- |
| 保留域的本机账户 | 固定上游的新密码账户要求邮箱确认。打开注册页，勾选“使用本机账户”，分别输入两个不同用户名，观察保留地址随之更新。选择其中一个用户名完成注册，退出后以其密码登录。整个过程无需邮件。|
| Files 的离线文本编辑与冲突提示 | 固定上游的空白 SQLite 库没有可打开文本的编辑器，本地实现接入了原版 Files 的文件关联。在两个窗口各自双击同一个文本文件。甲窗口编辑保存，乙窗口修改旧内容并保存，乙将显示冲突并保留草稿。关闭或重新登录后再打开文件，内容应为甲保存的版本。|

可对照固定版本的 [Puter 注册实现](https://github.com/HeyPuter/puter/blob/47a7ccf10d7537eb0d79c0a21af04a7831d03ddb/src/backend/services/user/SignupService.ts#L555) 和 [SQLite 默认应用迁移](https://github.com/HeyPuter/puter/blob/47a7ccf10d7537eb0d79c0a21af04a7831d03ddb/src/backend/clients/database/migrations/sqlite/0002_add-default-apps.sql#L18)。

下图来自 Linux 包第二轮全新数据目录的 Chromium 验收。一个窗口正保留本地草稿，另一个 Files 窗口稍后收到了改名通知。[工作流原始记录与截图](https://github.com/0x00-Migration/app-puter-sunjx3316-cell/actions/runs/47039379693)

| 文件已变化，旧草稿仍可复制 | 第二个 Files 窗口已显示新名称 |
| --- | --- |
| ![冲突提示和仍在编辑器中的旧稿](docs/evidence/editor-conflict-draft.png) | ![Files 中的中文改名结果](docs/evidence/second-window-renamed.png) |

## 构建与验证

使用 Linux x86-64、Node.js 24.19.0、Bun 1.4.5 和官方 acdev 0.1.3。版本化工具、Linux 运行时与开发工具的原版 SHA-256 记录于 `tools/install-acdev-0.1.3.sh`。完整的依赖安装、打包和验收命令保存在 `.github/workflows/check.yml`。

```sh
git submodule update --init --depth 1
bun install --frozen-lockfile
(cd upstream/puter && npm ci && npm run build && npm run build:workerLib)
node tools/stage.mjs
acdev check --platform linux
acdev build
```

构建目录为 `.acde`。CI 另将其归档为 `puter-linux-x86_64.tar`。独立预览可执行 `node tools/stage.mjs --preview`，然后运行 `node .puter-stage/preview/desktop/runtime/main.cjs`，打开 `http://puter.localhost:4195`。支持通过 `PUTER_DESKTOP_DATA` 指定独立的测试数据目录。

`tests/files-browser.mjs` 在 Chromium 中使用真实注册、密码登录和原版 Files，拒绝非本机浏览器请求。`tests/package-cycles.mjs` 从构建产物中解压应用，用两个全新的数据目录分别执行验收。两轮都核对中文文件保存、并发草稿保留、BOM/CRLF 字节和跨窗改名及回收。重启阶段用全新的浏览器会话登录，读回文件并核对已选的网格视图。

`tests/native.e2e.ts` 使用 acdev 验证 Dopame 窗口自动打开、本机注册和登录、建文件夹、上传、编辑及保存后读回。[Linux 安装包及原生验收记录](https://github.com/0x00-Migration/app-puter-sunjx3316-cell/actions/runs/47095688135)
