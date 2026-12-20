# 本地修复助手源码 · fix131

本工具仅处理用户有权使用、且文件摘要匹配的本地 APK。普通玩家请看[安装与存档说明](https://github.com/yanyuli2/zjzr-community/blob/main/START.md)。本目录不含原包、游戏引擎、完整客户端源码、模拟器、编译器或签名私钥。不要把自己的 APK、构建目录、签名密钥或运行后的存档提交到 GitHub。

## 各文件做什么

- `src/Window.cs` 提供拖放和文件选择界面。`src/Build.cs` 核对输入，替换启动与本地存档入口，加入头像映射，使用当前 Windows 用户的独立签名生成新文件，并在完成前校验输出。
- `src/compile.lua` 从 fix131 公开补丁生成启动入口，并编译 `LoginController.lua` 和 `LoginTest.lua`。`make.ps1` 将三个模块和公开的头像映射嵌入助手。
- `src/pack.ps1` 只从校验过的 fix131 源码 ZIP 取电脑端所需文件，并打包助手、`Guide.txt` 与 `StartService.cmd`。运行后产生的私人存档不能用于打包。

## 从干净目录构建

测试环境为 64 位 Windows、.NET Framework 4.8 自带的 C# 编译器、PowerShell 7 和 Windows x64 LuaJIT 2.0.5。不要替换为 Lua 5.x 或其他字节码版本。只使用自己信任的编译器。

1. 在新的空目录下准备 `local-match` 文件夹，其中应有本说明以及 `src`。请使用 Release 中的独立助手源码 ZIP，或从 main 导出该目录，保持文本字节不变。
2. 从 [fix131 发布页](https://github.com/yanyuli2/zjzr-community/releases/tag/fix131) 另取 `zjzr-fix131-source.zip`，在空目录中与 `local-match` 并排放置。这是先前发布的固定输入，SHA-256 为 `54bede8883c57110bec544e0937fd26cd8a55c03821a217946cef8711f6ac307`。不要用 GitHub 自动生成的归档替换。
3. 在该空目录中打开 PowerShell 7。先调整 LuaJIT 路径，再执行以下命令。脚本会检查输入摘要，任何一步报错都应先停下核对。

```powershell
$ErrorActionPreference = 'Stop'
$lua = 'D:\Tools\LuaJIT\luajit.exe'
$zip = (Resolve-Path .\zjzr-fix131-source.zip).Path
Expand-Archive -LiteralPath $zip -DestinationPath .\source
$src = (Resolve-Path .\source).Path
& .\local-match\src\make.ps1 -LuaJit $lua -Source $src
& .\local-match\src\pack.ps1 -SourceZip $zip
```

输出为 `local-match\zjzr-fix131-local-kit.zip`。打包前请勿启动服务或向 kit 放入其他内容。编译器的时间戳等会影响自行构建的二进制摘要。打包成功只代表文件齐全，仍需用自己有权使用的原包与独立测试实例核验。

首次生成客户端时使用本机用户的独立签名。助手没有 Windows 发布者签名，不需要管理员权限。工具没有上传步骤，原游戏内的旧 SDK 未经完整联网审计。建议让测试实例与外网隔离。请勿转发生成的安装包。
