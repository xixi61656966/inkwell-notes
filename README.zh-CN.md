# Inkwell

**在 [Obsidian](https://obsidian.md) 的笔记里手写，也能直接写在 PDF 上。**

[English](README.md) · [安装](#安装) · [完整使用指南](docs/guide.zh-CN.md) · [更新日志](CHANGELOG.md)

[![CI](https://github.com/xixi61656966/inkwell-notes/actions/workflows/ci.yml/badge.svg)](https://github.com/xixi61656966/inkwell-notes/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/xixi61656966/inkwell-notes?include_prereleases&sort=semver)](https://github.com/xixi61656966/inkwell-notes/releases)
[![License: PolyForm Noncommercial](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

![Obsidian 笔记里的一页手写：标题、三条要点、荧光笔标出的公式和透镜光路草图](docs/images/zh/canvas.webp)

用手写笔或鼠标，直接在笔记里写。打开 PDF，就在 Obsidian 自带的阅读器里批注。笔迹以普通文件保存在你的仓库里，不会外传：Inkwell 不发起任何网络请求。

## 让附图待在文字旁边

看专利、论文时，图和说明常常隔着好几页。框选任意一块图、表格或公式，它就浮在页面旁边，你继续往下读。可以同时开多个，能缩放、调透明度，还能弹出去放到另一块屏幕上。

![在 PDF 第 2 页框选剖面图，图随后浮在第 1 页的文字旁边](docs/images/zh/clip.gif)

## 在阅读器里直接批注 PDF

高亮、划线、圈画、在页边写字、加笔记。鼠标停在标记上，旁边就显示它的笔记卡片；打开列表可以看到全部批注。**原 PDF 文件始终不会被修改。**

![Obsidian 里的一份 PDF：有高亮和页边手写，左侧是笔记卡片，右侧是批注列表](docs/images/zh/pdf.webp)

## 搜索结果不用一条条点开

结果按 PDF 自己的目录分章节排列。鼠标停在某一条上，旁边就能看到那一页的内容。

![按章节分组的搜索结果，旁边是对应页面的预览](docs/images/zh/search.webp)

## 批注一键变成笔记

把全部高亮和想法写进一篇 Markdown 笔记，每条都能跳回 PDF 里的原处。以后再次导出时，你自己在笔记里补充的内容会保留。

![左边是 PDF，右边是由批注导出的笔记，颜色一一对应](docs/images/zh/notes.webp)

## 能画画的笔记

五种笔、不会盖住字的荧光笔、局部橡皮擦、套索、文字框和图片，纸张有空白、横线、方格、点阵和康奈尔。画完停一下笔，随手画的图形会变规整。

![在 Obsidian 笔记的点阵画布上手写标题，并画出透镜光路](docs/images/zh/write.gif)

界面跟随深色或浅色主题，支持简体中文和英文。两台设备改了同一页时，会合并而不是互相覆盖。

## 安装

Inkwell 还没有上架 Obsidian 社区插件市场，用 BRAT 安装最简单：

1. 安装并启用 [BRAT](https://github.com/TfTHacker/obsidian42-brat)。
2. 在 BRAT 的设置里选 **Add beta plugin**，填入 `xixi61656966/inkwell-notes`。
3. 在 **设置 → 第三方插件** 里启用 **Inkwell**。

然后点笔记右上角的铅笔按钮，或者直接打开一份 PDF，就可以开始写了。

<details>
<summary>手动安装</summary>

1. 从[最新的 Release](https://github.com/xixi61656966/inkwell-notes/releases) 下载 `main.js`、`manifest.json`、`styles.css`。
2. 把三个文件放进 `<你的仓库>/.obsidian/plugins/inkwell-notes/`。
3. 在 **设置 → 第三方插件** 里，必要时关闭安全模式，刷新列表后启用 **Inkwell**。

安卓端把文件放进仓库里的同一路径，或者让同步软件同步过去。

</details>

## 使用前请了解

- **早期预览版。** 作者在 Windows 上使用，并有单元测试。安卓平板手写和多设备同步还需要在更多设备上验证，欢迎[告诉我](https://github.com/xixi61656966/inkwell-notes/issues)在你那里用得怎么样。
- Inkwell 工作在 Obsidian 自带的 PDF 阅读器里，而它没有官方的插件接口，所以以后 Obsidian 更新时，Inkwell 可能需要跟着更新。
- 没有文字层的扫描版 PDF 可以书写，但不能搜索。

每个工具、设置和文件位置的说明，都在[完整使用指南](docs/guide.zh-CN.md)里。

## 参与贡献

欢迎反馈问题、提建议和提交 Pull Request，见 [CONTRIBUTING.md](CONTRIBUTING.md)。反馈手写问题时，请写上 Obsidian 版本、设备和所用的笔。

## 许可证

[PolyForm Noncommercial 1.0.0](LICENSE)：可以出于任何非商业目的使用、修改和分享，商业用途需要另外取得作者授权。这是“源码可见”的许可证，不是 OSI 认证的开源许可证。

PDF 导出使用了 pdf-lib 及其依赖（[声明](THIRD_PARTY_NOTICES.md)）。Inkwell 是独立项目，与 Obsidian 官方无关。图中的示例 PDF 是专门为截图编写的。
