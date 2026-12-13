[简体中文](README.md) · [English](README.en.md) · **[在线虚构演示（Live Demo）](https://saltcraft.github.io/life-archive/)** · [![CI](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml) · [![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE) · `v1.3.1`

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
- **无压迫阅读**：阅读正文时静置 7 秒或按 `F` 进入余光留白，移动指针或滚动唤回界面。短暂折返历史回应或查阅后可续读原段，原文中的连续长横线独立成行。
- **全文流式划句与跨篇整理**：在原文中直接拖选确认摘句，支持就地高亮与撤回，并可通过 `‹ 上一篇` / `下一篇 ›` 连续整理相邻篇目。
- **照片与暂存箱**：影集与散照分栏浏览，支持批量移入暂存箱、恢复与二次确认后彻底清除（电脑中的相册原件始终保留）。

![虚构手稿的正文阅读视图](docs/assets/reader-desktop.png)

## 快速开始

### A · 先体验虚构演示（免安装）

直接打开 [GitHub Pages 在线演示](https://saltcraft.github.io/life-archive/)，或从 [Releases](https://github.com/saltcraft/life-archive/releases) 下载单文件 `life-archive-demo-v1.3.1.html` 双击即可完全离线运行。

演示预置「折纸河岸」虚构档案，改动默认保存在当前浏览器本地存储中（清除站点存储即重置）。若浏览器处于隐私模式禁写或存储配额已满，页面仍可只读浏览，且会在写入时明确提示**仅本次打开有效、刷新后会丢失**——请勿在浏览器演示中存放真实日记。

### B · 运行本地完整档案（推荐预编译包，无需 Node.js）

1. 在 Windows、macOS 或 Linux 安装 **Python 3.11+**；
2. 从 [Releases](https://github.com/saltcraft/life-archive/releases) 下载 `life-archive-v1.3.1-prebuilt.zip` 并解压（已内含预编译前端 `studio/frontend/dist/`，**不需要安装 Node.js**）；
3. 在解压目录安装 2 个后端依赖并启动：

```sh
python -m pip install -r studio/backend/requirements.txt
```

Windows 在 PowerShell 运行 `./scripts/start.cmd`，macOS / Linux 运行 `./scripts/start.sh`（若系统仅提供 `python3`，用 `python3` 替换上述命令中的 `python`）。首次打开为空档案，可先收下第一篇日记或导入照片；运行 `start-demo.cmd` / `start-demo.sh` 可体验独立的本地虚构库。

#### 可选 · Windows 11 原生暖纸桌面阅读窗

在同一个 Python 环境中安装桌面组件，再从 PowerShell 启动：

```powershell
python -m pip install -r studio/backend/requirements-desktop.txt
./scripts/start-desktop.cmd
```

原生窗口使用 WebView2，标题栏随封面、正文和回应换色，按 `F11` 可全屏或退出全屏。运行 `./scripts/install-start-menu.cmd` 可为当前用户添加 Life Archive 开始菜单条目。可选桌面组件缺失时会回退至 Chrome 或 Edge 独立应用窗，系统找不到这两个浏览器时使用默认浏览器。

### C · 从源码完整构建（适合开发者）

克隆仓库后，需安装 Python 3.11+ 与 Node.js 20.19+（20.x）或 22.12+：

```sh
python -m pip install -r studio/backend/requirements.txt
npm --prefix studio/frontend ci
npm --prefix studio/frontend run build
```

## 升级与数据目录

**从 v1.2.0 升级前，请关闭所有实例并手工备份完整数据目录。** 首次打开旧库时，程序先在库内的 `migration_backups/` 保存并校验一份迁移前 SQLite 一致性副本，再把 Schema 从 v3 迁至 v4。旧篇目的日期精度默认为日。备份失败会停止迁移，迁移失败会回滚。自动副本仅含数据库，照片等文件需随手工备份保留。不要用旧版写入已升级的库。

默认数据根是安装目录的 `data/`。正式库在根下的 `personal/`，虚构演示在 `demo/fixture/`。换到新的解压目录前，请确认将沿用哪份数据。也可以在同一个终端指定独立数据根后启动。

- Windows PowerShell 先执行 `$env:LIFE_ARCHIVE_DATA_DIR = 'D:\LifeArchiveData'`，再运行 `.\scripts\start.cmd`。
- macOS / Linux 可运行 `LIFE_ARCHIVE_DATA_DIR="$HOME/LifeArchiveData" ./scripts/start.sh`。

使用绝对路径，避免相对路径、`..`、符号链接、目录联接以及与默认正式库重叠的目录。旧版自定义配置不符合规则时，请先修正。未设置或留空时使用默认根。切换目录**不会自动搬迁、复制或合并**档案。新的空目录会打开空库。移除变量并重启即可回到默认布局。不要从多个实例同时写入同一库。

## 批量导入与历史回应

在「整理」下选「批量导入」，选择 UTF-8 Markdown、TXT、CSV、文件夹、Notion 导出 ZIP 或本应用的可读包。先检查预览、跳过原因和重复候选，再确认写入。本机版每批最多 2,000 个文件，上传上限 256 MiB，解压上限 512 MiB。确认修改超过 256 KiB 时请分批操作。便携端每批最多 500 个文件。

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

下列命令分别导出、演练和恢复。去掉导出目标的 `.zip` 后缀可以生成目录包。演示库使用 `--scope fixture`。如使用外置根，请将所有示例路径替换为该根下互相独立的路径。恢复目标须为新目录或空目录，且位于现用库之外。

```sh
python -B -m studio.backend.backup_restore export_backup data/backup.zip --scope personal
python -B -m studio.backend.backup_restore verify_restore data/backup.zip --root data/rehearsal --scope personal
python -B -m studio.backend.backup_restore restore data/backup.zip --root data/restored --scope personal
```

**`verify_restore` 会向演练副本写入虚构验证记录。切勿直接将演练副本作为正式库。** 需要正式恢复时，用原始备份另行执行 `restore`，检查独立恢复结果后再安排替换。命令不会自动切换现用库。

## 开发与测试

从仓库根目录运行。使用专门的临时数据根，分别在仅基础依赖及追加 HEIC 的环境运行后端测试。浏览器检查需可用的 Playwright 和 Chromium，可通过 `LA_PYTHON`、`LA_PLAYWRIGHT`、`LA_TEST_BROWSER`、`LA_PORTABLE_FILE` 指定工具和产物。Windows 交互式桌面可安装桌面依赖并设置 `LA_DESKTOP_GUI_TEST=1`。

```sh
python -B -X utf8 -m unittest discover -s studio/tests -p "test_*.py" -v
npm --prefix studio/frontend run build:portable-demo
node studio/tests/test_encounter.mjs
node studio/tests/portable_checks.mjs
node studio/frontend/checks/v11-fixture.cjs
node studio/frontend/checks/stage-motion.cjs
node studio/frontend/checks/v13-entry.cjs
node studio/frontend/checks/v13-export.cjs
node studio/frontend/checks/v13-batch-import.cjs
```

## 本地安全

服务仅监听 `127.0.0.1` 的随机端口，通过随机会话路径、同源校验、写入 Token 与严格 CSP 限制访问；便携演示的 CSP 禁止任何网络连接。仅安装依赖和首次载入在线演示页面需要网络。

## 技术、变更记录与许可

Python、SQLite、Waitress、Pillow、React、TypeScript、Vite 与 Framer Motion。更多说明见 [设计原则](docs/DESIGN_PRINCIPLES.md) 与 [更新日志](CHANGELOG.md)。代码使用 [MIT License](LICENSE)。
