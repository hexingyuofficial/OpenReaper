"""macOS development profile. Never discover, attach to, or stop another REAPER."""
import argparse
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import struct
import subprocess as sp
import sys
import tempfile
import time
import urllib.request
import wave

source = Path(__file__).resolve().parent
scripts = source.parent
repo = scripts.parents[1]
app = Path("/Applications/REAPER.app/Contents/MacOS/REAPER")
# Two fresh clones must never share a queue, an RPC endpoint or a profile.
workspace = hashlib.sha256(os.fsencode(repo)).hexdigest()[:16]
base = Path.home() / ".openreaper" / "labs" / workspace
fixture = """<REAPER_PROJECT 0.1 "7.85" 0
  TEMPO 120 4 4
  <TRACK
    NAME "LAB - Vocal"
    SEL 1
  >
  <TRACK
    NAME "LAB - Piano"
  >
>
"""


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def executable(name):
    result = shutil.which(name)
    require(result, "缺少命令 " + name)
    return Path(result).absolute()


def write_tone(path, duration_seconds=2):
    sample_rate = 44100
    frame_count = sample_rate * duration_seconds
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(sample_rate)
        samples = (int(12000 * math.sin(2 * math.pi * 440 * i / sample_rate))
                   for i in range(frame_count))
        audio.writeframes(b"".join(struct.pack("<h", sample) for sample in samples))


def prepare(root, cycle, preview=False, web=True):
    plugin = "reaper_reawebapi-" + platform.machine() + ".dylib"
    default = Path.home() / "Library/Application Support/REAPER/UserPlugins" / plugin
    webapi = Path(os.environ.get("LAB_WEBAPI", default)).expanduser().absolute()
    require(app.is_file(), "请安装 REAPER 到 /Applications")
    require((repo / "packages/mcp-server/dist/tools/ping.js").is_file(), "请先 npm run build")
    profile = root / "profile"
    studio = root / ("agent-data" if preview else "home/.openreaper/studio")
    for folder in (profile / "UserPlugins", profile / "ColorThemes", profile / "EmptyPlugins",
                   profile / "Scripts", profile / "Effects",
                   root / "evidence", root / "runtime"):
        folder.mkdir(parents=True, exist_ok=True)
    require(not any(f.is_symlink() for f in root.rglob("*")), "实验目录含链接，已暂停")
    require(not (profile / "Scripts/__startup.lua").exists(), "实验区出现额外启动脚本")
    target = profile / "UserPlugins" / plugin
    if not target.exists():
        require(webapi.is_file(), "请安装 ReaWebAPI 或指定 LAB_WEBAPI")
        shutil.copy2(webapi, target)
    listen_source = repo / "vendor/openreaper-core/reaper/bridge/resources/OpenReaper_Listen_Buffer.jsfx"
    require(listen_source.is_file(), "缺少 OpenReaper Listen Buffer JSFX")
    shutil.copy2(listen_source, profile / "Effects/OpenReaper_Listen_Buffer.jsfx")
    for theme in (app.parents[1] / "InstallFiles/ColorThemes").glob("Default*.ReaperThemeZip"):
        if not (profile / "ColorThemes" / theme.name).exists():
            shutil.copy2(theme, profile / "ColorThemes")
    ini = profile / "REAPER.ini"
    if not ini.exists():
        config = ["[REAPER]", "dockermode14=3",
                  "dockermode0=0", "mixwnd_dock=1", "midiins=0", "midiouts=0",
                  "defsavepath=" + str(root / "runtime"), "autosavedir=" + str(root / "runtime"),
                  "autosavedir_unsaved=" + str(root / "runtime")]
        for key in ("vstpath", "vstpath64", "vstpath_arm64"):
            config.append(key + "=" + str(profile / "EmptyPlugins"))
        if cycle:
            config.extend(["coreaudioindevnew=BlackHole 2ch", "coreaudiooutdevnew=BlackHole 2ch",
                           "coreaudiobs=512", "coreaudiobsuse=0", "coreaudiosrate=48000", "coreaudiosrateuse=0"])
        ini.write_text("\n".join(config) + "\n")
    if preview or web:
        # REAPER owns the width of a docked ReaWebAPI window. Seed only
        # an unset right docker in the isolated preview, never a saved size.
        settings = ini.read_text()
        if not re.search(r"^dockheight_r=", settings, re.I | re.M):
            ini.write_text(settings.replace("[REAPER]\n", "[REAPER]\ndockheight_r=380\n", 1))
    if cycle or web:
        # REAPER adds system VST3 paths when migrating a new profile. Keep
        # that scan out of the synthetic test process. Never edit the manual INI.
        text = ini.read_text()
        if not re.search(r"^vstfullstate=", text, re.I | re.M):
            text = text.replace("[REAPER]\n", "[REAPER]\nvstfullstate=33605\n", 1)
        for key in ("vstpath", "vstpath64", "vstpath_arm64"):
            text = re.sub("^" + key + "=.*$", lambda _: key + "=" + str(profile / "EmptyPlugins"),
                          text, flags=re.M | re.I)
        ini.write_text(text)
    if cycle:
        for key in ("coreaudioindevnew", "coreaudiooutdevnew"):
            require(re.findall("^" + key + "=(.*)$", ini.read_text(), re.M | re.I) == ["BlackHole 2ch"],
                    "自动测试区声卡设置不符")
        devices = sp.check_output(["/usr/sbin/system_profiler", "SPAudioDataType"], text=True, timeout=20)
        require("BlackHole 2ch:" in devices, "自动测试需要 BlackHole 2ch")
        sp.run(["xcrun", "clang", source / "route.c", "-framework", "CoreAudio",
                "-framework", "CoreFoundation", "-o", root / "route"], check=True)
    key = studio / "pi/agent/models.json"
    if key.exists():
        require(key.stat().st_mode & 0o077 == 0 and key.stat().st_nlink == 1, "请核对私有模型文件权限")
    face = profile / "Scripts/OpenReaper"
    dialog = face / "studio/dialog"
    shutil.copytree(scripts / "reaper/dialog", dialog, dirs_exist_ok=True)
    shutil.copyfile(repo / "reaper/packs/core/lib/json.lua", dialog / "json.lua")
    shutil.copyfile(scripts / "reaper/openreaper_studio_dialog.lua", face / "openreaper_studio_dialog.lua")
    return webapi


