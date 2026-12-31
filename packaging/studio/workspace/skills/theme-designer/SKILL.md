---
name: theme-designer
description: Theme Designer。为 REAPER 创建、修改或调试皮肤，按参考图调整配色、TCP/MCP 布局、WALTER 或主题图标。只列出或切换已安装主题时直接用 openreaper_theme，不加载本技能。
---

# Theme Designer

先调用 openreaper_theme({})，记录 current、folder、installed 和关键颜色。以用户指定的主题为基底，否则沿用当前主题。把需要改变的部分和要保留的部分分开；例如“暗一点，别动布局”只改颜色。参考图可提取对比关系、强调色与间距，不能从未读取的图推断数值。

## 改色

在 Studio 工作区使用本技能旁的脚本。先从返回的 folder 和已安装文件名组成源路径，在工作区生成新的同格式文件。默认不安装、不切换。路径含空格要加引号。

```sh
node skills/theme-designer/recolor.mjs "/主题目录/原名.ReaperThemeZip" "./Night.ReaperThemeZip" '{"col_tr1_bg":"#242931","col_tr2_bg":"#20242C","col_cursor":"#FFBE65"}'
```

- 编排区底色 col_arrangebg，奇偶轨道底色 col_tr1_bg / col_tr2_bg，编辑光标 col_cursor，主窗口背景及文字 col_main_bg2 / col_main_text2。只改源文件已有的纯色项。图片、混合模式和主题调节器可能覆盖色值。
- 保证选中与未选中、录音与静音、光标与底色容易区分。若要求浅色转深色，同时检查文字、边线、波形、标尺与 MIDI 区域，不能只反转背景。
- 脚本需要 Node 和 macOS 自带 zip/unzip。工作区模式禁 Shell 或不能读取外部目录时，先交付配色方案和参数，说明缺少的权限，不声称已生成。

## 布局与资源（仅需要时）

在副本里检查根目录 .ReaperTheme 的 [REAPER] ui_img 与对应资源目录，保留其名称和层级。布局修改针对该目录下 rtconfig.txt 中实际生效的 Layout 与缩放分支：tcp 是轨道控制面板，mcp 是混音器。先核对变量、宏和隐藏条件，再动坐标。图标保留透明通道、状态帧及粉色/黄色拉伸标记，检查高分屏变体。重新打包时不要多套一层外目录。需要语法细节查 [REAPER WALTER 官方文档](https://www.reaper.fm/sdk/walter/walter.php)。

## 验收

检查压缩包完整性、颜色差异和资源引用。只有用户要求安装或试用时才把新文件以不覆盖方式放进 folder，重新列出后按完整文件名切换。换肤影响全部工程。回读 current 和目标色；视觉模型可用 openreaper_computer_desktop_screenshot 对照 REAPER 窗口，重点检查文字截断、选区对比和控件状态。无视觉验证时只报告文件或数值结果。仅预览或加载异常时恢复原主题并核对。交付副本路径、实际改动和恢复方法。
