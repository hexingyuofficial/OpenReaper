# OpenReaper 与 Studio 开发总览

2026-12-25 · 开发分支 codex/dev-handoff。方向以产品决定为准，完成度见当前证据。

## 产品决定

- 只做 REAPER，优先交付 Studio。音乐人安装后双击 REAPER，面板、私有 Agent、桥和缓存异步自启，无需终端或另装 MCP。宿主内授权。收起面板保持运行，在 REAPER 设置中禁用或重新启用，重启生效。退出只清理本实例所属服务。
- OpenReaper MCP 独立可用；Studio 与 MCP 共用 practical core，能力在 core 维护并用 core:sync 同步。旧模板只作回滚/兼容。
- Master 本地滚动缓存最近 30 秒立体声；只在用户要求时读片段，默认不外发。

## 首要体验 · 选中即引用

例如在 Vocal 轨框选第 9 至 12 小节。输入框上方自动出现「Vocal ×」「9–12 小节 ×」，直接输入「这里轻一点」。选中钢琴卷帘里的 8 个音符后，输入「只把这些音缩短一点」，不能改整段 MIDI。

1. 跟随本地明确选中状态。首版覆盖多轨、多 Item、时间选区、MIDI Item 和编辑器选中音符。区分整段和音符子集、时间选择和循环点。其它选区通过同一接口增加。光标附近对象不算选中。
2. 输入时保留原文，标签随选择更新，不触发推理。多选折叠显示数量，可展开。移除标签只排除该引用，直到选择改变或手动恢复，不改宿主选择。清空选择、切工程立即清除旧引用。
3. 发送时在本地冻结工程、对象引用、时间范围和版本，模型只收到简短摘要和可解析的引用。名称按数据处理。多选保留目标，音符绑定 Take、事件定位和内容校验。执行前回查，禁止按名称或新选择替代。目标变化、重名无法定位或多个范围冲突时停止写入并询问。
4. [引用](../../scripts/studio/reaper/dialog/context_chip.lua)与[提示词](../../scripts/studio/lib/agent-seam/pi-jsonl.mjs)传 canonical_ref、选中 Take、音高、走带和附近标记。明确指令可直接调用 Core；选区预览保留[本地确认](../../scripts/studio/reaper/dialog/selection_edit.lua)。撤销核对工程、版本和栈顶并读回。

## 操作确认策略（目标；现由手册与各模板校验，未统一强制）

由共享核心在执行前按整次请求判定，不能靠模型自行声明安全。选中仅提供上下文，明确指令才授权编辑。

- 直接执行：只读查询，或目标清楚、范围明确、可一次撤销、无外部影响的局部修改，如选中轨降 2 dB。一次请求合并撤销，读回后报告结果。
- 确认一次：删除或替换内容、影响全局节奏或路由、改动选区外对象、覆盖文件、向新服务发送素材或额外付费。显示目标数、影响、费用和可恢复性，授权绑定本次计划，变更后重新确认。
- 暂停：目标不明、失效、超出权限或无法证明写入范围。不得猜测或静默重试。原始素材文件禁止直接改写。撤销不能收回上传或费用。

## 二次开发

支持扩展选区、工具和服务；先定义版本化接口、权限、取消与测试。第三方素材由核心校验、预览和插入；替换须确认。

## 当前证据

| 项目 | 检查结果 | 尚需验证 |
| --- | --- | --- |
| 0.1.2 | 0.1.1 基线；243 原子、15 Macro 全开；Pi coding tools、三档权限和免密联网搜索/读页 | build/test/Lab 与抽样通过；仍待另一台 Mac 试用 |
| 30 秒 | 官方 deepseek-flash 新会话：查询 3.5、导入 6.4、移动 6.8、升调 9.1、降调 5.3、撤销 1、FX 4.2、空 MIDI 5.4、包络 14.2 秒 | 记录路由、首事件、工具和总耗时；未确认 4.1 版本号 |
| 视频 | gpt-6.3-astra 视觉 Agent 实际调用拼图工具：2 秒合成片抽 8 帧并返回 2 张高清帧，识别约 1 秒处黄转蓝；约 3.7 秒。Astra thinking=off 自动映射为最低 low | 同一 SuiXiang 网关的 Responses `input_video` 返回 400（不支持该内容类型）；Chat Completions `video_url` 返回 200，但模型确认未收到视频。auto 只尝试显式声明 video 输入的模型，其余走 FFmpeg 拼图/局部高清帧 |
| 对话 | 常驻 Agent 多会话跨工程延续，页签右键命名、×收起、…归档恢复。切工程停旧轮，桥核对本轮工程 | Pi 会话映射本机持久化；旧工程会话按打开次序迁入全局列表 |
| 设置 | 齿轮配置 Responses、Chat Completions、Gemini v1beta；左下切模型。拖放、＋、粘贴传路径，视觉模型另收图片；截图缓存限 24 张 | 提供商变更后重启；Master 缓存回读通过，听音网关未过盲听，默认关闭 |

