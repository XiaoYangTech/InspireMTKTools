# 亿方联发科工具箱 · InspireMTKTools v1.0.0

> 跨平台 **联发科（MTK）Android 工具箱**，Electron 重写版：
> **开机 Logo 编辑器** + **LK 引导程序修补器**（Orange/Red State 警告与等待、dm-verity 警告、OPPO/Realme Fastboot 解锁）。

[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-45-47848F.svg)](https://www.electronjs.org/)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#)

- GitHub：<https://github.com/XiaoYangTech/InspireMTKTools>
- CNB：<https://cnb.cool/InspireWorks/InspireMTKTools>

> **v1.0.0 是完全重写。** 原有 Python/ttkbootstrap 代码已全部移除；本版使用 Electron + 原生 JavaScript + Material Design 2 风格界面。
> 按要求移除了 **工程文件（`.project` / `header`）导入导出** 与 **卡刷包（`update.zip`）打包** 功能。

---

## 界面预览

| 开机 Logo | LK 引导修补 |
|---|---|
| ![Logo 编辑器](docs/images/logo.png) | ![LK 修补](docs/images/lk.png) |

| 第二屏 boot_logo | 深色主题 |
|---|---|
| ![boot_logo](docs/images/boot.png) | ![深色主题](docs/images/dark.png) |

| 启动页 | 关于与许可 |
|---|---|
| ![启动页](docs/images/main.png) | ![关于](docs/images/about.png) |

---

## 功能

### A. 开机 Logo（`logo.bin` / `logo.img`）

- 解析 MTK LOGO 分区镜像：512 字节头（magic `0x58881688`）+ 块表 + zlib 块。
- 解出每一张图（RGB565 / BGRA8888），在界面中预览、替换、导出 PNG。
- 重新打包为完整分区镜像，可按原文件大小用 `0x00` / `0xFF` 填充，直接 `fastboot flash logo`。
- **未修改块复用原始 zlib 压缩流**，不重新压缩；修改过的块才重新编码。
- 尺寸识别：内置 `sizes.txt`（50 项）+ 解压长度反查 + 相邻块投票 + 宽高比候选。
- 同长度布局判别：`307200` 字节同时可能是 `320x480x2` 与 `240x320x4`，按 alpha 字节分布自动判别。
- 尺寸未命中的块可以手动指定宽高/色深，再作为图像块编辑。
- **不包含**：工程文件导入/导出、CWM/TWRP `update.zip` 卡刷包生成。

### B. 第二屏 `boot_logo`

- 读取无头 RGB565 裸数据：`长度 = 宽 × 高 × 2`。
- 由长度自动推断分辨率，或手动指定；导出 PNG；从图片创建新的 `boot_logo`。

### C. LK 引导程序修补（`lk.img` / `lk.bin`）

- 解析 MTK 512 字节头分区镜像，也支持无头裸 LK payload；自动识别 ARM32 Thumb-2 / AArch64。
- **ARM32**：精确特征码匹配 —— Orange/Red State 分发器、dm-verity 检查函数。
- **AArch64**：不依赖 capstone，内置最小指令解码器，扫描 `ADRP+ADD` 警告字符串引用 → 回溯函数入口 → 按警告文本、`cmp` 状态链、延时常量分类；入口改写为 `mov w0, wzr; ret`。
- **OPPO/Realme Fastboot 解锁**：集成 [lkpatcher](https://github.com/R0rt1z2/lkpatcher) 的 `fastboot` 补丁类别，改写 `oplusreserve` 解锁位检查函数，使其返回 0（已解锁）。
- 安全机制：
  - 写入前自动生成 `*_original_backup.img`；
  - 补丁前后校验文件大小、MTK 头、内核参数（`androidboot.*` / `verifiedbootstate` / `veritymode` / `androidboot.atm`）出现次数；
  - 差异区间必须落在预期范围；
  - 识别不到补丁点时不写文件（fail-safe）；
  - A/B 槽位提醒。

> lkpatcher 集成范围：补丁类别（`fastboot` / `orange_state` / `red_state` / `dm_verity`）与其特征码事实。
> lkpatcher 的分区列举/替换、证书绕过、安全策略补丁等属于独立的重型功能，本版未包含。

### D. 界面

- 仿 **Material Design 2**：顶部应用栏、永久导航抽屉、卡片、MD2 按钮、Snackbar、MD2 对话框与涟漪反馈。
- **图标字体与 Roboto 字体完全本地化**（woff2 打包在 `src/assets/fonts`），CSP 禁止网络资源；运行时不访问 Google Fonts。
- 深色/浅色主题切换，选择记忆在 `localStorage`。
- 中文界面；文件对话框、拖放、`Ctrl+O` / `Ctrl+S` 快捷键。

---

## 快速开始

需要 **Node.js 20+**。

```bash
npm install          # 安装 Electron 等开发依赖
npm start            # 启动应用
npm test             # 核心单元/集成测试（node:test）
npm run dist         # 生成 Windows 便携版（dist/InspireMTKTools-1.0.0-portable.exe）
```

国内网络安装 Electron 时可设置镜像：

```bash
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/   # Windows cmd
npm install
```

### 使用

1. **开机 Logo**：打开 `logo.bin` / `logo.img` → 左侧选择图像块 → 预览并替换 → “保存镜像” → 选择输出文件。
2. **LK 修补**：打开 `lk.img` / `lk.bin` → 查看候选与证据 → 勾选补丁点 → “应用补丁” → 自动备份并生成 `*_patched.img` → 校验结果。
3. **第二屏**：打开裸 `boot_logo` 或从图片创建 → 导出 PNG / 保存。

---

## 安全与免责声明

1. 修改 **bootloader / logo 分区** 有变砖风险。请先备份，确认设备属于你或已获得授权。
2. LK 补丁只处理补丁点；不会修改 `androidboot.*` 等内核启动参数，也不会绕过 AVB2/vbmeta 等更高层校验。
3. AArch64 识别是启发式算法（已在合成样本与公开逆向结论上验证）；不同厂商 LK 可能识别失败，此时工具 fail-safe 不写文件。
4. A/B 设备请把 `lk` / `lk2`（或 `lk_a` / `lk_b`）两个槽位都刷写。
5. 刷写前请确认已解锁 bootloader / seccfg；部分机型需要先关闭 SBC。
6. 本项目仅用于合法设备维护与学习研究。

---

## 目录结构

```
electron/            Electron 主进程与 preload（IPC、文件对话框、写盘）
src/core/            纯 Node 核心：logo 容器、像素、尺寸、LK 解析/扫描/补丁
src/renderer/        Material Design 2 界面（HTML/CSS/JS，无框架、无打包器）
src/assets/          sizes.txt、本地化字体
test/                node:test 测试与合成样本生成器
build/               应用图标与 electron-builder 资源
docs/images/         README 截图
```

核心模块可以独立用 Node 调用（`src/core/*.js` 均为 CommonJS），便于脚本化或二次开发。

---

## lkpatcher 与第三方

- LK 补丁类别、OPPO/Realme Fastboot 特征码来自 [R0rt1z2/lkpatcher](https://github.com/R0rt1z2/lkpatcher)（GPL-3.0-or-later）。
- 原版 LogoBuilder 格式逆向资料、社区特征码事实来源见旧版仓库历史与 `THIRD_PARTY_NOTICES.md`。
- 本项目以 **GNU GPL v3** 发布，完整文本见 [LICENSE](LICENSE)。

---

## 许可

Copyright (C) 2026 XiaoYangTech / InspireMTKTools contributors.

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but **WITHOUT ANY WARRANTY**; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
