<div align="center">
  <img src="src-tauri/icons/128x128.png" width="112" height="112" alt="墨隐 InkVeil 图标" />
  <h1>墨隐 InkVeil</h1>
  <p><strong>为经常粘贴截图的人准备的本地优先打码工具。</strong></p>

  <p>
    <a href="https://github.com/7zzzl/InkVeil/releases">
      <img alt="Release" src="https://img.shields.io/github/v/release/7zzzl/InkVeil?include_prereleases&sort=semver" />
    </a>
    <a href="LICENSE">
      <img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg" />
    </a>
    <a href="https://v2.tauri.app/">
      <img alt="Tauri v2" src="https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white" />
    </a>
    <img alt="100% Offline" src="https://img.shields.io/badge/100%25-Offline-0F172A" />
  </p>

  <p><strong>简体中文</strong> · <a href="README.en.md">English</a></p>
</div>

<p align="center">
  <img src="assets/demo.gif" alt="墨隐 InkVeil 演示" width="760" />
</p>

> 演示动图录制自本地 v0.1.1 构建。

墨隐 InkVeil 会读取剪贴板里的截图，找出大概率不该公开的敏感信息，然后把处理后的图片写回剪贴板。桌面端基于 Tauri v2、React 和本地 Tesseract.js OCR；不上传图片，也不会在运行时下载模型。

## 核心亮点

- **`Alt+Q` — 3 秒静默脱敏。** 读取剪贴板、本地 OCR、打码、写回剪贴板并发送系统原生通知；主窗口不会跳出来打断当前工作。
- **`Alt+Shift+Q` — 回看与微调。** 如果剪贴板里还是刚才那次静默输出，InkVeil 会保留可编辑画布（原图 + 打码框），不会重新载入已压平的图；只有检测到新截图才替换画布。
- **本地敏感雷达。** 识别 API Key、JWT/Bearer、IPv4/IPv6、`IP:端口`、`localhost:端口`、完整 HTTP API 地址、邮箱、手机号和本机用户名路径。
- **精细画布编辑。** 滚轮围绕指针缩放、`Space`/中键平移、适应窗口、1:1 查看、撤销/重做、单框删除。
- **只有实际复制才记历史。** 只有真正复制或保存输出时，才会记录打码前原图；历史按内容去重，可在应用内单条删除或清空。
- **开机自启动。** 在设置中开启后，登录系统即启动墨隐，全局快捷键无需手动打开应用。
- **中文 / English 界面。** 设置里可跟随系统、固定中文或 English，切换后立即生效，并同步托盘菜单与系统通知。
- **断网可用。** OCR worker、WASM 核心和英文语言包随应用分发，不依赖 CDN 或远程模型。

## 三种打码模式

| 按键 | 模式 | 适合场景 | 实际行为 |
| --- | --- | --- | --- |
| `1` | **智能替换** | API Key、URL、邮箱、IP、用户名 | 在原位替换成真实感示例文本，尽量贴合周围字体、字号、墨色和基线。OCR 自动识别的单行框不会降级为马赛克；只有手动框选且方差很大的区域才可能降级。 |
| `2` | **无痕抹除** | 纯色应用背景 | 采样周围背景色，用干净色块覆盖原值。 |
| `3` | **马赛克** | 截图、彩色界面、照片 | 使用真实像素均色铺成稳定网格；基于打码框 ID 的 2×2 邻域确定性置换，缩放、平移和导出时纹路保持一致。 |

三种模式共用 `src/utils/redactionRenderer.ts` 中的纯函数渲染器，画布预览与离屏高清导出使用同一套绘制逻辑。

## 完整快捷键

