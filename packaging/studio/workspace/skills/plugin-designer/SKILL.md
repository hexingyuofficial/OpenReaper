---
name: plugin-designer
description: Forge 插件设计。用户要做原创乐器、效果器、DSP、可视化界面、XY/手绘控制、采样器或音频切片器，为插件生成或更换贴图，或把自定义 DSP 与 REAPER 自带效果串成链路时使用。仅调整已有普通 FX 时直接用 Core。
---

# Forge · Plugin Designer

从用户要听到的变化反推需要的旋钮。Forge 可以从头生成新的 JSFX，也可以使用、组合或隐藏 REAPER 原生效果；这些都是可选建议，不是限制。模型可以自己决定实现路径。每次 create 都新建独立 JSFX，参数可自动化；JSFX 和需要的原生效果可以收在同一个具名 FX Container 内。Web 界面关闭后宿主继续处理声音。它不是 VST 导出器。

## 选择目标

- 查询或恢复编辑器：openreaper_forge({action:"list"})，按返回的实例 id 调 open。区分同名实例。用户只要调整已有旋钮时，按 controls 中的 FX GUID、param 和本轮轨道查询结果定位，使用 Core 改参数或写自动化；不要重复 create。
- 用户要求乐器、合成器或音色时可以传 instrument 名称和 track:"new"；新轨会开启 MIDI 输入、监听和录音预备。Forge 提供振荡器、包络、正弦/锯齿混合、失谐、滤波、调制等基础能力，808、Supersaw、Lead 只是例子。用户说“做一个插件/合成器/音色”时直接 create；不要把任何例子说成唯一组件，也不要先回复“只能调用现成合成器”。
- 效果器不传 instrument，指定当前工程准确的 track:guid:{...}，追加至该轨末端。目标不明确先问，或用户指定新轨时用 new。空效果轨须输入音频才有声音。写入前核对目标，权限由面板处理。
- 只用 openreaper_forge，传结构化参数。不要直接执行用户文本；面板用自己编写的独立 HTML。原生 FX、底层 DSP、融合链路都可以选择；如果建议某种方式，要说明这是建议，并尊重用户要求的实现路径。不能用“找现成 FX”替代用户明确要求的原创合成器。

## 先设计，再接线

调用 openreaper_forge({action:"guide"}) 按需看语法、面板通信和可运行配方。先从听感设计信号流和演奏方式。不要把示例当菜单。新声音优先 graph；不要混用 stages。创建前用 action:"validate" 检查同一份 graph 和 knobs，成功不等于已插入或试听。旧配方仍可用。用 library 列已保存资源，recall + id 读回配方，可拆出任意节点、公式、波表和面板重组，重新确认目标轨。

- 节点按上游到下游排列，任意多个 osc 都用不同 id。参数可写数值、k1 等旋钮、节点名或 {src:"A",base:300,depth:200}。反向连接用 {prev:"B",depth:40}，延迟一个采样点。自定义波形 wave:"custom" 配 expr；自定义运算用 math。音频保持余量。
- graph.amp 指向 adsr；不填会加默认音量包络。复音会复制整条链，长延迟优先放在 native。采样文件用 REAPER/Data 下相对路径，跨机也要带上。波表 frames 是等长单周期数组。旋钮适合控制连续量；声部数、波形类型和文件在生成时确定。
- 把 UI 当成这件乐器的一部分。按演奏动作原创布局、字体、色彩和控件，用 panel 传独立 HTML/CSS/JS，支持 Canvas、SVG、手绘和触控。通过 forge.on 读 controls 和 artwork，forge.set(index,value) 写归一化参数，松手 forge.end(index)，索引从 1 起。无需固定旋钮排布。只提供参数数据，不把装饰图说成实测波形。
- 用户需要视觉设计时可先用 openreaper_image 生图或编辑素材，指定适合面板的宽高，把 artwork 放入 create，用 forge.on 回传的图片作为全幅背景或局部纹理；文字与控件单独绘制。无生图配置时也能用程序绘图完成独特界面。

## 可用能力提示

下面只是能力例子，不能把它们当成固定组件清单。模型可以自行组合、改写，或补充完全新的实现：

- 音频分析：波形、频谱、峰值、包络、滤波器响应、瀑布图。
- 界面绘制：JSFX `@gfx` 原生界面、Forge Web Canvas/WebGL、示波器、粒子、曲线和自定义视觉。
- 交互控制：旋钮、XY 二维坐标、手绘曲线、断点包络、宏控制、MIDI 和宿主自动化。
- 声音结构：振荡器、噪声、包络、滤波、调制、延迟、颗粒、复音或单音结构，以及用户描述的其他 DSP。
- 素材处理：瞬态检测、自动切片、采样映射、MIDI 触发、重排和音频片段生成。

