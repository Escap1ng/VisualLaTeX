<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme-hero-dark.svg">
    <img src="assets/readme-hero-light.svg" alt="VisualLaTeX Studio" width="100%">
  </picture>
</p>

<h1 align="center">VisualLaTeX Studio</h1>

<p align="center">
  <i>Vide quod scripsisti.</i><br>
  在现有 LaTeX 文档上直接可视化编辑，本机编译并导出 PDF。
</p>

<p align="center">
  <a href="https://github.com/Escap1ng/VisualLaTeX/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Escap1ng/VisualLaTeX?style=flat-square&amp;labelColor=111216&amp;color=16a36a"></a>
  <a href="https://github.com/Escap1ng/VisualLaTeX/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Escap1ng/VisualLaTeX/ci.yml?branch=main&amp;label=ci&amp;style=flat-square&amp;labelColor=111216&amp;color=16a36a"></a>
  <a href="https://github.com/Escap1ng/VisualLaTeX/actions/workflows/deploy-pages.yml"><img alt="Pages" src="https://img.shields.io/github/actions/workflow/status/Escap1ng/VisualLaTeX/deploy-pages.yml?branch=main&amp;label=pages&amp;style=flat-square&amp;labelColor=111216&amp;color=16a36a"></a>
  <img alt="Node.js 22+" src="https://img.shields.io/badge/Node.js-22%2B-16a36a?style=flat-square&amp;labelColor=111216">
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-16a36a?style=flat-square&amp;labelColor=111216">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/Escap1ng/VisualLaTeX?style=flat-square&amp;labelColor=111216&amp;color=16a36a"></a>
</p>

<p align="center">
  <a href="README.en.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="#概览">概览</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#pdf-直编">PDF 直编</a> ·
  <a href="#能力">能力</a> ·
  <a href="#开发与验证">开发</a> ·
  <a href="#参与贡献">参与贡献</a> ·
  <a href="#许可">许可</a>
</p>

---

## 概览

VisualLaTeX Studio 面向已有 LaTeX 文档：导入后直接修改文字、标题、格式与公式，保留完整源码、多文件结构、参考文献与 ZIP 资源，并可调用本机工具链完成真实编译和 PDF 导出。

- **可视化优先**：文字、标题、列表、公式、引用与标签可直接点击修改，未改动的源码原样保留。
- **两种运行方式**：静态页面专注编辑；本地服务增加 LaTeX / PostScript 编译、PDF 预览与导出。
- **本机处理**：编译、预览和导出只在本机服务中执行，源码不上传第三方；公式编辑器及其字体随包离线加载。

完整 LaTeX 文档默认进入「可视化编辑」。直接修改文字和标题，用工具栏调整格式；单击排版后的公式，使用图形输入框编辑分式、上下标等内容。引用和标签显示为可读条目，单击即可修改，无需切换源码。只修改需要改动的内容，切换文件会记住当前会话中为各文件选择的编辑模式。

「源码编辑」随时可用，适合修改导言区、自定义宏和复杂结构。BibTeX、PostScript、章节片段及未完成的文档可直接编辑源码，并保存、导出；它们不会被强行转换成可视化内容。PostScript 当前支持源码编辑和渲染，不提供任意图形对象的可视化修改。

<p align="center">
  <img src="screenshots/studio-workspace.jpg" alt="VisualLaTeX Studio 工作台" width="100%">
</p>
<p align="center"><sub>工作台：左侧文件树，中间可视化文稿，右侧文档结构与引用索引。</sub></p>

## 快速开始

默认项目包含 `main.tex`、`references.bib` 和 `drawing.ps`。同一套前端支持两种运行方式：

| 运行方式 | 打开或启动 | 可用功能 |
| --- | --- | --- |
| 静态页面 | 双击 `index.html`，或访问 GitHub Pages | 可视化与源码编辑、多文件项目、导入导出、本机草稿；不编译 |
| 本地服务 | `node server/server.mjs`，或在 Windows 双击 `Start.cmd` | 静态页面的全部功能，另加 PDF 直编、编译、预览与导出 |

