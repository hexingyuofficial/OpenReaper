# macOS 实验区

在已构建的仓库根目录操作。需要 Python 3.9+、Node、pi、REAPER、ReaImGui。默认从本机 REAPER 的 UserPlugins 读取当前架构的 ReaImGui，也可通过 LAB_IMGUI 指定 dylib。启动器不复制日常偏好、许可和密钥。

```sh
/usr/bin/python3 -B scripts/studio/lab/lab.py check
/usr/bin/python3 -B scripts/studio/lab/lab.py app
```

- `check` 只检查私有 Pi、RPC、practical core 目录和 transport，不启动 REAPER 或模型；没有 slash command 时内置提示正常。`app` 生成独立启动器，无法指定桌面。首次启动可能扫描插件或提示许可，不要自动确认。
- 每份克隆按绝对路径分配 `~/.openreaper/labs/<hash>`。`profile` 存实验 REAPER 配置；每次启动在 `runtime/lab-*` 新建合成工程、私有 Pi HOME、端点、practical `transport/requests/results/claims`、Project Index 和 artifact 目录。旧 `lab` 与 `lab-cycle` 保留。
- 只用隔离工程和合成素材。Lab 沿用实验声卡，不动 Mixer、主题或日常 REAPER。`cycle` 先用模拟返回值验证首条消息、裁切与绘制异常清理，再用 BlackHole 2ch 验 RPC、双轨、右停靠及 Master 音频缓存回读，自动退出。排查看 `reaper.log` 和 `panel`；可恢复的面板异常堆栈在 `bridge.log`，实验中止原因在 `blocked`。勿批量结束进程。
- 联网 Agent 验收运行 `python3 -B scripts/studio/lab/lab.py launch --online`。它把本机模型配置临时复制到运行目录（权限 600，退出后删除），沿用所选模型并开放模板；只允许隔离 Lab 写入。Master 已装监听器，可播放后验收听音。用未在问题中透露内容的合成素材核对描述，接口成功不等于听到。当前网关听音未通过，默认关闭；视频帧走 FFmpeg 内存管线。不会启动日常 REAPER。
- 不用日常 Bridge 或个人 Pi。普通 Lab 仅查状态、目录和提案；online Lab 和 agent-preview 才开放 243 模板、15 Macro、撤销与视频取帧。同一账户下的配置隔离不等于虚拟机隔离。