如果现有参数、stage 或工具不够，模型可以自己写新的 JSFX DSP、`@gfx` 绘制代码、Lua/ReaScript 辅助脚本和 Web 控件，然后通过 Forge 或 REAPER API 完成安装。先说明缺少什么，再实现最小可用版本；不要因为能力目录里没有某个词就拒绝创作。

手写 JSFX 需要通用 Web 面板时，放在 `Effects/OpenReaper/Forge/` 下，使用独立的 `.jsfx` 文件名和具名 slider，作为轨道顶层 FX 插入。Studio 会从当前参数生成旋钮。用 Forge list 核对实例和参数，必要时用返回的 id 调用 open，不要为打开界面再插一份。

## 参数设计

knobs 至少一个，乐器最多 63 个，效果器最多 64 个命名旋钮，value 为 0–1；引用编号从 1 开始。每个旋钮至少连接一处。可设 accent 为 #RRGGBB。用户指定硬件时可填 cc 0–119 和 channel 1–16（默认 1），REAPER 需启用设备控制消息，映射只响应所选轨道。

可用 decay、punch、tone、spread 等参数表达包络、起音、波形和失谐；具体映射由模型按音色决定。stages 顺序串联最多 8 段。每段用 knob 绑定或 amount 固定，min/max 映射范围可反向；同一 knob 能同时推动多段。drive、lowpass、tilt、gain、tremolo、delay 都是可用原语，不代表必须使用。给反馈和电平留余量。

native 最多 4 个。仅把有用的参数映射到外层：用 label 起听感名（如 Space），不需要调的内部模块设 hidden:true。每个未隐藏的原生 FX 多一个旋钮。默认 ReaPitch 半音、ReaEQ 第二段增益、ReaVerbate 房间大小、ReaDelay 湿声、ReaComp 阈值。覆盖时 param 是从 0 开始的宿主参数编号，value 是归一化值，不是 dB 或半音；不知道映射就保留默认并回读。

## 面板贴图

用户需要配图时，先看是否有指定附件。openreaper_image({action:"edit",file:"本轮附件或工作区图片路径"}) 在本地处理。需要新图时用 openreaper_image({action:"generate",prompt:"无字横幅，主体偏右，左侧暗色留白，关键细节放在水平中线附近 …"})。只传画面描述，避免泄露工程信息。生图会调用独立付费 API；未配置时提示设置 → 模型 → 生图，不索取密钥、不反复调用。用户只要声音时直接用默认动态面板。

默认居中裁成 1440 × 380。已有图片 ID 可用 edit + artwork 派生新版；可指定 width/height、fit（cover 裁切或 contain 补边）、flip、brightness（-1 至 1）、contrast/saturation（0 至 2）。需要视觉检查且模型支持时传 preview:true。把返回的 artwork 传给 create；已有实例用 openreaper_forge({action:"artwork",id,artwork})，空字符串恢复默认。不要为换图重新生成插件。

## 调用示例

轻微饱和的可弹低音：
```json
{"action":"create","track":"new","name":"Sub Rosa","instrument":"808","decay":1,"punch":2,"knobs":[{"label":"Decay","value":0.56},{"label":"Punch","value":0.32},{"label":"Heat","value":0.27}],"stages":[{"type":"drive","knob":3},{"type":"lowpass","knob":3,"min":1,"max":0.76}]}
```

一个旋钮让声源变远，后接原生混响（替换轨道占位符）：
```json
{"action":"create","track":"track:guid:{...}","name":"Horizon","accent":"#7FD8D1","knobs":[{"label":"Distance","value":0.22}],"stages":[{"type":"lowpass","knob":1,"min":1,"max":0.35},{"type":"gain","knob":1,"min":1,"max":0.46},{"type":"delay","knob":1,"max":0.22,"ms":82,"feedback":0.18}],"native":[{"name":"ReaVerbate","label":"Space"}]}
```

## 验收

确认返回的 rack、track_ref 和 editor_open。窗口打不开但插入成功时，仅重新 open。写入结果不明先 list，禁止自动重放。说明 ENV 创建包络，MIDI 可改 CC。不要把参数回读当作听过声音。工程保存后仍依赖返回的 Effects 相对路径下的 JSFX，跨机器要复制对应文件。变体用新实例，不覆盖旧文件或更改旧参数序号。
