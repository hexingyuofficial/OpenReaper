# OpenReaper 与 Studio 开发总览

2026-12-22 · 开发分支 codex/dev-handoff。方向以产品决定为准，完成度见当前证据。

## 产品决定

- 只做 REAPER，优先交付 Studio。音乐人安装后双击 REAPER，面板、私有 Agent、桥和缓存异步自启，无需终端或另装 MCP。宿主内授权。收起面板保持运行，在 REAPER 设置中禁用或重新启用，重启生效。退出只清理本实例所属服务。
- OpenReaper MCP 独立可用；Studio 与 MCP 共用 practical core，能力在 core 维护并用 core:sync 同步。旧模板只作回滚/兼容。
- Master 本地滚动缓存最近 30 秒立体声；只在用户要求时读片段，默认不外发。

## 首要体验 · 选中即引用

例如在 Vocal 轨框选第 9 至 12 小节。输入框上方自动出现「Vocal ×」「9–12 小节 ×」，直接输入「这里轻一点」。选中钢琴卷帘里的 8 个音符后，输入「只把这些音缩短一点」，不能改整段 MIDI。

1. 跟随本地明确选中状态。首版覆盖多轨、多 Item、时间选区、MIDI Item 和编辑器选中音符。区分整段和音符子集、时间选择和循环点。其它选区通过同一接口增加。光标附近对象不算选中。
2. 输入时保留原文，标签随选择更新，不触发推理。多选折叠显示数量，可展开。移除标签只排除该引用，直到选择改变或手动恢复，不改宿主选择。清空选择、切工程立即清除旧引用。
3. 发送时在本地冻结工程、对象引用、时间范围和版本，模型只收到简短摘要和可解析的引用。名称按数据处理。多选不截断目标，音符绑定 Take、事件定位和内容校验。执行前回查，禁止按名称或新选择替代。目标变化、重名无法定位或多个范围冲突时停止写入并询问。
4. [引用](../../scripts/studio/reaper/dialog/context_chip.lua)和[提示词](../../scripts/studio/lib/agent-seam/pi-jsonl.mjs)；提示词带 canonical_ref/selected binding，和 core 同源。Pi 只提案，[本地确认](../../scripts/studio/reaper/dialog/selection_edit.lua)支持增益、音高（±24）和淡入淡出，已验证 GUID、读回与撤销。时间范围和 MIDI 音符只引用。

## 操作确认策略（目标策略，当前所有写入确认）

由共享核心在执行前按整次请求判定，不能靠模型自行声明安全。选中仅提供上下文，明确指令才授权编辑。

- 直接执行：只读查询，或目标清楚、范围明确、可一次撤销、无外部影响的局部修改，如选中轨降 2 dB。一次请求合并撤销，读回后报告结果。
- 确认一次：删除或替换内容、影响全局节奏或路由、改动选区外对象、覆盖文件、向新服务发送素材或额外付费。显示目标数、影响、费用和可恢复性，授权绑定本次计划，变更后重新确认。
- 暂停：目标不明、失效、超出权限或无法证明写入范围。不得猜测或静默重试。原始素材文件禁止直接改写。撤销不能收回上传或费用。

## 二次开发

支持扩展选区、工具和服务；先定义版本化接口、权限、取消与测试。第三方返回候选素材，由核心校验、预览和插入；替换须确认。

## 当前证据

| 项目 | 检查结果 | 尚需验证 |
| --- | --- | --- |
| 迁移 | macOS arm64，Node 24.14，Pi 0.84.4，ReaImGui 0.10.0.5；core 同步 243 个模板，build/test/Lab 通过 | 发行基线仍需核对 REAPER 7.85；依赖审计含开发依赖 20 项、生产范围 11 项 |
| 启动 | Lab Pi/RPC、双轨、BlackHole、右停靠通过；DeepSeek Flash 完成建轨、导入升调、MIDI、读回 | Bridge 直调用约 0.3–0.8 秒；在线只读 47–57 秒，瓶颈在网关首 token。Core 已有意图路由、快速调用和 243 项索引 |
| 对话 | 顶部标签，＋新建，×收起，…归档/导出；归档立即隐藏，可展开列表恢复；一个常驻 Agent 的多会话跨工程延续，每轮附当前工程 | Pi 会话映射跨 RPC 重启持久化；旧工程会话按打开次序迁入全局列表；完整上下文在私有目录，跨设备不迁移 |
| 设置 | 协议、地址、遮罩密钥、模型目录和强度；独立选择听音模型，支持实际生成和附音频测试；弹窗首次居中 | 提供商修改后重启私有 Pi；支持 Responses、Chat Completions、Gemini v1beta |
| 音频 | Master 缓存回读通过；Lab 播放约两秒合成男声，回读与原音频相关性 0.995，截取约 0.3 秒 | Studio 听音适配已实现；当前网关未通过盲听，默认关闭；正式工程入口待验收 |

