[简体中文](README.md) · [English](README.en.md) · **[在线虚构演示（Live Demo）](https://saltcraft.github.io/life-archive/)** · [![CI](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml) · [![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE) · `v1.2.0`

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

直接打开 [GitHub Pages 在线演示](https://saltcraft.github.io/life-archive/)，或从 [Releases](https://github.com/saltcraft/life-archive/releases) 下载单文件 `life-archive-demo-v1.2.0.html` 双击即可完全离线运行。

演示预置「折纸河岸」虚构档案，改动默认保存在当前浏览器本地存储中（清除站点存储即重置）。若浏览器处于隐私模式禁写或存储配额已满，页面仍可只读浏览，且会在写入时明确提示**仅本次打开有效、刷新后会丢失**——请勿在浏览器演示中存放真实日记。

### B · 运行本地完整档案（推荐预编译包，无需 Node.js）

1. 在 Windows、macOS 或 Linux 安装 **Python 3.11+**；
2. 从 [Releases](https://github.com/saltcraft/life-archive/releases) 下载 `life-archive-v1.2.0-prebuilt.zip` 并解压（已内含预编译前端 `studio/frontend/dist/`，**不需要安装 Node.js**）；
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

然后按上节方式执行启动脚本。默认数据目录为仓库下的 `data/`；启动前设置环境变量 `LIFE_ARCHIVE_DATA_DIR` 可指定自选数据根目录。

## 十年后如何脱离 Life Archive 读回你的数据

即便未来你不再运行本软件，你的档案也完全掌握在自己手中，没有任何私有加密锁定：
- **标准 SQLite 单文件**：全部日记原文（`entries`、`paragraphs`）、摘句（`quotes`）、图文关联与历史回应均以明文 UTF-8 存在本地 `personal.sqlite` 中，任何 SQLite 浏览器或脚本都可直接导出；
- **原图文件本地直存**：导入的照片以独立原格式文件保存在对应数据目录中，随时可直接拷走；
- **离线校验备份与明文快照**：使用下方命令可导出目录级离线备份，包内同时包含 SQLite 副本、原图文件、`SHA-256` 校验清单，以及一份全量人类可读的 UTF-8 **`snapshot.json`**，不装任何数据库软件也能用文本编辑器打开读回：

```sh
python -B -m studio.backend.backup_restore export_backup data/backup --scope personal
python -B -m studio.backend.backup_restore verify_restore data/backup --root data/rehearsal --scope personal
```

*(注：自定义 `LIFE_ARCHIVE_DATA_DIR` 时请将示例路径替换为该根下的独立目录。`restore` 用于还原到空目录，`verify_restore` 会额外在演练副本中校验可写性。后续版本计划提供图形化一键备份与 Markdown/TXT 导入导出。)*

## 本地安全

服务仅监听 `127.0.0.1` 的随机端口，通过随机会话路径、同源校验、写入 Token 与严格 CSP 限制访问；便携演示的 CSP 禁止任何网络连接。仅安装依赖和首次载入在线演示页面需要网络。

## 技术、变更记录与许可

Python、SQLite、Waitress、Pillow、React、TypeScript、Vite 与 Framer Motion。更多说明见 [设计原则](docs/DESIGN_PRINCIPLES.md) 与 [更新日志](CHANGELOG.md)。代码使用 [MIT License](LICENSE)。
