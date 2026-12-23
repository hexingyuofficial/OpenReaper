# macOS 实验区

在已构建的仓库根目录操作。需要 Python 3.9+、Node、pi、REAPER、ReaImGui。默认从本机 REAPER 的 UserPlugins 读取当前架构的 ReaImGui，也可通过 LAB_IMGUI 指定 dylib。启动器不复制日常偏好、许可和密钥。

```sh
/usr/bin/python3 -B scripts/studio/lab/lab.py check
/usr/bin/python3 -B scripts/studio/lab/lab.py app
```

- `check` 只检查私有 Pi、RPC、practical core 目录和 transport，不启动 REAPER 或模型；没有 slash command 时内置提示正常。`app` 生成独立启动器，无法指定桌面。首次启动可能扫描插件或提示许可，不要自动确认。
- 每份克隆按绝对路径分配 `~/.openreaper/labs/<hash>`。`profile` 存实验 REAPER 配置；每次启动在 `runtime/lab-*` 新建合成工程、私有 Pi HOME、端点、practical `transport/requests/results/claims`、Project Index 和 artifact 目录。旧 `lab` 与 `lab-cycle` 保留。
- 只用隔离工程和合成素材。Lab 沿用实验声卡，不播放、不动 Mixer、主题或日常 REAPER。`cycle` 可用 BlackHole 2ch 检查 RPC、双轨和右停靠后自动退出。排查看运行目录的 `reaper.log`、`panel`、`blocked`；勿批量结束进程或自动保存。
- 联网 Agent 验收运行 `python3 -B scripts/studio/lab/lab.py launch --online`。它把本机私有模型配置临时复制到运行目录（权限 600，REAPER 退出后删除），用 DeepSeek Flash、合成 440 Hz 音频和模板工具；只允许隔离 Lab 写入。可验收连通、建轨、导入、升调、读回和 FX 能力边界。不会启动日常 REAPER。
- 不用日常 Bridge 或个人 Pi。普通 Lab 限 ping/get_state；online Lab 才开放 practical 模板写入。同一账户下的配置隔离不等于虚拟机隔离。
