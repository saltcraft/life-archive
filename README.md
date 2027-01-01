[简体中文](README.md) · [English](README.en.md) · **[在线虚构演示（Live Demo）](https://saltcraft.github.io/life-archive/)** · [![CI](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml) · [![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE) · `v1.6.0`

# Life Archive

**一座只存放在你电脑里的安静人生档案：收下日记原文与个人照片，不改写当年字句、不联网、不做实时 AI 评判，日后随时循着一句旧话回到那一整篇。**

![虚构演示的静默舞台](docs/assets/stage-desktop.png)

## 它解决什么，以及核心原则

- **原文不可改写，句句可回溯**：收纳后保留原始日记的字句、段落和次序；你在文中划下的一句会落在封面，点击即可回到原段与全文。
- **来源各自独立**：原始日记、个人照片、历史 AI 回应与后期理解各自保留出处；照片可以独立存在，历史回应保留独立阅读视图。
- **纯本地、零外网、零打扰**：应用仅在本机回环运行，零云端上传、零账号、零遥测、零打卡催促；阅读不需要连接任何 AI 服务。

## 刻意不做什么（Non-goals）

为了长期克制与可维护，Life Archive 明确**不做**以下方向：
- 不做强制云同步、账号登录或社交广场；
- 不做日更打卡、连续天数统计或弹窗推送式“那年今日”；
- 不做花哨的富文本排版编辑器或把封面塞满功能入口的“每日随手记”工具；
- 不接入实时 AI 聊天、自动总结或“写完即受评”的评分体系；
- 不拆分“大众版 / 作者版”两套割裂代码，始终维护同一套透明代码底座。

## 浏览与整理体验

- **静默舞台与磁力翻句**：封面默认加权随机呈现摘句与照片，摘句附日期落款。向前继续偶遇，向后回看已走过的线索，也可按年月与原文字句直接查阅。
- **查阅摘句与原段折返**。在「查阅」中按原文日期或摘录日期回看已确认的摘句。点开摘句直达原段，返回时保留原来的筛选、排序和列表位置。
- **无压迫阅读**：阅读正文时静置 7 秒或按 `F` 进入余光留白，移动指针或滚动唤回界面。短暂折返历史回应或查阅后可续读原段，原文中的连续长横线独立成行。
- **纸色**。在阅读设置中选择「暖纸」「暗纸」或「跟随系统」。默认暖纸，照片保持原色。
- **看看那几天**。在篇末打开居中纸面卡片，可在前后 7 天与前后 30 天间来回切换。同月仅注明月份的材料默认折叠。独立照片可从卡片打开，也可从看图页回望同期材料，折返时回到原位。
- **在正文中摘句**。选中同一段内的文字，点「留下这句话」即可保存。按 `Esc` 可取消选区。可读包按北京时间（UTC+8）标注摘录日期，没有可靠时间时留空。
- **整理分三级**。从「整理」进入「提醒」「收日记」或「按篇整理」，再选择具体任务。「提醒」用细下划线区分「待摘句」「未关联回应」两个标签，展开底部的「暂不处理」可恢复提醒。「收日记」分为「手写一篇」和「批量导入」。在「按篇整理」中可切换相邻篇目，展开「历史回应」补录回应。
- **先预览再收下**。手写日记可预览排版，暖纸表单在出错字段旁提示修正。日记、回应和批导草稿在同一次打开期间随页面切换保留，刷新或关闭后可能丢失。
- **照片与暂存箱**：影集与散照分栏浏览，支持批量移入暂存箱、恢复与二次确认后彻底清除（电脑中的相册原件始终保留）。

![虚构手稿的正文阅读视图](docs/assets/reader-desktop.png)

## 快速开始

### A · 先体验虚构演示（免安装）

直接打开 [GitHub Pages 在线演示](https://saltcraft.github.io/life-archive/)，或从 [Releases](https://github.com/saltcraft/life-archive/releases/tag/v1.6.0) 下载单文件 [`life-archive-demo-v1.6.0.html`](https://github.com/saltcraft/life-archive/releases/download/v1.6.0/life-archive-demo-v1.6.0.html) 双击即可完全离线运行。

演示预置「折纸河岸」虚构档案，改动默认保存在当前浏览器本地存储中（清除站点存储即重置）。若浏览器处于隐私模式禁写或存储配额已满，页面仍可只读浏览，且会在写入时明确提示**仅本次打开有效、刷新后会丢失**——请勿在浏览器演示中存放真实日记。

### B · 运行本地完整档案（推荐预编译包，无需 Node.js）

1. 在 Windows、macOS 或 Linux 安装 **Python 3.11+**；
2. 从 [Releases](https://github.com/saltcraft/life-archive/releases/tag/v1.6.0) 下载 [`life-archive-v1.6.0-prebuilt.zip`](https://github.com/saltcraft/life-archive/releases/download/v1.6.0/life-archive-v1.6.0-prebuilt.zip) 并解压（已内含预编译前端 `studio/frontend/dist/`，**不需要安装 Node.js**）；
3. 在解压目录安装 2 个后端依赖并启动：

```sh
python -m pip install -r studio/backend/requirements.txt
```

Windows 在 PowerShell 运行 `./scripts/start.cmd`，macOS / Linux 运行 `./scripts/start.sh`（若系统仅提供 `python3`，用 `python3` 替换上述命令中的 `python`）。首次打开为空档案，可先收下第一篇日记或导入照片；运行 `start-demo.cmd` / `start-demo.sh` 可体验独立的本地虚构库。

#### 可选 · Windows 11 原生桌面阅读窗

在同一个 Python 环境中安装桌面组件，再从 PowerShell 启动：

```powershell
python -m pip install -r studio/backend/requirements-desktop.txt
./scripts/start-desktop.cmd
```

有未保存内容时，WebView2 先在页内显示暖纸确认框，可继续编辑或放弃更改。页面在 500 毫秒内未应答时，Windows 会弹出原生确认框。原生窗口的标题栏随封面、正文和回应分别适配暖纸与暗纸，共六种配色，按 `F11` 可全屏或退出全屏。运行 `./scripts/install-start-menu.cmd` 可为当前用户添加 Life Archive 开始菜单条目。可选桌面组件缺失时会回退至 Chrome 或 Edge 独立应用窗，系统找不到这两个浏览器时使用默认浏览器。

### C · 从源码完整构建（适合开发者）

克隆仓库后，需安装 Python 3.11+ 与 Node.js 20.19+（20.x）或 22.12+：

```sh
python -m pip install -r studio/backend/requirements.txt
npm --prefix studio/frontend ci
npm --prefix studio/frontend run build
```

## 升级与数据目录

**升级前请关闭所有实例，手工备份完整数据目录。** 从 v1.5.1 升级至 v1.6.0，数据库仍为 v4，无需迁移，依赖不变。没有临时覆盖或持久绑定时，首次启动会在安装目录的 `data/personal/` 创建空库。虚构演示使用 `data/demo/fixture/`。使用持久绑定的个人档案时，可给服务或桌面启动命令加上 `--require-external`，也可在创建个人快捷方式时启用。找不到绑定时会停止启动，防止回退至内置目录。换到新解压目录前，请先确认沿用哪份数据。

**从 v1.4 起，外置空目录不会在启动时自动建库。** 在工程根目录运行 `python -B -m studio.backend.server show-config`，将末尾的 `show-config` 换成下表中的命令即可管理。根目录指**包含** `personal/` 的那一级，例如 `D:\LifeArchiveData` 或 `"$HOME/LifeArchiveData"`。请使用与工程、配置文件互不重叠的绝对路径，避开 `..`、符号链接和目录联接。

| 命令 | 用途 |
| --- | --- |
| `show-config` | 查看持久绑定、当前生效目录和状态。 |
| `set-data-dir ROOT` | 记住目录，不创建数据库。换到新目录后仍需初始化或关联。 |
| `init-archive [ROOT]` | 在空的或尚不存在的 `personal/` 中新建档案并分配身份。 |
| `attach-archive [ROOT]` | 核验并关联已有 v4 个人库。原有 v1.3.1 外置库请用此命令。 |
| `relocate-archive ROOT` | 自行完整搬迁后，核对原身份并更新绑定位置。 |
| `clear-data-dir` | 清除持久配置，保留档案文件。 |

省略 `[ROOT]` 时使用已配置的目录。Windows 默认将配置保存在 `%LOCALAPPDATA%/LifeArchive/config.json`，Linux 和 macOS 使用 `$XDG_CONFIG_HOME/life-archive/config.json`，未设置时使用 `~/.config/life-archive/config.json`。可用 `LIFE_ARCHIVE_CONFIG_PATH` 指定配置文件。非空的 `LIFE_ARCHIVE_DATA_DIR` 在启动时优先于持久配置。此时初始化和关联只作用于临时指定的目录，不改持久绑定。管理长期使用的库前请先取消该变量。

外置盘断联、数据库异常、已绑定的 `personal/archive_identity.json` 丢失或身份不符时，程序会停止打开。请先接回磁盘或恢复原身份文件。切换目录不会搬迁或合并数据。桌面窗与控制台共用进程锁，Windows 使用命名互斥体，Linux 和 macOS 使用非阻塞文件锁。同一工作区已被占用时，请切回原窗口或关闭原实例。

从 v1.2.0（v3）升级时，默认库仍会先在 `migration_backups/` 保存并校验 SQLite 副本，再迁至 v4。备份失败会停止迁移，迁移失败会回滚。自动副本不含照片等文件。外置关联仅接受 v4，不会升级旧库。

## 批量导入与历史回应

进入「整理 → 收日记 → 批量导入」，选择 UTF-8 Markdown、TXT、CSV、文件夹、Notion 导出 ZIP 或本应用的可读包。先检查预览、跳过原因和重复候选，再确认写入。本机版每批最多 2,000 个文件，上传上限 256 MiB，解压上限 512 MiB。确认修改超过 256 KiB 时请分批操作。便携端每批最多 500 个文件。

预览仅在内存中暂存 15 分钟。过期后点「重新校验原批次」，只有内容一致、能唯一匹配的项目才回填修改，新发现的重复项会取消勾选。服务端在写锁内复核重复和关联变化。遇到 HTTP 409 冲突时，先核对提示再确认写入。

篇目可只记年、月或保留日期未详。原题留空与原题恰为「无题」分别保存。历史 AI 回应可独立收纳，保留标题、引用与表格。明确的材料声明优先，同时声明两种身份的文件会跳过。关联旧篇时只接受唯一正文匹配，确认时再次核对。照片缺少拍摄日期证据时保留未知。

### 可选 HEIC / HEIF

本机版只需 Waitress 和 Pillow 即可启动。要导入 HEIC/HEIF，请在启动器所用的 Python 环境中追加安装并重启。

```sh
python -m pip install -r studio/backend/requirements-heic.txt
```

程序保留原图，另生成用于展示的 JPEG。缺少组件或原生库加载失败时，批导提示并跳过相应图片。便携 HTML 和在线演示不解码 HEIC。遇到声明了 HEIC 原件的可读包，无法保留原件时也会跳过配对 JPEG。可改用已装组件的本机版，或自行转换后补挂。

## 备份、导出与恢复

在「阅读设置」打开「备份与导出」。两种 ZIP 都可能包含明文和原图，请妥善保存。

- **十年可读包**适合脱离软件阅读。解压后从 README、日记和历史回应 Markdown、已确认摘句及照片索引开始。暂存箱内容不导出。批量回导仅恢复日记原文、正文内符合要求的图片和历史 AI 回应，不恢复摘句锚点、独立相册结构或历史原件保护。
- **完整备份（SQLite 灾备）**仅由本机服务生成，包含 SQLite、关联原图及展示图、暂存箱、UTF-8 `snapshot.json` 和 SHA-256 清单。恢复档案结构请用此包。另行保留外部文件、阅读偏好和桌面配置。
- 便携 HTML 仅导出可读包。浏览器存储取决于浏览器、来源和页面路径，更换文件名、清理站点数据或浏览器限制存储都可能让旧存档不可见。

请先关闭正在运行的实例。下列命令分别导出、演练和恢复。去掉导出目标的 `.zip` 后缀可以生成目录包。演示库使用 `--scope fixture`。如使用外置根，请将所有示例路径替换为该根下互相独立的路径。恢复目标须为新目录或空目录，且位于现用库之外。

```sh
python -B -m studio.backend.backup_restore export_backup data/backup.zip --scope personal
python -B -m studio.backend.backup_restore verify_restore data/backup.zip --root data/rehearsal --scope personal
python -B -m studio.backend.backup_restore restore data/backup.zip --root data/restored --scope personal
```

**`verify_restore` 会向演练副本写入虚构验证记录。切勿直接将演练副本作为正式库。** 需要正式恢复时，用原始备份另行执行 `restore`，检查独立恢复结果后再安排替换。命令不会自动切换现用库。

## 开发与测试

从独立测试副本的根目录运行。取消 `LIFE_ARCHIVE_DATA_DIR`，将 `LIFE_ARCHIVE_CONFIG_PATH` 指向工程外临时目录中尚不存在的配置文件绝对路径。分别在仅基础依赖及追加 HEIC 的环境运行后端测试。浏览器检查需可用的 Playwright 和 Chromium，可通过 `LA_PYTHON`、`LA_PLAYWRIGHT`、`LA_TEST_BROWSER`、`LA_PORTABLE_FILE` 指定工具和产物。Windows 交互式桌面可安装桌面依赖并设置 `LA_DESKTOP_GUI_TEST=1`，验证原生选字和关窗确认。无图形界面时不设置此变量。

```sh
python -B -X utf8 -m unittest discover -s studio/tests -p "test_*.py" -v
npm --prefix studio/frontend run build
npm --prefix studio/frontend run build:portable-demo
node studio/tests/test_encounter.mjs
node studio/tests/test_nearby.mjs
node studio/tests/test_quote_catalog.mjs
node studio/tests/portable_checks.mjs
node studio/frontend/checks/v11-fixture.cjs
node studio/frontend/checks/stage-motion.cjs
node studio/frontend/checks/v13-entry.cjs
node studio/frontend/checks/v13-export.cjs
node studio/frontend/checks/v13-batch-import.cjs
node studio/frontend/checks/v14-quotes.cjs
node studio/frontend/checks/v14-intake.cjs
node studio/frontend/checks/v15-theme.cjs
node studio/frontend/checks/v15-nearby.cjs
node studio/frontend/checks/v15-nearby-photos.cjs
node studio/frontend/checks/v16-quotes-lookup.cjs
node studio/frontend/checks/v16-lookup-return.cjs
```

## 本地安全

服务仅监听 `127.0.0.1` 的随机端口，通过随机会话路径、同源校验、写入 Token 与严格 CSP 限制访问；便携演示的 CSP 禁止任何网络连接。仅安装依赖和首次载入在线演示页面需要网络。

## 技术、变更记录与许可

Python、SQLite、Waitress、Pillow、React、TypeScript、Vite 与 Framer Motion。更多说明见 [设计原则](docs/DESIGN_PRINCIPLES.md) 与 [更新日志](CHANGELOG.md)。代码使用 [MIT License](LICENSE)。
