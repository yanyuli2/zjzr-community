# fix131 安装、选档与备份

**最快的方式是下载 [修复版 APK](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/zjzr-fix131-local.apk)，再选一份电脑端服务。** 直接安装不需要自备原包。进度保存在电脑端，只装 APK 无法游玩。请勿向 Issues 上传 APK、签名目录或存档。

## 1　选一个玩法

| 你想做什么 | 电脑端下载 | 启动方式 | 存档名 |
| --- | --- | --- | --- |
| 从建队开始 | [Windows 本地助手](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/zjzr-fix131-local-kit.zip) | 双击助手目录的 `StartService.cmd` | 留空进入 `guest` |
| 直接体验后期 | [全解锁示例档](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/zjzr-fix131-showcase.zip) | 双击示例档目录的 `StartService.cmd` | 小写 `showcase` |

已安装可用的 fix131 本地客户端时，无需更换客户端。直接安装修复版并使用示例档时，无需下载助手。请将所选 ZIP 解压到新的可写目录，**任何时候只运行一个服务**。不要合并目录或替换旧库。切换前先退出游戏，再在原服务窗口按 Ctrl+C。

示例队名为「绿茵同好队」，球队 150 级，预设本地 VIP10、48 名已签球员、3 名教练和 3 名啦啦队员，提供 150,000 神奇点。15 套阵型可用，39 章共 351 关已三星，极限挑战 6 项各 6 档已点亮。可以体验本地天梯、公会、排位和名人堂 2.0。

“全解锁”指已实现的本地玩法入口。球员收集、强化、合成和继承仍有各自条件，资源会正常消耗。示例档不含真实账号、真实支付或线上权益。真实跨服、好友实时对战、历史赛事和未完成的功能不会因存档开放。

## 2　安装安卓客户端

两条路线任选一条。游玩时都需要电脑端 Node.js 24.15.0、独立的空白安卓模拟器实例和 ADB。APK 中保留原客户端资源和旧 SDK，未审计所有第三方联网行为。建议让测试实例与外网隔离，保留本机 ADB 通道，拒绝电话、定位、文件等非必要权限。无需 root。请勿在主力手机或含真实资料的实例上安装。

### A　直接安装修复版

1. 下载 [修复版 APK](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/zjzr-fix131-local.apk)，文件名为 `zjzr-fix131-local.apk`，大小 137,439,399 字节。请在下载目录打开 PowerShell，运行以下命令，与[首发校验清单](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/SHA256SUMS.txt)和下方摘要比对。若不一致请停止安装。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\zjzr-fix131-local.apk
```

```text
5241362246921686665d84dc5a3743ad47040b49df9505f100840b3276a40949
```

2. 把 APK 拖入全新模拟器实例完成安装。若出现签名冲突，请改用空白实例，保留原应用。切换存档无需重新安装。
3. 跳到第 3 节。使用助手目录的电脑端服务时，只需启动 `StartService.cmd`，不用打开 `LocalMatch.exe`。修复版已包含补丁，不能再作为助手输入。

### B　自备原版，在 Windows 本机生成

这条路线适合手中已有匹配原包的玩家。请只使用自己有权使用和修改的文件。自行生成版使用独立签名，与发布版不能互相覆盖。

- 需要 64 位 Windows、.NET Framework 4.8、一个独立安卓模拟器实例，以及电脑端游玩用的 Node.js 24.15.0 和 ADB。助手生成 APK 时不需要 Java、Android SDK 或网络下载，不需要管理员权限。
- 从[发布页](https://github.com/yanyuli2/zjzr-community/releases/tag/fix131)下载 ZIP 后可用 PowerShell 的 `Get-FileHash` 与[本次校验表](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/SHA256SUMS-fix131-local.txt)比对。助手没有 Windows 发布者签名。如无法确认来源，请先查看[助手源码与构建步骤](https://github.com/yanyuli2/zjzr-community/tree/main/tools/local-match)。
- 助手只接受以下 SHA-256 完全匹配的小米 4.2.0 原版样本。文件名可以不同。4.4、旧修复版、其他渠道或损坏的 APK 均不适用。项目不提供原包下载。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath 'D:\Games\1.apk'
```