## 技术选择与验收

### 面板与响应

首次停靠右侧，宽度可拖调；不移动 Mixer 或重置主题。暗色跟 Mixer，聊天用气泡、耗时和复制图标，设置用齿轮。四套主题已读回；待验收缩放、焦点和停止。

[发送](../../scripts/studio/reaper/dialog/agent_bridge.lua)用异步 ExecProcess；Studio 和外部 MCP 共用 practical core。按工程实例与对话 ID 串行切 Pi 会话。发现先给 15 个 Macro；Core 根据原话生成意图路由和可直接执行的只读快速调用，catalog 提供 243 项 names-only 索引。只流式显示回答正文，约 80 毫秒轮询。支持标题、表格、列表、引用、围栏代码与原文复制。命令/发送超时 15/330 秒；断连、长文和取消待验。

### Agent

Pi RPC 只加载必要工具。弹窗不能自动关闭或恢复后补发写操作。分别报告面板、模型和桥的状态。

[语音入口](../../scripts/studio/lib/agent-seam/live-input.mjs)已模拟：开口冻结选区，只提交完整句；取消或跨工程结果丢弃。接口可接 OpenAI Realtime、Gemini Live 或本地引擎，当前未启用。

### 听音

共享内存约 3.9 MiB，缓存 32 秒，按需截取最近 30 秒内最多 3 秒 WAV 和测量。MCP 返回标准音频块；Studio 按[官方格式](https://developers.openai.com/api/docs/guides/audio-understanding)内联发送，Responses 用 `input_audio.audio_url`，Gemini 用 `inlineData`。仅用户要求时外发，Pi 历史不含 WAV。普通采样队列读后删除，中断或显式幂等请求可能保留。网关 Gemini 502，Astra 报不支持音频，Files API 404，盲听未通过。

## 开发顺序

1. 按[实验规则](LAB.md)在隔离 Lab 验收 Bridge、归档恢复、长对话、取消和断线。core 更新后运行 core:sync、build、test。
2. 验证低风险免确认策略和 MIDI 局部修改，保留一次撤销。
3. 验证缓存与听音，测资源占用和安装体验，再扩展服务和 MCP。

## 文档规则

- Studio 维护文档固定为本页和 LAB.md，分别上限 4000、1200 字符，含 Markdown、空格和换行，按 UTF-8 解码后计数。默认零新增。仅独立读者确有长期操作需求且无法合并时，先获项目负责人同意，新增一份须同步合并一份，专页限 1200 字符。
- 仅在产品决策、接口、复现步骤、实测结论或阻塞发生变化时修改相应段落。替换旧结论，禁止追加聊天记录、每日进度、重复交接或版本副本。超限先删重压缩，禁止靠拆页绕过。历史由 Git 保存。
- [根交接](../../HANDOFF.md)、[运行说明](../../scripts/studio/README.md)、[历史设计](../ARCHITECTURE.md)各保留原职责。旧档不扩写。提交前核对字数、链接和差异。凭据、工程、原始日志、音频及个人路径不入库。

## 核对依据

- [ReaImGui 项目](https://github.com/cfillion/reaimgui) 和本机 ReaImGui_Demo.lua 的 DockName、SetNextWindowDockID 示例。
- [REAPER API](https://www.reaper.fm/sdk/reascript/reascripthelp.html)、[JSFX 内存](https://www.reaper.fm/sdk/js/basiccode.php)、[播放状态](https://www.reaper.fm/sdk/js/vars.php)及本机 BirdBird_Global Sampler.jsfx。
- 本机 Pi 0.84.4 文档 docs/rpc.md、docs/sdk.md 与 [Studio RPC 实现](../../scripts/studio/lib/agent-seam/pi-rpc-host.mjs)。