def build_launcher(root, webapi, node, pi):
    bundle = base / "OpenReaper Lab.app"
    require(not bundle.exists(), "启动器已存在，直接双击即可。源码会在启动时重新加载。")
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        folder = Path(tmp) / bundle.name / "Contents"
        (folder / "MacOS").mkdir(parents=True)
        info = dict(CFBundleExecutable="OpenReaperLab", CFBundleIdentifier="local.openreaper.lab." + workspace,
                    CFBundleName="OpenReaper Lab", CFBundlePackageType="APPL", CFBundleVersion="1",
                    NSHighResolutionCapable=True, LabRoot=str(root), LabScript=str(source / "lab.py"),
                    LabPath=f"{node.parent}:{pi.parent}:/usr/bin:/bin:/usr/sbin:/sbin", LabWebAPI=str(webapi))
        (folder / "Info.plist").write_bytes(plistlib.dumps(info))
        sp.run(["xcrun", "clang", "-fobjc-arc", "-framework", "Cocoa", source / "launcher.m",
                "-o", folder / "MacOS/OpenReaperLab"], check=True)
        sp.run(["codesign", "--force", "--sign", "-", folder.parent], check=True)
        sp.run(["codesign", "--verify", "--strict", folder.parent], check=True)
        folder.parent.rename(bundle)
    print(bundle)


def rpc(url):
    require(re.fullmatch(r"http://127\.0\.0\.1:[0-9]+/(health|commands)", url), "非本机 RPC 地址")
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(url, timeout=10) as reply:
        return json.load(reply)


def wait_for(file, processes, timeout=30):
    deadline = time.monotonic() + timeout
    while not file.exists():
        for child in processes:
            require(child.poll() is None, f"等待 {file.name} 时子进程 {child.pid} 已退出，返回 {child.returncode}")
        blocked = file.parent / "blocked"
        if blocked.exists():
            raise RuntimeError(blocked.read_text())
        require(time.monotonic() < deadline, "等待超时，请检查实验窗口和本机授权 " + file.name)
        time.sleep(0.2)