```text
30a718d6b93ba3502db59c23765d5e11a524efda20ae36ad5e20b231fd212ef8
```

1. 预留至少 300 MB，把原版 APK 拖到解压后的 `LocalMatch.exe` 图标上，也可以双击助手后选择文件。原文件只读，成功后点击“打开输出目录并选中文件”。
2. 生成的文件保存在 `%LOCALAPPDATA%\LocalMatchKit\fix131\output`。首次使用时助手为当前 Windows 用户生成独立的本地签名，此后沿用。签名目录为 `%LOCALAPPDATA%\LocalMatchKit\fix131\identity`，不要删除、替换或分享。换 Windows 用户、重装系统后可能无法沿用该签名。
3. 将生成的 APK 安装在全新独立模拟器中，继续第 3 节。

## 3　连接本机服务

1. 按第 1 节选好目录，双击其中的 `StartService.cmd`。看到 `fix131 local ready` 后保持窗口开启。电脑端服务已随包提供，无需 npm 安装。
2. 在 PowerShell 运行下列命令。若使用模拟器自带的 ADB，可在它的安装目录把命令开头的 `adb` 换成 `.\adb.exe`。请将 `SERIAL` 换成**刚创建的实例**对应的序列号。

```powershell
adb devices
$device = 'SERIAL'
adb -s $device reverse --list
```

3. 确认实例正确、对应端口没有其他转发后执行以下两行。若两条相同的转发已经存在，无须重复设置。

```powershell
adb -s $device reverse tcp:21080 tcp:23780
adb -s $device reverse tcp:8091 tcp:23791
```

4. 打开游戏，在“本地单机”页按第 1 节填存档名，点击“登录”或“进入球队”。自定义存档名只能用 1 至 20 个英文字母、数字或下划线。名称仅用于区分本地存档，没有口令验证，请勿填写真实账号或密码。不要将服务端口开放到公网。
5. 退出时先关闭游戏，在同一 PowerShell 窗口核对转发，只移除这次自行建立的两项。在服务窗口按 Ctrl+C 退出。

```powershell
adb -s $device reverse --list
adb -s $device reverse --remove tcp:21080
adb -s $device reverse --remove tcp:8091
```

## 4　常见问题

- **输入 showcase 却让建队**　先退出，确认只启动了示例档的服务，存档名为全小写。留空会走另一个存档。普通助手目录没有示例队。
- **怎样继续或重来**　关闭服务后备份所选目录下完整的 `service\save`。下次用同一个目录和存档名，核对转发即可。想重开示例队时，请将原始 ZIP 解压到新目录。
- **安装提示签名冲突**　改用空白实例，保留旧应用和旧档。换存档不需要重新安装。
- **比赛中突然退到桌面**　首发修复版已验证建队和重登。助手生成版已在雷电 Android 14 实测天梯，测试中曾出现一次模拟器 OpenGL 原生崩溃，重启后同名档可进入，重新打完比赛后正常结算。其他设备和图形环境未逐一测试。如要反馈，请只提供模拟器版本、出现步骤和脱敏后的错误摘要。

## 5　给开发者

[助手源码 ZIP](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/zjzr-fix131-local-kit-source.zip) 与[原有服务端及补丁源码 ZIP](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/zjzr-fix131-source.zip) 是两份文件。构建请按[源码说明](https://github.com/yanyuli2/zjzr-community/tree/main/tools/local-match)操作。只运行原有服务端时，在解压根目录运行 `node .\start-local.js`，它的存档位于该根目录下的 `save`。

旧标签、原源码包与历史附件 `START.md` 保留首发流程。`SHA256SUMS.txt` 可校验首发 APK 和原源码包，助手与示例档请使用[增补校验表](https://github.com/yanyuli2/zjzr-community/releases/download/fix131/SHA256SUMS-fix131-local.txt)。请勿转发个人存档或密钥。项目未授予第三方内容的再分发许可。

[返回首页](https://github.com/yanyuli2/zjzr-community) · [玩法进度及限制](https://github.com/yanyuli2/zjzr-community/blob/main/PROGRESS.md)