| 操作 | 快捷键 |
| --- | --- |
| 默认动作（静默或打开编辑窗口，可在设置中切换） | `Alt+Q` |
| 反向动作（打开编辑窗口或静默处理） | `Alt+Shift+Q` |
| 扫描当前图片 | `S` |
| 切换打码模式 | `1` 智能替换 · `2` 无痕 · `3` 马赛克 |
| 缩放 | 鼠标滚轮 |
| 平移 | `Space` + 左键，或中键拖拽 |
| 适应窗口 | `Ctrl+0`（macOS 也可用 `Cmd+0`） |
| 1:1 原图 | `Ctrl+1`（macOS 也可用 `Cmd+1`） |
| 撤销 / 重做 | `Ctrl+Z` / `Ctrl+Y` 或 `Ctrl+Shift+Z` |
| 删除选中打码框 | `Delete` / `Backspace` |
| 复制并关闭 | `Enter` |
| 隐藏窗口 / 关闭面板 | `Esc` |

默认/反向动作可在 **设置 → 快捷键行为** 中互换；静默默认打码方式也可单独选择智能替换、无痕或马赛克。

## 下载与安装

从 [GitHub Releases](https://github.com/7zzzl/InkVeil/releases) 下载最新版本。

### Windows

运行 Releases 中最新的 Windows NSIS 安装包（`InkVeil_<版本号>_x64-setup.exe`）。安装包 **没有代码签名**，Windows SmartScreen 可能拦截：

1. 点击“更多信息”。
2. 点击“仍要运行”。

如果从镜像下载，建议先核对 Release 页面提供的校验值。

### macOS

打开 `.dmg`，把 **InkVeil.app** 拖进“应用程序”。安装包未做公证，如果 macOS 提示无法打开：

```bash
xattr -cr /Applications/InkVeil.app
```

然后从“应用程序”重新打开。Release 里的 macOS 构建同时支持 Apple Silicon 与 Intel。

### Linux

使用 Release 中的 `.AppImage` 或 `.deb`。CI 以 Ubuntu 22.04 和 WebKitGTK 4.1 为目标构建。

## 隐私与离线架构

- 截图从剪贴板读入，只在内存和离屏 Canvas 中处理。
- OCR 在 Web Worker 中运行；`tesseract.js` 的 worker、WASM 核心和 `eng.traineddata.gz` 都放在 `public/ocr/`，通过相对本地路径加载。
- 打码流程没有账号、分析、遥测、模型下载或网络请求。
- 导出的 PNG 由 Canvas 重新编码，不携带原图的 EXIF 等元数据。
- 原图历史只保存在本机应用数据目录（Windows 为 `%APPDATA%\io.github.7zzzl.inkveil\history`），仍可能包含敏感信息；请按需设置较短保留时间、单条删除或清空。
- 设置同样只保存在本机应用数据目录。

## 从源码构建

需要 Node.js 22+、npm、Rust stable，以及对应系统的 Tauri v2 编译依赖。

```bash
npm install
npm run tauri dev
```

仅检查前端构建：

```bash
npm run build
```

正式桌面打包：

```bash
npm run tauri build
```

Windows 仅构建 NSIS 发布包：

```bash
npm run tauri build -- --bundles nsis
```

Windows NSIS 安装包输出到 `src-tauri/target/release/bundle/nsis/`。macOS 发布工作流使用 universal target 同时覆盖 Apple Silicon 和 Intel；Linux CI 会安装 WebKitGTK 4.1 等 Tauri v2 依赖。

### 技术栈

- Tauri v2（托盘、全局快捷键、剪贴板、系统通知、文件系统、对话框）
- React 19 + TypeScript + Vite
- Tailwind CSS v4 + lucide-react
- Tesseract.js v6（Web Worker 本地 OCR）
- Canvas 2D 共享打码渲染器

## 仓库结构

```text
src/                         React 界面、OCR、规则、共享渲染器
src-tauri/                   Rust 外壳、Tauri 配置、权限、图标
public/ocr/                  离线 Tesseract worker/WASM/语言包
.github/workflows/release.yml  标签触发的三端发版工作流
assets/                      演示动图
```

## 更新日志

发布说明见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE) © 2026 7zzzl