def session(root, node, pi, mode, online=False, preview=False, web=True):
    cycle = mode == "cycle"
    profile = root / "profile"
    run = Path(tempfile.mkdtemp(prefix="lab-", dir=root / "runtime"))
    home = run / "home"
    studio = home / ".openreaper/studio"
    studio.mkdir(parents=True, exist_ok=True)
    # The test app keeps its own preferences and chat sessions across launches.
    # Each REAPER instance still gets a fresh transport and runtime configuration.
    private = root / "agent-data" if preview else studio
    for subdir in ("pi/agent", "pi/sessions", "workspace"):
        (private / subdir).mkdir(parents=True, exist_ok=True)
    # The practical core uses its own foundation.bridge.v1 transport. Keep
    # every session under a fresh directory so the Lab can never consume a
    # request or heartbeat from another REAPER instance.
    transport = run / "transport"
    for folder in (transport, transport / "requests", transport / "results", transport / "claims"):
        folder.mkdir()
    project_index = run / "project-index"
    project_index.mkdir()
    artifact_root = run / "artifacts"
    artifact_root.mkdir()
    render_root = run / "renders"
    render_root.mkdir()
    print("实验目录", run, flush=True)
    copied_model_files = []
    if online:
        source_agent = Path(os.environ.get("LAB_MODEL_DIR", Path.home() / ".openreaper/studio/pi/agent"))
        lab_agent = studio / "pi/agent"
        source_files = [(source_agent / name, lab_agent / name)
                        for name in ("models.json", "settings.json")]
        for source_file, target_file in source_files:
            require(source_file.is_file() and not source_file.is_symlink(),
                    "缺少本机 Studio 模型配置 " + source_file.name)
            if source_file.name == "models.json":
                require(source_file.stat().st_mode & 0o077 == 0 and source_file.stat().st_nlink == 1,
                        "模型密钥文件权限不安全，请先检查 Studio 配置")
            require(not target_file.exists(), "Lab 已有模型配置，未覆盖 " + target_file.name)
        try:
            for source_file, target_file in source_files:
                shutil.copyfile(source_file, target_file)
                os.chmod(target_file, 0o600)
                copied_model_files.append(target_file)
        except OSError:
            for model_file in copied_model_files:
                model_file.unlink(missing_ok=True)
            raise
        write_tone(run / "Tone-440Hz.wav")
    elif cycle:
        write_tone(run / "Tone-440Hz.wav", duration_seconds=12)
    bridge_script = repo / "vendor/openreaper-core/reaper/bridge/openreaper-live-bridge.lua"
    require(bridge_script.is_file(), "缺少 practical OpenReaper live Bridge，请先运行 npm run core:sync")
    bridge_owner = "openreaper-lab-" + workspace
    env = dict(HOME=str(home), TMPDIR=str(run), PATH=str(node.parent) + ":/usr/bin:/bin:/usr/sbin:/sbin",
               LANG="en_US.UTF-8", LAB_ROOT=str(root), LAB_RUN=str(run), LAB_WEB="1" if web else "0",
               OPENREAPER_LIVE_BRIDGE_TRANSPORT_DIR=str(transport),
               OPENREAPER_LIVE_BRIDGE_SCRIPT_PATH=str(bridge_script),
               OPENREAPER_LIVE_BRIDGE_OWNER=bridge_owner,
               OPENREAPER_LIVE_BRIDGE_GENERATION="1",
               OPENREAPER_PROJECT_INDEX_STATE_ROOT=str(project_index),
               OPENREAPER_PROJECT_INDEX_LOGICAL_SESSION_KEY="lab-" + workspace,
               OPENREAPER_ARTIFACT_ROOT=str(artifact_root),
               OPENREAPER_LIVE_SMOKE_ARTIFACT_ROOT=str(artifact_root),
               OPENREAPER_LIVE_SMOKE_RENDER_ROOT=str(render_root),
               LAB_BRIDGE=str(bridge_script), LAB_CYCLE="1" if cycle else "0",
               OPENREAPER_STUDIO_PI_BIN=str(pi), OPENREAPER_STUDIO_PI_ROOT=str(private / "pi"),
               OPENREAPER_STUDIO_WORKSPACE=str(private / "workspace"),
               OPENREAPER_STUDIO_PI_EXTENSION=str(source / "readonly.mjs"),
               OPENREAPER_STUDIO_PI_ARGS="--no-skills --no-prompt-templates --no-themes" +
               ("" if online else " --offline"),
               LAB_ALLOW_TEMPLATES="1" if online or preview else "0")
    ffmpeg = shutil.which("ffmpeg") or shutil.which(str(Path.home() / ".local/bin/ffmpeg"))
    if ffmpeg:
        env["OPENREAPER_FFMPEG"] = ffmpeg
    if preview and mode == "launch":
        # Preview uses the full toolset, always bound to a Studio turn.
        env["OPENREAPER_STUDIO_PI_ARGS"] = "--no-skills --no-prompt-templates --no-themes"
    elif not online:
        env["PI_OFFLINE"] = "1"
    else:
        # The host accepts unscoped prompts only when this explicit Lab flag,
        # template permission, and a run directory under the private Lab root
        # are all present. That gives the model a writable synthetic project
        # for acceptance tests without weakening Studio's normal project scope.
        env["OPENREAPER_STUDIO_LAB_UNSCOPED"] = "1"
    endpoint = run / "endpoint.json"
    face = studio / "face-config-v1.json"
    engine = host = None
    (run / "active").touch()
    try:
        if mode != "check":
            (run / "Studio-LAB.RPP").write_text(fixture)
            (run / "Studio-B.RPP").write_text(fixture.replace("LAB - Vocal", "B - Strings").replace("LAB - Piano", "B - Bass"))
            with (run / "reaper.log").open("xb") as output:
                engine = sp.Popen([app, "-newinst", "-nosplash", "-cfgfile", profile / "REAPER.ini",
                                   run / "Studio-LAB.RPP", source / "boot.lua"], cwd=run, env=env,
                                  stdout=output, stderr=sp.STDOUT)
            (run / "lab.pid").write_text(str(engine.pid))
            # First launch may spend several minutes scanning the machine's VST3s.
            wait_for(run / "ready", [engine], 2400)
            env["OPENREAPER_STUDIO_REAPER_PID"] = str(engine.pid)
        host = sp.Popen([node, scripts / "studio-pi-rpc-host.mjs", "--endpoint-file", endpoint],
                        cwd=run, env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        wait_for(endpoint, [host])
        api = json.loads(endpoint.read_text())
        require(api["hostPid"] == host.pid and rpc(api["healthUrl"])["piPid"] == api["piPid"], "Pi 身份错误")
        commands = rpc(api["commandsUrl"])
        require(commands.get("ok"), "Pi RPC 命令状态不可读")
        print(f"私有 Pi 和本机 RPC 已就绪（slash commands={len(commands.get('commands', []))}，"
              f"内置提示={bool(commands.get('fallback'))}）", flush=True)
        if mode == "check":
            probe = """import {getBridgeClient} from './packages/pi-extension-openreaper/kernel.mjs';
const c=await getBridgeClient();
if(c.queueDir!==process.env.OPENREAPER_LIVE_BRIDGE_TRANSPORT_DIR) throw Error('transport');
const catalog=await c.kernel.listTemplates({surface:'catalog',limit:1});
if(!catalog.ok || !catalog.result?.count) throw Error('catalog');
process.env.OPENREAPER_STUDIO_SCOPE_FILE=process.env.LAB_RUN+'/check.scope';
const {default:register}=await import('./scripts/studio/lab/readonly.mjs');
const names=[];
await register({registerTool(tool){names.push(tool.name)}});
if(!names.includes('openreaper_get_state') || !names.includes('openreaper_propose_edit') ||
   names.includes('openreaper_call_template') !== (process.env.LAB_ALLOW_TEMPLATES==='1') ||
   names.includes('openreaper_capture_video_frames') !== (process.env.LAB_ALLOW_TEMPLATES==='1')) throw Error('tool scope');"""
            sp.run([node, "--input-type=module", "-e", probe], env=env, cwd=repo, check=True, timeout=15)
            print("独立 practical transport 及工具注册检查通过。未启动 REAPER 或调用模型。")
            return
        face.write_text(json.dumps(dict(contract="openreaper.studio.face_config.v1",
            nodeCommand=str(node), piBridgeScript=str(scripts / "studio-pi-send.mjs"),
            piCommandsScript=str(scripts / "studio-pi-commands.mjs"), piRpcUrl=api["promptUrl"],
            piCommandsUrl=api["commandsUrl"], piMode="rpc_background"), ensure_ascii=False))
        (run / "allow").touch()
        wait_for(run / "panel", [engine, host])
        probe = """import {executePing,executeGetState} from './packages/pi-extension-openreaper/tools.mjs';
const read=async p=>JSON.parse((await p).content[0].text);
if(!(await read(executePing())).ok) throw Error('ping');
const state=await read(executeGetState('lab',{scope:'tracks',limit:3}));
const tracks=state.result?.tracks;
if(!Array.isArray(tracks?.items)) throw Error('tracks '+JSON.stringify(state).slice(0,1200));
if(process.env.LAB_CYCLE==='1' && tracks.items.map(t=>t.name).join('|')!=='LAB - Vocal|LAB - Piano') throw Error('fixture');"""
        sp.run([node, "--input-type=module", "-e", probe], env=env, cwd=repo, check=True, timeout=18)
        print("面板与轨道查询已就绪", flush=True)
        if online:
            print("联网验收已启用：只使用隔离 Lab 工程与合成音频 " + str(run / "Tone-440Hz.wav"),
                  flush=True)
        if cycle:
            wait_for(run / "loaded", [engine, host])
            time.sleep(1)
            require("position=3" in (run / "panel").read_text(), "未停靠右侧")
            audio_probe = """import {getPracticalKernel} from './packages/pi-extension-openreaper/practical-kernel.mjs';
import {executeDspAnalysis} from './packages/pi-extension-openreaper/tools.mjs';
const kernel=await getPracticalKernel();
const reply=await kernel.callTemplate({id:'template.analysis.listen_recent_audio',params:{seconds:0.5,offset_seconds:0.25}},10000);
const result=reply?.result; const summary=result?.summary; const audio=result?.audio_content; const m=summary?.measurements;
if(!reply?.ok || audio?.format!=='wav' || typeof audio.data!=='string') throw Error('audio_capture '+JSON.stringify(reply).slice(0,600));
if(summary?.duration_seconds<0.5 || summary?.offset_seconds!==0.25 || summary?.mutation_occurred!==false) throw Error('audio_window '+JSON.stringify(summary).slice(0,400));
if(!m || m.peak_dbfs < -30 || m.peak_dbfs > 0 || m.stereo_correlation < 0.95 || m.clipped_frames!==0) throw Error('audio_measurements '+JSON.stringify(m));
const dspReply=await executeDspAnalysis('lab',{source:'recent_master',seconds:0.5,offset_seconds:0.25});
const analysis=JSON.parse(dspReply?.content?.[0]?.text ?? '{}');
const metrics=analysis?.result?.dsp?.metrics;
if(!analysis?.ok || analysis?.result?.audio_content!==undefined || analysis?.result?.dsp?.contract!=='openreaper.dsp_analysis.v1') throw Error('dsp_tool '+JSON.stringify(analysis).slice(0,800));
if(!metrics || Math.abs(metrics.dominant_frequency_hz-440)>30 || metrics.peak_dbfs < -30 || metrics.peak_dbfs > 0 || metrics.stereo_correlation < 0.95 || metrics.clipped_frames!==0) throw Error('dsp_metrics '+JSON.stringify(metrics));
console.log(JSON.stringify({ok:true,duration_seconds:summary.duration_seconds,offset_seconds:summary.offset_seconds,playback_position_seconds:summary.playback_position_seconds,peak_dbfs:m.peak_dbfs,rms_dbfs:m.rms_dbfs,stereo_correlation:m.stereo_correlation,clipped_frames:m.clipped_frames,wav_bytes:Math.floor(audio.data.length*3/4),dsp:{duration_seconds:analysis.result.dsp.duration_seconds,rms_dbfs:metrics.rms_dbfs,peak_dbfs:metrics.peak_dbfs,dominant_frequency_hz:metrics.dominant_frequency_hz,stereo_correlation:metrics.stereo_correlation,clipped_frames:metrics.clipped_frames}}));"""
            captured = sp.run([node, "--input-type=module", "-e", audio_probe], env=env, cwd=repo,
                              check=True, capture_output=True, text=True, timeout=20)
            print("隔离合成音频回环验证通过：" + captured.stdout.strip(), flush=True)
            route = sp.run([root / "route", str(engine.pid)], capture_output=True, text=True, timeout=6)
            require(route.returncode == 0 or (route.returncode == 3 and route.stdout.splitlines() ==
                    ["running=0", "in:", "out:"]), "自动测试设备不符")
            (run / "finish").touch()
            wait_for(run / "clean-exit", [engine, host])
            engine.wait(timeout=30)
            if web:
                identity = json.loads((profile / "Scripts/OpenReaper/studio/dialog/web/.reawebapi/identity.json").read_text())
                windows = profile / "ReaWebAPI/Apps" / identity["appId"] / "WindowState"
                records = [json.loads(file.read_text()) for file in windows.glob("*-0.json")]
                require(any(record.get("entry") == "index.html" and record.get("docked") and record.get("dockId") == 14
                            for record in records), "WebView 未保存右侧停靠位置")
            print("实验副本已正常退出")
            return
        while engine.poll() is None:
            require(host.poll() is None, "Pi 已退出")
            if (run / "blocked").exists():
                raise RuntimeError((run / "blocked").read_text())
            time.sleep(1)
    finally:
        (run / "active").unlink(missing_ok=True)
        if host is not None and host.poll() is None:
            host.terminate()
            host.wait(timeout=10)
        if engine is not None and engine.poll() is None:
            # Only stop the exact REAPER child this Lab started. A failed
            # assertion must not leave its isolated instance running behind.
            engine.terminate()
            try:
                engine.wait(timeout=10)
            except sp.TimeoutExpired:
                engine.kill()
                engine.wait(timeout=10)
        if engine is not None:
            face.unlink(missing_ok=True)
        endpoint.unlink(missing_ok=True)
        for model_file in copied_model_files:
            model_file.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["check", "app", "launch", "cycle"])
    parser.add_argument("--web", action="store_true", help="isolated Studio WebView lab")
    parser.add_argument("--agent-preview", action="store_true",
                        help="isolated packaged Agent with its own persistent settings")
    parser.add_argument("--online", action="store_true",
                        help="launch only: copy private model settings into the isolated Lab and allow template calls")
    args = parser.parse_args()
    require(sys.platform == "darwin", "实验启动器仅适用于 macOS")
    require(not args.online or args.mode == "launch", "--online 仅适用于 launch")
    require(not args.agent_preview or (args.mode in ("launch", "check") and not args.online),
            "测试包只支持独立检查和启动")
    os.umask(0o077)
    node, pi = executable("node"), executable("pi")
    cycle = args.mode == "cycle"
    root = (base.parent / "agent-preview-0.1.2") if args.agent_preview else base / ("lab-cycle" if cycle else "lab")
    if not args.agent_preview:
        root = base / ("lab-web-cycle" if cycle else "lab-web")
    root.mkdir(parents=True, exist_ok=True)
    require(root.resolve() == root and root.stat().st_mode & 0o077 == 0, "请检查独立目录位置与权限")
    with (root / "session.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        ps = sp.check_output(["/bin/ps", "-A", "-o", "args="], text=True)
        require(not any(str(app) in line and str(root / "profile/REAPER.ini") in line
                        for line in ps.splitlines()), "此实验实例仍在运行，保留当前窗口")
        webapi = prepare(root, cycle, preview=args.agent_preview, web=True)
        if args.mode == "app":
            build_launcher(root, webapi, node, pi)
        else:
            session(root, node, pi, args.mode, online=args.online, preview=args.agent_preview, web=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, sp.SubprocessError) as error:
        sys.exit("实验暂停，未关闭其它 REAPER。 " + str(error))