## 技术选择与验收

### 面板与响应

首次停靠右侧，宽度可拖调；不移动 Mixer 或重置主题。暗色跟 Mixer，顶部显示 Agent 名称而不显示工程名；聊天用气泡、耗时和复制图标，工具、回复片段按事件顺序交错，设置用齿轮。Enter 发送、Shift+Enter 换行（1–6 行）。统一使用本机可验证的中文无衬线字体；正文 16、标题 20/18/16；等待状态 11 号字带轻量省略号；长名省略悬停，耗时可展开。

[发送](../../scripts/studio/reaper/dialog/agent_bridge.lua)用异步 ExecProcess；Studio 和外部 MCP 共用 practical core。按对话 ID 串行切 Pi 会话。发现先给 15 个 Macro；Core 根据原话生成意图路由和可直接执行的只读快速调用，catalog 提供 243 项 names-only 索引。只流式显示回答正文，约 80 毫秒轮询。支持标题、表格、列表、引用、围栏代码与原文复制。单轮上限 12 分钟；失败不重放。

### Agent

Pi RPC 启用 OpenReaper、search/fetch 与 coding tools。联网查询和 URL 会发给 Exa/Parallel。默认完全访问=macOS 用户权限，无沙箱；工作区禁 Shell 并限路径；询问由面板逐次批准。

[语音入口](../../scripts/studio/lib/agent-seam/live-input.mjs)已模拟：开口冻结选区，只提交完整句；取消或跨工程结果丢弃。接口可接 Realtime 或本地引擎，当前未启用。

### 听音

Item 的 RMS/LUFS、峰值、静音和瞬态直接调用 REAPER 原生 `AudioAccessor`/peak 接口，由 Core 汇总。Master 最近 30 秒需要随 Studio 附带的轻量 Listen Buffer JSFX，因为 REAPER 原生 API 不提供回看 Master 输出的环形缓存。它只在内存中保留约 3.9 MiB，按需截取最多 3 秒并返回测量。听感模型接口仍保留为可选项，失败不阻断本地分析，也不写入 Pi 历史。

## 开发顺序

1. 按[实验规则](LAB.md)验 Finder 拖至面板与编排区、截图粘贴、长对话和断线。core 更新后运行 core:sync、build、test。
2. 优化视频多轮耗时，验证确认策略和 MIDI 局部修改。
3. 验证缓存与听音，测资源占用和安装体验，再扩展服务和 MCP。

## 文档规则

- Studio 维护文档固定为本页和 LAB.md，分别上限 4000、1200 字符，含 Markdown、空格和换行，按 UTF-8 解码后计数。默认零新增。仅独立读者确有长期操作需求且无法合并时，先获项目负责人同意，新增一份须同步合并一份，专页限 1200 字符。
- 仅在产品决策、接口、复现步骤、实测结论或阻塞发生变化时修改相应段落。替换旧结论，禁止追加聊天记录、每日进度、重复交接或版本副本。超限先删重压缩，禁止靠拆页绕过。历史由 Git 保存。
- [根交接](../../HANDOFF.md)、[运行说明](../../scripts/studio/README.md)、[历史设计](../ARCHITECTURE.md)各保留原职责。旧档不扩写。提交前核对字数、链接和差异。凭据、工程、原始日志、音频及个人路径不入库。

## 核对依据

- [ReaImGui 项目](https://github.com/cfillion/reaimgui) 和本机 ReaImGui_Demo.lua 的 DockName、SetNextWindowDockID 示例。
- [REAPER API](https://www.reaper.fm/sdk/reascript/reascripthelp.html)、[JSFX 内存](https://www.reaper.fm/sdk/js/basiccode.php)、[播放状态](https://www.reaper.fm/sdk/js/vars.php)及本机 BirdBird_Global Sampler.jsfx。
- 本机 Pi 0.84.4 文档 docs/rpc.md、docs/sdk.md 与 [Studio RPC 实现](../../scripts/studio/lib/agent-seam/pi-rpc-host.mjs)。
