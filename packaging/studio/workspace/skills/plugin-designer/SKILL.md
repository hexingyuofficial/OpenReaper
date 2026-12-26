---
name: plugin-designer
description: Forge 插件设计。用户要做一个能弹的 808、定制一旋钮音效、生成带 Web 控件的 JSFX，为插件生成或更换贴图，或把自定义 DSP 与 REAPER 自带效果串成乐器/效果链时使用。仅调整已有普通 FX 时直接用 Core。
---

# Forge · Plugin Designer

从用户要听到的变化反推需要的旋钮。先用一个宏表达一个听感，再加确实需要独立调整的参数。每次 create 都新建独立 JSFX，参数可自动化；JSFX 和原生效果收在同一个具名 FX Container 内，用户只需操作外层。Web 界面关闭后宿主继续处理声音。它不是 VST 导出器。

## 选择目标

- 查询或恢复编辑器：openreaper_forge({action:"list"})，按返回的实例 id 调 open。区分同名实例。用户只要调整已有旋钮时，按 controls 中的 FX GUID、param 和本轮轨道查询结果定位，使用 Core 改参数或写自动化；不要重复 create。
- 明确要求乐器时用 instrument:"808", track:"new"；新轨开启全部 MIDI 输入、监听和录音预备。当前引擎为单音、力度响应、触发后自然衰减的正弦低音鼓，接收宿主 MIDI 音符，也可点击网页键盘试听。不是通用复音乐器。
- 效果器不传 instrument，指定当前工程准确的 track:guid:{...}，追加至该轨末端。目标不明确先问，或用户指定新轨时用 new。空效果轨须输入音频才有声音。写入前核对目标，权限由面板处理。
- 只用 openreaper_forge，传结构化参数。不要把用户句子、脚本或 HTML 当代码运行。未支持的声音可建议替代方案；不要谎称做到了任意合成或移调算法。

## 参数设计

knobs 为 1–8 个命名旋钮，value 为 0–1；引用编号从 1 开始。每个旋钮至少连接一处。可设 accent 为 #RRGGBB。用户指定硬件时可填 cc 0–119 和 channel 1–16（默认 1），REAPER 需启用设备控制消息，映射只响应所选轨道。

808 的 decay（默认第 1 个）控制约 0.12–4 秒衰减；punch 控制起音下滑。stages 顺序串联最多 8 段。每段用 knob 绑定或 amount 固定，min/max 映射范围可反向；同一 knob 能同时推动多段。drive 饱和，lowpass 为对数截止频率，tilt 明暗平衡（0.5 中性），gain 为线性衰减，tremolo 可设 hz，delay 为交叉反馈的干湿比（ms 5–1500，feedback 0–0.9，最多两段）。给反馈和电平留余量。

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
