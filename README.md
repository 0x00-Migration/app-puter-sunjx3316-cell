# Puter for Dopame OS

本项目将 [HeyPuter/puter 的 26.07 版本](https://github.com/HeyPuter/puter/tree/47a7ccf10d7537eb0d79c0a21af04a7831d03ddb) 移植到 Dopame Linux x86-64。子模块固定到 `47a7ccf10d7537eb0d79c0a21af04a7831d03ddb`。安装包包含原版桌面、Files、账户服务、SQLite、本地对象存储、Puter.js、Node.js 24 及运行依赖。原版、桌面适配代码和本地编辑器均按 AGPL-3.0 发布。迁移使用了 OpenAI Codex。

## 在 Dopame OS 安装和打开

1. 使用本仓库当前版本构建好的 `.acde` 包目录。评审环境若已装好该包，可以直接从 Dopame 桌面打开 **Puter**。
2. 手动安装时，在 Dopame 的文件管理器中打开主目录、显示隐藏文件，并找到 `.local/share/acde/packages`。若目录还不存在，用文件管理器创建缺少的层级。
3. 将完整包目录复制到 `packages` 下并命名为 `puter`，确认路径为 `~/.local/share/acde/packages/puter/package.json`。进入下一次 Dopame 桌面会话后，打开 **Puter**。首次启动会显示本机准备页，随后自动进入 Puter。[Dopame 本机安装文档](https://docs.dopame.ai/zh/guide/install/)

安装和使用只需要图形界面。运行时与依赖都随包提供，无需打开终端、安装依赖或修改系统配置。使用 GitHub Actions 下载包的步骤见下方的「开发者构建与 CI 验证」。

## 核心流程与两轮验收

1. 在原版注册页勾选“使用本机账户”，填用户名和密码。邮箱会随用户名生成，例如用户名 `lin` 对应 `lin@puter.test`。这是本机保留地址，使用密码即可登录，账号记录仍标记邮箱未经验证。取消勾选可恢复普通邮箱注册，其他邮箱和既有邮件占位账户沿用上游的确认流程。
2. 在 Files 新建目录，上传一份 UTF-8 文本，从文件菜单下载并核对原文件名和内容。双击打开包内编辑器，修改后点击“保存”或按 Ctrl+S。点击“返回文件”回到 Files，再次打开并核对内容。保存进行中再次按 Ctrl+S，会在当前写入成功后保存最后一次明确请求的版本。
3. 在 Files 工具栏选择「在新文件窗口打开」，将在当前 Puter 应用内打开原版文件浏览窗口，两个窗口从同一个目录开始，可以分别浏览。两个窗口各自打开并修改同一版本的文本时，先成功保存的内容会保留。后保存的窗口会显示冲突并保留当前草稿，可以复制草稿或明确选择重新载入。返回 Files，改名并将测试文件移入回收站，在第二个窗口观察改名及移除。另存一份经过编辑器保存的文本，供重开后核对。
4. 在 Files 顶部的视图菜单里选择 **Grid**（网格）。完全退出 Puter，再从 Dopame 桌面打开。用原账号进入 Files，确认视图仍为网格、原目录和保存的文件仍可打开、移出的文件可在回收站找到。账户、文件及偏好都保存在应用私有数据中。
5. 在原账号的上一轮目录下建一个子目录，再执行第 2、3 步。在子目录里使用新的测试文件，原目录中用于核对的文件仍可读回。再次测试注册时使用新用户名，然后回到原账号做第二轮文件操作。切换到 **List**（列表），完全退出后重开，确认列表视图及两轮结果仍在。

12 月 3 日版 Dopame 为运行中的后端分配临时内存盘。在该环境，每次打开先由系统的应用私有文件区恢复账号、SQLite、密钥和对象存储，再启动 Puter。正常关闭最后一个窗口时，等待“正在保存本机 Puter 文件”结束。保存会先关闭原版服务，再分块写入有变化的文件，最后原子更新清单。空间不足时窗口会保留，可重试或返回桌面。强制结束进程或断电可能丢失上次正常关闭之后的编辑。

Files 的「新建文件夹」和「上传」可用 Tab 聚焦，再按 Enter 操作。辅助技术可按文件名定位编辑区域，找到「文本内容」和「保存」，并读取载入、保存或冲突状态。

SQLite 版上游未预置可用的文本打开器。此移植把新编写的离线编辑器登记为真实 Files 文件处理器，取代指向在线 Notepad 的用途。它通过 Puter 签发的单文件读写链接访问文件，支持最大 1 MiB 的有效 UTF-8 文本，保留 UTF-8 BOM、LF、CRLF、旧式 CR 以及混排文件中保留的换行符。云 AI、在线应用商店和外部邮箱服务不在离线验收内。

## 总管直接调用

先登录本机账号，在 Files 打开自己的目录，上传内容为「原稿」的 UTF-8 文件 `notes.txt`。点「在新文件窗口打开」，让第二个 Files 窗口显示同一目录。按表格顺序调用。

| 动作 | 核心任务 | 测试参数 | 预期结果 |
| --- | --- | --- | --- |
| `create_folder` | 新建文件夹 | `{"name":"评测资料"}` | 当前目录出现「评测资料」。同名已有项目会保留。 |
| `rename_file` | 文件重命名、双窗同步 | `{"name":"notes.txt","new_name":"review.txt"}` | 两个 Files 窗口都出现 `review.txt`，无需刷新。 |
| `append_text` | 编辑文本并保存 | `{"name":"review.txt","text":"\n评测追加"}` | 先双击打开并聚焦 `review.txt`，再调用。编辑器显示「已保存」，重开后原稿下新增一行「评测追加」。 |

总管在当前登录账号的个人 Files 文件夹建目录和改名。追加操作在当前前置的同名编辑器内执行。遇到未保存草稿或其他窗口已保存的更新时，编辑器会保留草稿供检查。

如从宿主机测试虚拟机中的 Puter，可执行 `acdev action puter create_folder '{"name":"评测资料"}' --session vm`。

## 相对固定上游的新增功能

| 功能 | 用途与复现 |
| --- | --- |
| 保留域的本机账户 | 固定上游的新密码账户要求邮箱确认。打开注册页，勾选“使用本机账户”，分别输入两个不同用户名，观察保留地址随之更新。选择其中一个用户名完成注册，退出后以其密码登录。整个过程无需邮件。|
| Files 的离线文本编辑与冲突提示 | 固定上游的空白 SQLite 库没有可打开文本的编辑器，本地实现接入了原版 Files 的文件关联。在两个窗口各自双击同一个文本文件。甲窗口编辑保存，乙窗口修改旧内容并保存，乙将显示冲突并保留草稿。关闭或重新登录后再打开文件，内容应为甲保存的版本。|

可对照固定版本的 [Puter 注册实现](https://github.com/HeyPuter/puter/blob/47a7ccf10d7537eb0d79c0a21af04a7831d03ddb/src/backend/services/user/SignupService.ts#L555) 和 [SQLite 默认应用迁移](https://github.com/HeyPuter/puter/blob/47a7ccf10d7537eb0d79c0a21af04a7831d03ddb/src/backend/clients/database/migrations/sqlite/0002_add-default-apps.sql#L18)。

下图来自早期 Linux 安装包的 Chromium 验收。一个窗口正保留本地草稿，另一个 Files 窗口收到了改名通知。[工作流原始记录与截图](https://github.com/0x00-Migration/app-puter-sunjx3316-cell/actions/runs/47039379693)

| 文件已变化，旧草稿仍可复制 | 第二个 Files 窗口已显示新名称 |
| --- | --- |
| ![冲突提示和仍在编辑器中的旧稿](docs/evidence/editor-conflict-draft.png) | ![Files 中的中文改名结果](docs/evidence/second-window-renamed.png) |

## 开发者构建与 CI 验证

CI 在 Linux x86-64 上使用 Node.js 24.19.0、Bun 1.4.5、赛事 FAQ 指定的 acdev 1.2.3 稳定版和官方同版本 `@acde/api`。CLI、Linux 运行时和开发工具的 SHA-256 记录于 `tools/install-acdev-1.2.3.sh`。完整命令见 `.github/workflows/check.yml`。[星探计划 FAQ](https://0x00.community/zh-CN/events/star-hunter/)

```sh
git submodule update --init --depth 1
bun install --frozen-lockfile
(cd upstream/puter && npm ci)
node tools/build-puter.mjs
node tools/stage.mjs
acdev check --platform linux
acdev build
acdev check .acde
```

构建输出在 `.acde`。标准 `acdev build` 会按 `backend.files` 将 Node、原版服务、桌面及全部依赖复制到 `backend/puter-engine/`，保留 npm 工作区链接和可执行权限。启动器直接使用安装包中的 Node，SQLite、密钥和用户文件仍写入宿主提供的 `ACDE_APP_DATA`。下载当前提交的 `puter-linux-x86_64` 构件后，可以在图形归档工具中逐层解开 ZIP 和其中的 TAR。将解出的 `package.json`、`backend` 和 `web` 一起放在同一个目录，再按上面的图形安装步骤操作。开发环境也可以执行 `tar -xf puter-linux-x86_64.tar -C <目标目录>`。独立预览可执行 `node tools/stage.mjs --preview`，然后运行 `node .puter-stage/preview/desktop/runtime/main.cjs`，打开 `http://puter.localhost:4195`。支持通过 `PUTER_DESKTOP_DATA` 指定测试数据目录。[构建与安装包](https://github.com/0x00-Migration/app-puter-sunjx3316-cell/actions/workflows/check.yml)

`tests/package-cycles.mjs` 从只读的安装包目录启动原版服务，在仅有本机回环的 Linux 网络环境中用 Chromium 进行验收。第一轮使用空白应用数据目录。应用进程和浏览器完全退出后，第二轮用第一轮的账号登录，先核对网格视图、保存文件的字节和回收站记录，再在保留的目录下运行整套流程。两轮都覆盖本机注册与密码登录、目录、上传下载、编辑保存、BOM/CRLF 字节、并发冲突与草稿、跨窗改名及回收。最后再次重启，核对列表视图和两轮的已保存文件及回收站记录。浏览器崩溃、未捕获的页面或服务异常、以及超时都会使验收失败。

`tests/native.e2e.ts` 使用 acdev 1.2.3 测试宿主，验证原生窗口自动打开、本机注册和登录、建文件夹、上传、编辑及保存后读回。GitHub Actions 还在只保留回环接口的环境中，通过安装包的私有 Unix 套接字验证原版 GUI、API 和跨窗操作。评审提供的干净 Dopame OS 上的图形安装与完整两轮操作可按上述步骤复核。[Linux 安装包及原生验收记录](https://github.com/0x00-Migration/app-puter-sunjx3316-cell/actions/workflows/check.yml)