只想编辑时双击 `index.html`；需要编译、预览或导出 PDF 时按下文启动本地服务。

### Windows

安装 [Node.js 22 或更新版本](https://nodejs.org/en/download)，解压源码包。已有 XeLaTeX 时可直接双击 `Start.cmd`。双击后保持终端运行，按 Ctrl+C 停止。若默认端口被占用，启动器会提示另用临时端口。

**中文 PDF 直编**推荐 XeLaTeX。没有本机发行版时，在源码目录用 PowerShell 执行以下命令，首次安装需要联网。

```powershell
.\scripts\setup-xelatex.ps1
.\Start.cmd
```

脚本校验并解压 Windows 版 TinyTeX 和[固定版本的中文支持包](scripts/chinese-packages.json)，写入项目的 `.tools/TinyTeX`。可改用已有 TeX Live。PDF 直编通过内置 PDF.js 显示页面，无需 Ghostscript。

若要使用 Tectonic 和 Ghostscript 的组合，可选用原有的安装流程。

```powershell
.\scripts\setup-windows.ps1
.\scripts\start.ps1
```

如果 PowerShell 的默认执行策略阻止脚本，可对这一次调用使用 `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1`，启动脚本同理；无需修改系统执行策略。

安装脚本下载固定版本的 Tectonic 0.17.0、Ghostscript 10.08.0 和解压工具，校验官方发布的 SHA-256 后放入项目根目录的 `.tools`。它只解包安装器，不运行安装器、不写注册表、不覆盖项目文件。再次执行会保留已存在的工具；失败时下载和暂存文件会留在 `.tools` 便于检查。第三方引擎未包含在源码包中，各自许可保留在下载包内。

启动后在浏览器打开终端显示的地址，默认是 `http://127.0.0.1:4173`。更换端口可用 `.\scripts\start.ps1 -Port 4174`。终端需保持运行；按 Ctrl+C 退出。

### macOS、Linux 或已有工具链

安装 [Tectonic](https://tectonic-typesetting.github.io/book/latest/installation/index.html) 或 XeLaTeX，以及 [Ghostscript](https://ghostscript.com/releases/gsdnld.html)，确保可执行文件在 PATH 中，然后运行：

```bash
node server/server.mjs
```

也可用以下环境变量指定已有引擎的**可执行文件路径**：`VISUALLATEX_TECTONIC`、`VISUALLATEX_XELATEX`、`VISUALLATEX_GHOSTSCRIPT`；XeLaTeX 的文献工具可用 `VISUALLATEX_BIBTEX`、`VISUALLATEX_BIBER`。显式设置 XeLaTeX 可选择本机 TeX 发行版；不要同时指定两个 LaTeX 引擎。

Tectonic 首次编译会按需联网下载宏包和字体支持文件，之后可复用缓存；源码在本机编译，不上传到第三方。Windows 启动脚本将缓存放在 `.tools/cache`；也可设置 `TECTONIC_CACHE_DIR`。已有本机 TeX 发行版按其自身方式管理宏包与字体。

## 编辑与导出

1. 用「添加文件」加入文件，或用「打开文件夹」「打开项目」导入目录/ZIP。
2. 从左侧选择 `main.tex` 等完整 LaTeX 文档，在「可视化编辑」中修改文字、标题和格式；单击公式、引用或标签直接编辑。自定义宏和复杂结构可切换到「源码编辑」修改，再返回可视化继续写作。
3. 用「下载文件」导出当前文件，或用「导出 ZIP」保存整个项目及资源。
4. 选择编译目标：LaTeX 使用完整的主文档，PostScript 使用 `.ps` / `.eps` 文件，点击编译/渲染或按 Ctrl/Cmd+Enter。
5. 在预览区检查生成的 PDF。LaTeX 项目可以点「在 PDF 上编辑」进入直编，或点「导出 PDF」保存结果。编译失败可查看日志，也可取消运行中的任务。

修改源码后，旧 PDF 会标记为过期；导出会先编译当前内容，避免将旧结果误当成最新版本。编译失败时保留上次预览，项目源码保持可编辑。

本机安装 Ghostscript 后，预览以分页图片显示，不依赖浏览器自带 PDF 阅读器；可用「上一页」「下一页」切换。未安装 Ghostscript 时会明确提示，并尝试浏览器原生 PDF 预览，仍可导出完整 PDF。图片预览最多显示前 100 页，每页固定为 1200×1600 的适配画布（保留整页比例），不影响原 PDF 的页面尺寸、矢量内容和全部页数。每页按需生成，默认最多等待 20 秒；失败可以重试。图片预览不提供文字选择，请在导出的 PDF 中复制文本。

`file://` 和 GitHub Pages 的静态版本只提供编辑，不执行编译。浏览器草稿按来源隔离；从旧离线页面切到本地服务前，请先导出 ZIP，再在本地服务中打开。

打开文件夹或项目包会在确认后替换当前项目；添加文件会保留已有文件，并自动为重名文件另起名称。源码中已有的 `\input`、图片路径和引用键不会因重命名文件而自动重写。

## PDF 直编

从本机服务打开**可信的 LaTeX 项目**，选好主文件，点「PDF 直编」。可以直接点击纸面文字输入、拖选设粗体、点公式打开 MathLive、点引用查看目标，或拉动图片右下角调宽。右侧「源码」显示原文件，选中源码后点「定位到 PDF」即可反查。

![在编译后的中文论文上检查第三个相同数值的宏来源](screenshots/pdf-macro.png)

同一个 `93.2%` 可能来自正文、宏调用或宏别名。点上图第三处，选择「仅改此处」会展开本次调用，选择「修改宏定义」会影响共用该定义的调用。两种操作均可撤销。不能唯一确认来源的内容仍可从源码编辑。

键入时立即显示临时文字。停顿后自动排版，「已完整编译」才代表当前源码的完整输出。导出会等待当前版本完整编译成功。此模式依赖原始 LaTeX 工程，单独的成品 PDF 缺少可写回的项目源码。

用 `node scripts/pack-examples.mjs` 生成两份可直接在「打开项目」导入的 ZIP。详见[操作说明、支持边界和测试方法](docs/pdf-editing.md)。

## 能力

| 功能 | 支持范围 |
| --- | --- |
| 可视化修改 | 完整 LaTeX 文档默认可视化编辑；直接修改文字、标题、格式、列表、公式、引用及标签 |
| 图形公式编辑 | 公式排版显示；单击编辑分式、上下标等，支持行内/行间公式及 equation、align、gather 的普通和星号环境 |
| 完整源码 | `.tex`、`.latex`、`.sty`、`.cls`、`.bib`、`.ps`、`.eps` 及自定义扩展名的 UTF-8 文本文件 |
| 多文件工作区 | 新建、重命名、删除、设定主文件；保留相对目录结构 |
| 可视化/源码 | 切换时同步内容；记住各文件在当前会话中选择的模式；不完整 TeX、片段、BibTeX 和 PostScript 使用源码模式 |
| 引用与文献 | `\cite` / `\ref` / `\label` 显示为可读条目并可单击编辑；选择项目标签及 BibTeX 条目，修改引用键和可选注，新增文献条目 |
| 查找替换 | 当前文件查找、循环查找、单次替换、全部替换、区分大小写 |
| 撤销重做 | 每个文件独立历史，支持源码和可视化编辑；同一输入过程合并成一步 |
| PostScript | `.ps` / 文本 `.eps` 源码编辑、页面/过程导航、示例文件、UTF-8 与 Latin-1 编码；暂不支持任意 PS 图形的可视化修改 |
| 图片等资源 | 二进制文件按原始字节保存；二进制 EPS 保留为资源，可单独下载 |
| 项目 ZIP | 导入 stored/deflate ZIP，导出标准 ZIP；包含未打开文件的编辑及原始资源 |
| 本机草稿 | 整个项目单次保存；失败时显示状态；兼容旧版单文档草稿迁移 |
| LaTeX 编译 | 仅本地服务：Tectonic 或 XeLaTeX，带项目文件与资源、引用及参考文献处理 |
| PostScript 渲染 | 仅本地服务：Ghostscript 将 PS/EPS 转为 PDF；EPS 按 BoundingBox 裁切 |
| PDF 预览与导出 | 仅本地服务：编译目标选择、取消、错误日志、旧结果标记及当前版本导出 |
| PDF 直编 | 正文与格式、标题、公式、宏、引用和跨文件标签、表格、图宽和浮动位置、简单 TikZ 坐标、排版快照及试排 |

可视化引用使用项目中的章节标题、标签键和 BibTeX 作者、标题、年份等元数据帮助识别目标，不将这些提示当作编译后的引用编号或页码。最终引用编号、文献样式和公式排版以编译生成的 PDF 为准。

公式编辑窗口提供图形数学输入和标签/显示编号字段，保留公式分隔符、环境名及未编辑的原文。多行公式的标签和编号按所属行保留。自定义宏或当前渲染器不支持的复杂表达式仍可使用窗口中的高级输入或源码编辑。LaTeX 章节、基础格式、列表和简单图片保留可视化支持；其他复杂结构以可编辑原文块呈现。

<p align="center">
  <img src="screenshots/studio-formula.jpg" alt="公式工具" width="100%">
</p>
<p align="center"><sub>公式工具：图形输入、按行标签与编号，以及高级 LaTeX 输入。</sub></p>

新建 `main.tex` 会生成完整文档；其他 `.tex` 文件默认留空，适合 `\input` 的章节片段。新建 `.ps` / `.eps` 会提供对应模板。

## 快捷键

| 快捷键 | 操作 |
| --- | --- |
| Ctrl/Cmd + S | 保存本机项目草稿 |
| Ctrl/Cmd + F | 当前文件查找替换 |
| Ctrl/Cmd + Z | 撤销 |
| Ctrl/Cmd + Shift + Z / Ctrl + Y | 重做 |
| Ctrl/Cmd + Enter | 编译或渲染当前目标 |
| Tab | 在源码中插入两个空格 |

底栏的编码按钮可显式切换 UTF-8 / Latin-1。Latin-1 不能表达的字符不会被静默替换；需要输入这些字符时先切换编码。

## 数据与边界

- **项目规模**：最多 500 个文件、展开后 50 MB；ZIP 包最多 100 MB。加密、分卷和 ZIP64 包暂不支持。
- **草稿与备份**：浏览器自动保存容量由浏览器决定，可能小于项目导入上限。大项目请使用「导出 ZIP」备份；撤销历史仅保留在当前会话。
- **源码保真**：UTF-8 BOM、原始换行和未编辑的 LaTeX 源码块会被保留。可视化改动的区段会重新生成 LaTeX。
- **ZIP 元数据**：项目名称、主文件和当前文件记录在 ZIP 注释中，不占用或覆盖用户文件名；第三方重新打包可能移除这些设置，但源码和资源仍可导入。
- **编译**在工作台手动触发。PDF 直编默认开启自动排版，随时可以关闭。默认超时为 180 秒，可在日志中检查引擎报告的文件名和行号。
- **工具链**：Tectonic 提供 TeX/BibTeX 自动多遍处理；BibLaTeX/Biber 项目应使用安装了 Biber 的 XeLaTeX 工具链。中文及自定义字体需在工具链中可用。需要 shell-escape 的宏包（例如部分 minted 工作流）不受支持。
- **字体**：Tectonic 0.17.0 使用默认 ctex/Fandol 字体时，样例 PDF 的中文外观正常，但复制或文本提取的字符映射异常。Windows 上有对应系统字体时，可在文档中显式使用 `\usepackage[UTF8,fontset=windows]{ctex}`；该设置已在此 Windows 样例验证复制正常。应用不会自动修改项目的字体设置，其他平台和字体组合需自行核验。
- **服务边界**：服务仅绑定本机回环地址，检查 Host、Origin 和会话令牌；临时项目目录在任务结束后清理。Tectonic 使用 `--untrusted`，XeLaTeX 关闭 shell-escape，Ghostscript 使用 `SAFER`。这些选项**不是操作系统沙箱**，请编译可信的本机项目，不要将此服务改成公网编译服务。
- **可视化范围**：可视化编辑不提供完整 TeX 语法分析；正式排版与诊断以编译引擎结果为准。

## 开发与验证

Node.js 22+，无需安装 npm 包：

```bash
node --check src/js/main.js
node --check src/js/workspace.js
node --check src/js/project-model.js
node --check src/js/project-archive.js
node --check src/js/preview.js
node --check src/js/visual-math.js
node --check src/js/visual-references.js
node --check src/js/visual-references-ui.js
node --check vendor/mathlive/mathlive.min.js
node --check server/compiler.mjs
node --check server/pdf-preview.mjs
node --check server/server.mjs
node tests/smoke.mjs
node --test
```

测试覆盖源码往返、HTML 注入、草稿迁移、多文件历史、引用索引、PostScript/资源字节、ZIP 完整性、编译进程与本地服务边界、取消/过期结果及实际界面事件。新增回归覆盖公式/引用展示变化不改写原文、只修改选中的引用命令、数学分隔符与环境及标签保留、旧草稿快照迁移、可视化引用交互，以及本机服务的公式脚本/字体白名单。常规测试通过模拟引擎验证流程，无需安装工具链；DOM 测试使用最小模型，不代表真实浏览器布局或实际引擎排版验证。

MathLive 的本地脚本、样式、字体和许可位于 `vendor/mathlive/`；[manifest.json](vendor/mathlive/manifest.json) 记录固定版本、下载来源、包完整性及每个文件的 SHA-256。编辑器从本地资源加载它们，不依赖 CDN。

手动验收见[浏览器验收清单](tests/browser-acceptance.md)。PDF 直编增加了独立的 [Chromium 与 XeLaTeX 验收脚本](scripts/check-pdf-browser.mjs)。运行脚本需要额外的 Playwright 和浏览器，详见[验证步骤](docs/pdf-editing.md#验证)。

CI 检查 `main` / `dev` 的推送与 PR；部署和发布都在检查通过后执行。

### 目录结构

静态页面只依赖 `index.html`、`src/` 和 `vendor/`；`server/`、`scripts/`、`tests/` 用于本机编译、工具安装与开发。

| 路径 | 内容 |
| --- | --- |
| `index.html` | 工作台入口 |
| `src/js/main.js` | LaTeX 解析、转换及可视化编辑核心 |
| `src/js/workspace.js` | 文件、编辑模式、查找替换与导入导出协调 |
| `src/js/project-model.js` | 源码、项目状态、历史、引用索引 |
| `src/js/project-archive.js` | 无依赖 ZIP 读写 |
| `src/js/visual-math.js` | 公式排版与图形输入 |
| `src/js/visual-references.js` | 引用语义与索引 |
| `src/js/visual-references-ui.js` | 引用编辑窗口 |
| `src/js/preview.js` | 编译状态、PDF 预览与导出 |
| `src/pdf/`、`src/css/pdf-desk.css` | 纸面交互、来源映射、区间编辑与排版检查 |
| `server/sync-map.mjs`、`server/incremental.mjs` | 解析 SyncTeX、引用与诊断，管理增量预览 |
| `examples/` | 中文多文件论文和图宽试排工程 |
| `src/css/style.css` | LaTeX 文档基础排版 |
| `src/css/workspace.css` | 文件工作台与编辑区 |
| `src/css/preview.css` | PDF 预览与编译工具栏 |
| `src/css/visual-math.css` | 公式显示与编辑 |
| `src/css/visual-references-ui.css` | 引用编辑窗口 |
| `src/css/studio.css` | Studio 主题、布局与响应式覆盖 |
| `src/css/studio-dialogs.css` | 工作台对话框 |
| `vendor/mathlive/` | MathLive 固定版本、字体、许可及校验清单 |
| `server/server.mjs` | 回环 HTTP 服务与静态资源白名单 |
| `server/compiler.mjs` | Tectonic / XeLaTeX 编译 |
| `server/pdf-preview.mjs` | PDF 分页图片渲染 |
| `scripts/setup-windows.ps1` | Windows 便携工具安装 |
| `scripts/start.ps1` | Windows 启动脚本 |
| `tests/` | 零依赖回归测试与浏览器验收清单 |
| `screenshots/` | README 截图 |
| `assets/` | README 首屏插图 |

## 参与贡献

欢迎提交 Issue 和 Pull Request。报告问题时请写明版本号、操作系统与浏览器版本、复现步骤，以及编译日志或控制台报错；涉及代码改动前，建议先开 Issue 说明场景，避免重复工作。提交 PR 前运行 `node tests/smoke.mjs` 与 `node --test`，并在描述中写明验证方式。提交 PR 即表示同意按本仓库许可分发你的贡献。

## 版本历史

<details>
<summary><b>展开查看</b></summary>

- **v2.1.1**：Studio 回归修复——图片标签不再转义下划线等合法字符，非法标签在插入时提示；空段落占位换行不再导出，相邻命令间补 `{}` 防止粘连；ZIP 导出记录文本编码，回导不再破坏 latin1 / UTF-8 文件；文件与目录路径冲突在创建、重命名时拒绝；取消编译会等待服务端任务收尾，结果按最后访问时间过期，任务被回收后可一键重新编译预览；公式高级输入与标签、编号双向同步；CI 增加 Windows 平台；`node --test` 331 例通过
- **v2.1.0**：Studio 工作台——完整可视化编辑、多文件项目、公式与引用直接编辑；本机 Tectonic / XeLaTeX 与 Ghostscript 编译、分页 PDF 预览和导出；内置 MathLive 0.111.1；Windows 安装/启动脚本；前端、服务与脚本按 `src/`、`server/`、`scripts/` 分层；`node --test` 291 例通过
- **v2.0.3**：修复导入丢内容与 HTML 注入——重写 `.tex` 解析，按命令、环境、数学、逐字块读取，未编辑的源码块逐字节保留；新增 `\(...\)`、`\[...\]` 定界符与 `\verb`、`\lstinline` 支持；双击已有公式可编辑；草稿按版本原子保存并在离开页面时落盘，旧草稿恢复前先清洗；新增 `node --test` 回归测试 70 例
- **v2.0.2**：手机端与窄屏适配——一屏一个面板，底部 tab 在编辑区与 LaTeX 代码间切换；工具栏收成单行横向滑动，触控目标 ≥44px；补 `min-height:0` 修复代码预览被裁出屏幕；改用 `100dvh` 与 16px 输入框，iOS 聚焦不再放大整页；LaTeX 转换与导出逻辑未改动
- **v2.0.1**：维护版本，main.js 未作修改；许可证由 MIT 改为 Apache-2.0；界面改用 design tokens 与学术暖白主题，工具栏按钮改为纯文本；新增 CI 检查与 GitHub Pages 自动部署
- **v2.0.0**：去垂直化改造，转型为通用离线 LaTeX 轻编辑器；新增 .tex 导入；未支持结构原样保留，实现往返保真；修复导言区不随草稿缓存、公式误改丢数据等问题
- **v1.1.0**：可视化编辑器 + 数模公式助手（已被 v2.0.0 移除）
- **v1.0.0**：首个版本

</details>

## 许可

项目代码沿用 [Apache-2.0](LICENSE)。VisualLaTeX 由 Escap1ng 开发，Studio 在其基础上扩展。内置 MathLive 0.111.1 使用 [MIT 许可](vendor/mathlive/LICENSE.txt)，随源码包保留其许可声明。

内置 PDF.js 5.6.205 使用 [Apache-2.0](vendor/pdfjs/LICENSE)。[资源清单](vendor/pdfjs/manifest.json)记录各文件校验值，随附字体、字符映射表和解码器保留各自许可。
