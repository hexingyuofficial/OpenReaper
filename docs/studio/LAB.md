# macOS 实验区

在已构建的仓库根目录操作。需要 Python 3.9+、Node、pi、REAPER、ReaImGui。默认从本机 REAPER 的 UserPlugins 读取当前架构的 ReaImGui，也可通过 LAB_IMGUI 指定 dylib。启动器不复制日常偏好、许可和密钥。

```sh
/usr/bin/python3 -B scripts/studio/lab/lab.py check
/usr/bin/python3 -B scripts/studio/lab/lab.py app
```

- check 建独立目录，检查私有 Pi、本机 RPC、命令列表和实验队列，不开宿主，不调用模型。app 首次生成并输出启动器路径。切到测试桌面再双击，也可用同脚本的 launch 命令。无法强制桌面编号。启动器读取当前仓库，下次启动同步 Lua。移动仓库后按新路径重建。首启可能扫描插件或提示许可。
- 每份克隆按绝对路径分配 ~/.openreaper/labs 下的独立目录。lab/profile 存配置，lab/home 存私有 Pi，lab/runtime 每次创建合成工程、端点和队列。公司已有 ~/.openreaper/lab 和 lab-cycle 属于旧实验区，原启动器仍可用，保留原目录与未保存修改。不要同时运行两套手动实验版。
- 手动版沿用自选声卡，切换设备保留面板和 Pi，不自动播放。新配置预留右侧 dockermode14=3，不移动 Mixer。只用本次目录的 Studio-LAB.RPP 或 Studio-B.RPP。测试素材用副本。查看终端输出或 evidence、运行目录的 reaper.log、panel、blocked、audio 排查问题。
- 可选 cycle 命令在独立 lab-cycle 设置 BlackHole 2ch，核对声卡、右停靠、Pi 和双轨查询。仅自动退出本轮无修改的合成工程，不播放音频，不发模型请求。旧实验区连续 6 次通过。新版空配置曾在扫描插件时退出，已将自动测试插件路径指向空目录。复测未到 ready，待核对首启提示。不要自动确认弹窗。禁止修改系统声卡或工作主题。
- 不用默认 studio:start、日常 Bridge 和个人 Pi。实验 Bridge 限 ping 与 get_state，编辑提案由面板本地确认。禁止批量结束进程、擅自保存工程或重启日常实例。同一账户的配置隔离不能替代虚拟机。
