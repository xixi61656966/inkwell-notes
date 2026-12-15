# Inkwell：Obsidian 手写笔记插件

[English](README.md)

Inkwell 让你在 [Obsidian](https://obsidian.md) 的 Markdown 笔记里插入手写画布，笔迹带压感。每个画布在库里保存为一个 JSON 文件，可以用同步软件在电脑和安卓平板之间同步。

> **状态：早期预览版（0.1.0）。** 目前只有单元测试，还没有在真机上完成验收，详见[验证状态](#验证状态)。

## 功能（0.1.0）

- 在任意笔记里用 `inkwell` 代码块嵌入手写画布，阅读视图和实时预览里都能用。
- 压感笔、整笔擦除的橡皮擦、撤销和重做。
- 十种笔色，另有一种跟随主题文字颜色；也可以用取色器选任意颜色。工具栏里显示哪些颜色，可以在设置里增删和修改。
- 区分笔和手指：手写笔和鼠标用来书写，手指用来滚动笔记。书写时搭在屏幕上的手掌会被忽略。也可以在设置里改成手指也能书写。
- 手写笔的橡皮擦端或橡皮擦按键可以直接擦除。
- 便于合并的存储方式：每一笔都有唯一 id，被擦掉的笔画会被记下来。两台设备改同一个画布时，每次保存都会先和磁盘上的文件合并，而不是直接覆盖。
- 界面支持英文和简体中文，默认跟随 Obsidian 的语言，也可以在设置里手动选择。
- 遇到读不懂的画布文件，Inkwell 绝不会覆盖它，而是把你的笔迹另存到旁边的 `*.recovered-*.json` 文件里。

后续计划：PDF 批注、套索选择、荧光笔、缩放。

## 使用方法

1. 用下面任意一种方式插入画布：
   - 点笔记右上角的**铅笔按钮**：编辑时插在光标处，阅读视图下加在笔记末尾。
   - 点左侧边栏的**铅笔图标**，在弹出的菜单里选“插入到当前笔记”或“新建手写笔记”。
   - 在编辑区右键（平板上长按），选 **Insert handwriting canvas**。
   - 习惯用命令面板的话，也可以执行 **Insert handwriting canvas** 或 **New handwriting note**。
2. 插件会新建 `Inkwell/ink-<日期>-<时间>-<id>.json`，并在笔记里插入：

   ````markdown
   ```inkwell
   file: Inkwell/ink-20261214-101500-ab12.json
   ```
   ````

3. 直接在画布上书写。停笔约一秒后自动保存。
4. 调整大小：
   - 上下拖动**画布下方的横条**可以调整高度，但不会把已有的笔迹截掉。
   - 点右下角的**加长画布**按钮，一次加长一段。
   - 点右上角的**全屏**按钮，画布会占满整个窗口；再点一次或按 `Esc` 退出。

同一个画布可以嵌入到多篇笔记里，各处的内容始终保持一致。

## 安装

Inkwell 目前还没有上架 Obsidian 社区插件市场。

### 从 Release 安装

1. 从最新的 [GitHub Release](../../releases) 下载 `main.js`、`manifest.json`、`styles.css`。
2. 新建文件夹 `<你的库>/.obsidian/plugins/inkwell-notes/`，把三个文件放进去。
3. 在 Obsidian 里打开 **设置 → 第三方插件**，必要时关闭安全模式，刷新列表后启用 **Inkwell**。

安卓端同理：把这三个文件放进库里的同一路径，或者让同步软件把 `.obsidian/plugins/inkwell-notes/` 文件夹同步过去。

### 用 BRAT 安装

如果装了 [BRAT](https://github.com/TfTHacker/obsidian42-brat) 插件，把本仓库地址添加为 beta 插件即可。

## 多设备同步

- 用任意同步软件（Syncthing、Obsidian Sync、网盘等）同步整个库，包括画布文件夹（默认是 `Inkwell/`）。
- 两台设备可以同时离线书写。文件同步到一起后，任一设备下次保存这个画布时，Inkwell 会自动合并两边的笔迹。已打开的画布在磁盘文件变化后会自动刷新。
- Inkwell 只能合并它“看得到”的版本。如果某个画布没有在任何地方打开，而同步软件直接用另一台设备的副本替换了这个文件，那么只存在于被替换版本里的笔画会丢失。在一台设备上写完后，最好等同步完成再到另一台设备上写。
- 有些同步软件遇到冲突时会另存一个冲突副本（例如 `*.sync-conflict-*.json`），而不是直接替换文件。Inkwell 暂时不会自动合并这类副本，需要你手动检查后再处理。

## 文件格式

```jsonc
{
  "format": "inkwell",
  "version": 1,
  "width": 1000,          // 逻辑宽度；画布会按笔记宽度缩放
  "height": 1000,
  "heightChangedAt": 1765700000000, // 最后一次调整高度的时间；多设备合并时以最新的为准
  "deleted": ["…被擦除笔画的 id…"],
  "strokes": [
    { "id": "…", "color": "auto", "width": 3, "points": [x, y, 压力, x, y, 压力, …], "createdAt": 1765700000000 }
  ]
}
```

每笔单独占一行，方便查看差异和冲突文件。

## 开发

需要 Node.js 18 或更高版本。

```powershell
npm install
npm test           # 单元测试（vitest）
npm run build      # 类型检查 + 生产构建，输出 main.js
npm run dev        # 监听修改并重新构建
npm run package    # 把发布文件复制到 dist/inkwell-notes/，并输出 SHA-256
npm run install-to -- "D:\Path\To\Vault"   # 把三个文件复制到库里测试
```

发布新版本时，先运行 `npm version patch`（它会同步更新 `manifest.json` 和 `versions.json`），再推送提交和 tag。**Release** 工作流会自动构建，并把三个文件附加到一个 GitHub Release 草稿上。

## 验证状态

| 项目 | 状态 |
| --- | --- |
| 单元测试（数据模型、合并、撤销重做、输入分流、碰撞检测） | 自动化 |
| TypeScript 检查与生产构建 | CI 自动执行 |
| 桌面版 Obsidian 中加载和书写 | 待手动验证 |
| 安卓平板：手写笔书写、手指滚动、防误触 | 待手动验证 |
| 电脑与平板之间同步 | 待手动验证 |

## 许可证

[PolyForm Noncommercial License 1.0.0](LICENSE)。可以出于任何非商业目的使用、修改和分享 Inkwell，商业用途需要另外取得作者授权。这是一种“源码可见”的许可证，不属于 OSI 认证的开源许可证。

Inkwell 是独立项目，与 Obsidian 官方以及其他手写插件均无关联。
