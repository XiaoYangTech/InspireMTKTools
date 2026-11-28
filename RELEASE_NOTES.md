## 亿方联芯助手 v1.0.0「东方红」

1970 年 4 月 24 日，东方红一号卫星从酒泉发射升空，《东方红》乐曲从太空传回地面。中国成为世界上第五个独立研制并发射人造卫星的国家。那一声来自太空的旋律，标记的不只是一颗卫星，而是一条从无到有、从追赶到自主的道路。

亿方联芯助手是这条路上的一件小工具。它站在 LogoBuilder 等闭源旧工具和 LKPatcher 等开源项目的经验之上，用 Electron 重写为跨平台桌面工具，把开机 Logo 编辑、LK 引导修补和 OPPO/真我 Fastboot 解锁放进同一个现代化界面里。旧工具能做到的事，我们做得更直观；旧工具做不到的事，我们从头补上。

### 本次更新

- **全新 Electron 桌面版**：Windows、Linux（含信创平台）、macOS 原生运行，无需额外 Python 环境。
- **开机 Logo 编辑**：解析 `logo.bin` / `logo.img`，预览、替换、重新打包，未修改块保持原样。
- **未知尺寸自动匹配**：解压长度不在尺寸表时，按相同长度或相邻块自动匹配；「设置尺寸」窗口支持实时预览。
- **第二屏 boot_logo**：读取、导出 PNG、从图片创建。
- **LK 引导修补**：去除 Orange/Red State 警告与等待时长、dm-verity 警告。
- **OPPO / 真我 Fastboot 解锁**：解除 OPPO、Realme 等机型无法使用 Fastboot 的限制。
- **安全机制**：自动备份、补丁前后校验、内核启动参数保护，识别不到补丁点时拒绝写入。
- **界面**：支持拖放、快捷键和深浅色主题，圆形主题切换动画从右上角图标向左下角展开。
- **Windows 权限**：安装包与主程序均声明 `requireAdministrator`，安装到 `Program Files` 后可正常读写程序目录。

### 安装包

| 平台 | 文件 |
|---|---|
| Windows x64 | `InspireMTKTools-1.0.0-Setup.exe`（NSIS，需管理员权限） |
| Linux x64 / arm64 | `InspireMTKTools-1.0.0-x86_64.AppImage` / `InspireMTKTools-1.0.0-amd64.deb`、`InspireMTKTools-1.0.0-arm64.AppImage` / `InspireMTKTools-1.0.0-arm64.deb` |
| macOS arm64 | `InspireMTKTools-1.0.0-arm64.dmg` |

> Windows 安装包未做商业代码签名，SmartScreen 可能提示「未知发布者」；macOS 包未公证，首次打开如被 Gatekeeper 拦截，请右键选择「打开」。
>
> 修改 bootloader 有风险。请先备份，并仅用于你拥有或已获授权的设备。
