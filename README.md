<p align="center">
  <img src="build/icon.png" width="128" alt="亿方联芯助手图标">
</p>

<h1 align="center">亿方联芯助手</h1>

<p align="center">
  <a href="https://github.com/XiaoYangTech/InspireMTKTools">GitHub</a> ·
  <a href="https://cnb.cool/InspireWorks/InspireMTKTools">CNB</a>
</p>

<p align="center">联发科芯片镜像修改专家 · 开机 Logo 编辑 / LK 引导修补</p>

---

## 简介

亿方联芯助手是亿方运维开发组基于 LogoBuilder 等闭源旧工具和 LKPatcher 等开源项目博采众长开发的联发科处理器 LOGO 和 LK 修补工具，可以实现修改联发科处理器设备第一屏 LOGO、去除解除 BL 后的警告和等待时长、解除 OPPO/真我机型无法使用 FASTBOOT 限制等功能，相较于同类工具更现代化、可视化、自主可控、支持国产信创系统。

软件可在 Windows、macOS、Linux（含信创平台）运行，无需安装额外的 Python 环境。仓库名为 `InspireMTKTools`，软件中文名为「亿方联芯助手」。

## 下载安装

前往 Releases 下载对应平台的安装包：

- [GitHub Releases](https://github.com/XiaoYangTech/InspireMTKTools/releases)
- [CNB Releases](https://cnb.cool/InspireWorks/InspireMTKTools/-/releases)（国内镜像）

| 平台 | 安装包 |
|---|---|
| Windows x64 | `InspireMTKTools-1.1.1-Setup.exe`（NSIS，需管理员权限） |
| Linux x64 / arm64 | `InspireMTKTools-1.1.1-x86_64.AppImage` / `InspireMTKTools-1.1.1-amd64.deb`、`InspireMTKTools-1.1.1-arm64.AppImage` / `InspireMTKTools-1.1.1-arm64.deb` |
| macOS arm64 | `InspireMTKTools-1.1.1-arm64.dmg` |

## 界面截图

<p align="center">
  <img src="docs/images/logo.png" alt="开机 Logo 编辑"><br>
  开机 Logo：预览、替换与重新打包
</p>

<p align="center">
  <img src="docs/images/lk.png" alt="LK 引导修补"><br>
  LK 引导修补：扫描补丁点、查看证据并安全应用
</p>

<p align="center">
  <img src="docs/images/boot.png" alt="第二屏 boot_logo"><br>
  第二屏 boot_logo：读取、导出与从图片创建
</p>

## 功能特性

- **开机 Logo 编辑**：解析 MTK `logo.bin` / `logo.img` 的 512 字节头、块表和 zlib 块，预览、替换图像并重新打包为可 fastboot 刷写的分区镜像。
- **未知尺寸自动匹配**：解压长度不在尺寸表时，自动按相同长度或相邻块的宽高匹配；所有块都能直接预览，也可以手动选择候选尺寸。
- **实时尺寸预览**：在「设置尺寸」中切换候选或手动输入宽高、色深时，图像立即刷新，不用先保存再查看。
- **未修改块保持原样**：没有编辑过的块复用原始压缩数据，尽量保持与原始镜像一致；只有修改过的块才重新编码。
- **第二屏 boot_logo**：读取老 MTK 机型的无头 RGB565 第二屏数据，自动推断分辨率，导出 PNG 或从图片创建。
- **LK 引导修补**：支持 ARM32 / AArch64 LK 镜像，去除 Orange/Red State 开机警告与等待时长、dm-verity 警告。
- **OPPO / 真我 Fastboot 解锁**：集成 LKPatcher 的 Fastboot 补丁，解除 OPPO、Realme 等机型无法使用 Fastboot 的限制。
- **安全机制**：写入前自动备份，补丁前后校验文件大小、MTK 头、内核启动参数和差异区间；识别不到补丁点时不会写文件。
- **桌面体验**：支持拖放打开、`Ctrl+O` / `Ctrl+S` 快捷键和深/浅色主题切换。
- **云端公告与更新检查**：仅在云端有有效公告时弹窗；检查新版本并打开更新页手动下载；匿名统计可关闭。

## 快速开始

需要 **Node.js 20+**。

```bash
npm install     # 安装依赖
npm start       # 启动应用
npm test        # 运行核心测试
```

### 打包

```bash
npm run build:win:x64      # Windows x64 NSIS 安装包
npm run build:linux:x64    # Linux x64 AppImage + deb
npm run build:linux:arm64  # Linux arm64 AppImage + deb
npm run build:mac:arm64    # macOS arm64 dmg
```

> 统信 / UOS 应用标识（反向域名）：`top.yfyw.inspiremtktools`。
> Windows 安装包与主程序均声明 `requireAdministrator`（UAC 管理员权限），安装到 `Program Files` 后可正常读写程序目录。

### 自动发布

推送 `v*` 标签会触发 [.github/workflows/release.yml](.github/workflows/release.yml)，自动完成：

1. 创建 GitHub Release（标题与正文来自 [RELEASE_NOTES.md](RELEASE_NOTES.md)）；
2. 构建 Windows NSIS 安装包、Linux x64/arm64 的 AppImage 与 deb、macOS arm64 dmg；
3. 上传到 GitHub Release；
4. 通过 gsync 和 CNB API 同步 Release、附件、标题正文与最新版本标记到 CNB。

```bash
git tag v1.1.1
git push origin v1.1.1
```

> CNB 同步需要在该 GitHub 仓库的 Actions Secrets 中配置 `CNB_TOKEN`（CNB access token，需要 `repo-release:rw` 权限）。未配置时 GitHub Release 仍会正常创建和上传，只有 `sync-cnb` 任务会失败。
>
> 若还配置了 `YF_RELEASE_TOKEN`（亿方智云 CI/CD 发布令牌），工作流会把版本号和更新说明发布到亿方智云；未配置时客户端会使用 GitHub Releases 兜底检查更新，不影响手动更新提示。

如只需运行，直接执行 `npm start` 即可；源码中的核心模块位于 `src/core`，可以单独用 Node.js 调用。

## 使用说明

### 开机 Logo

1. 打开 `logo.bin` / `logo.img`。
2. 在左侧选择图像块，右侧会显示预览。
3. 点击「替换图片」选择新图，或直接导出 PNG。
4. 尺寸未知的块会显示「自动匹配」，可以点击「设置尺寸」确认或修改。
5. 点击「保存镜像」，按需填充到原分区大小。

### LK 引导修补

1. 打开 `lk.img` / `lk.bin`。
2. 查看扫描结果和每个补丁点的证据。
3. 勾选需要的补丁，点击「应用补丁」。
4. 工具会先备份原文件，再生成 `*_patched.img` 并自动校验。
5. 如设备为 A/B 分区，请两个槽位都刷写。

### 第二屏 boot_logo

打开裸 `boot_logo` 文件即可预览；也可以从图片创建，或导出 PNG。

## 项目结构

```text
electron/            Electron 主进程与 preload（文件、对话框、IPC、写盘）
src/core/             核心逻辑：Logo 容器、像素、尺寸推断、LK 解析与补丁
src/renderer/         界面（HTML/CSS/JS，无框架、无打包器）
src/assets/           sizes.txt、字体与图标
test/                 node:test 单元/集成测试
build/                应用图标
docs/images/          README 截图
```

## 安全提示

修改 bootloader / logo 分区有变砖风险，请务必先备份，并确认设备属于你或已获得授权。

- LK 补丁只处理补丁点，不会修改 `androidboot.*` 等内核启动参数；
- 不绕过 AVB2 / vbmeta 等更高层校验；
- AArch64 补丁为启发式识别，识别失败时工具会安全退出，不会写入文件；
- A/B 设备请两个槽位都刷写；
- 部分机型需要先解锁 seccfg 或关闭 SBC 才能启动修改后的 LK。

## 致谢

- **LogoBuilder**：2011–2015 年的闭源 MTK Logo 工具，本项目在格式研究和行为对照上参考了它。
- **LKPatcher**：<https://github.com/R0rt1z2/lkpatcher>，LK 补丁类别与 OPPO/真我 Fastboot 特征码参考该项目（GPL-3.0-or-later）。
- **亿方运维开发组**：项目设计、开发与维护。

## 版本代号

v1.0.0 的代号为「东方红」，v1.1.0 的代号为「银河」。后续版本将优先使用中国科技、计算机芯片和系统崛起之路上的真实事件、工程与型号作为代号，详见 [docs/CODENAMES.md](docs/CODENAMES.md)。

## 许可证

本项目基于 [GPL-3.0](LICENSE) 开源。
