using System.Runtime.InteropServices;

namespace MeiHaoTime;

public sealed class MpvHost : IDisposable
{
    private IntPtr _dll = IntPtr.Zero;
    private IntPtr _mpv = IntPtr.Zero;
    private readonly object _mpvLock = new();
    private long _playGeneration;
    private bool _currentIsLive;

    public long PlayGeneration => Interlocked.Read(ref _playGeneration);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr MpvCreateDel();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int MpvInitDel(IntPtr ctx);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void MpvDestroyDel(IntPtr ctx);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int MpvCommandDel(IntPtr ctx, IntPtr[] args);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int MpvCommandAsyncDel(IntPtr ctx, ulong replyUserdata, IntPtr[] args);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int MpvSetOptionStringDel(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, [MarshalAs(UnmanagedType.LPUTF8Str)] string data);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int MpvSetPropStringDel(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, [MarshalAs(UnmanagedType.LPUTF8Str)] string data);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr MpvGetPropStringDel(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void MpvFreeDel(IntPtr data);

    private MpvCreateDel? _create;
    private MpvInitDel? _init;
    private MpvDestroyDel? _destroy;
    private MpvCommandDel? _command;
    private MpvCommandAsyncDel? _commandAsync;
    private MpvSetOptionStringDel? _setOption;
    private MpvSetPropStringDel? _setProp;
    private MpvGetPropStringDel? _getProp;
    private MpvFreeDel? _free;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadLibrary(string lpFileName);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Ansi)]
    private static extern IntPtr GetProcAddress(IntPtr hModule, string procName);

    [DllImport("kernel32.dll")]
    private static extern bool FreeLibrary(IntPtr hModule);

    public bool IsAvailable { get; private set; }

    public MpvHost()
    {
        TryLoad();
    }

    private void TryLoad()
    {
        string[] candidates =
        {
            Path.Combine(AppContext.BaseDirectory, "libmpv-2.dll"),
            Path.Combine(AppContext.BaseDirectory, "mpv-2.dll"),
            Path.Combine(AppContext.BaseDirectory, "mpv", "libmpv-2.dll"),
            Path.Combine(AppContext.BaseDirectory, "mpv", "mpv-2.dll")
        };

        foreach (var path in candidates)
        {
            if (!File.Exists(path)) continue;
            _dll = LoadLibrary(path);
            if (_dll != IntPtr.Zero) break;
        }
        if (_dll == IntPtr.Zero) return;

        _create = GetProc<MpvCreateDel>("mpv_create");
        _init = GetProc<MpvInitDel>("mpv_initialize");
        _destroy = GetProc<MpvDestroyDel>("mpv_terminate_destroy");
        _command = GetProc<MpvCommandDel>("mpv_command");
        _commandAsync = GetProc<MpvCommandAsyncDel>("mpv_command_async");
        _setOption = GetProc<MpvSetOptionStringDel>("mpv_set_option_string");
        _setProp = GetProc<MpvSetPropStringDel>("mpv_set_property_string");
        _getProp = GetProc<MpvGetPropStringDel>("mpv_get_property_string");
        _free = GetProc<MpvFreeDel>("mpv_free");

        IsAvailable = _create != null && _init != null && _command != null && _setProp != null && _getProp != null;
    }

    private T? GetProc<T>(string name) where T : Delegate
    {
        var p = GetProcAddress(_dll, name);
        return p == IntPtr.Zero ? null : Marshal.GetDelegateForFunctionPointer<T>(p);
    }

    public bool EnsureInitialized(IntPtr hwnd, bool hwdec, string voMode = "auto", bool preferDedicatedGpu = true)
    {
        if (!IsAvailable) return false;
        lock (_mpvLock)
        {
            if (_mpv != IntPtr.Zero)
            {
                _setProp?.Invoke(_mpv, "hwdec", hwdec ? "auto-safe" : "no");
                return true;
            }

            var gpuInfo = GpuDetector.Detect();
            string adapter = preferDedicatedGpu && !string.IsNullOrEmpty(gpuInfo.NvidiaAdapterName)
                ? gpuInfo.NvidiaAdapterName
                : "";
            string firstVo = string.Equals(voMode, "gpu-next", StringComparison.OrdinalIgnoreCase) ? "gpu-next" : "gpu";

            if (TryCreateAndInit(hwnd, hwdec, firstVo, adapter))
                return true;
            if (!string.IsNullOrEmpty(adapter) && TryCreateAndInit(hwnd, hwdec, firstVo, ""))
                return true;
            if (firstVo != "gpu" && TryCreateAndInit(hwnd, hwdec, "gpu", ""))
                return true;

            return false;
        }
    }

    private bool TryCreateAndInit(IntPtr hwnd, bool hwdec, string vo, string d3d11Adapter)
    {
        _mpv = _create!();
        if (_mpv == IntPtr.Zero) return false;

        _setOption?.Invoke(_mpv, "wid", hwnd.ToInt64().ToString());
        _setOption?.Invoke(_mpv, "vo", vo);
        _setOption?.Invoke(_mpv, "gpu-api", "d3d11");
        _setOption?.Invoke(_mpv, "d3d11-flip", "yes");
        _setOption?.Invoke(_mpv, "d3d11-exclusive-fs", "no");
        _setOption?.Invoke(_mpv, "target-prim", "bt.709");
        _setOption?.Invoke(_mpv, "target-trc", "bt.1886");
        _setOption?.Invoke(_mpv, "target-colorspace-hint", "no");
        _setOption?.Invoke(_mpv, "icc-profile-auto", "no");
        _setOption?.Invoke(_mpv, "tone-mapping", "reinhard");
        _setOption?.Invoke(_mpv, "background-color", "#000000");
        if (!string.IsNullOrWhiteSpace(d3d11Adapter))
            _setOption?.Invoke(_mpv, "d3d11-adapter", d3d11Adapter);
        _setOption?.Invoke(_mpv, "force-window", "yes");
        _setOption?.Invoke(_mpv, "hwdec", hwdec ? "auto-safe" : "no");
        _setOption?.Invoke(_mpv, "hwdec-codecs", "all");
        _setOption?.Invoke(_mpv, "keep-open", "yes");
        _setOption?.Invoke(_mpv, "ytdl", "no");
        // Fast start + bidirectional cache + instant keyframe seek
        _setOption?.Invoke(_mpv, "cache", "yes");
        _setOption?.Invoke(_mpv, "cache-secs", "60");
        _setOption?.Invoke(_mpv, "demuxer-max-bytes", "256MiB");
        _setOption?.Invoke(_mpv, "demuxer-max-back-bytes", "128MiB");
        _setOption?.Invoke(_mpv, "demuxer-readahead-secs", "30");
        _setOption?.Invoke(_mpv, "demuxer-lavf-probesize", "1048576");
        _setOption?.Invoke(_mpv, "demuxer-lavf-analyzeduration", "1.5");
        _setOption?.Invoke(_mpv, "hr-seek", "no");
        _setOption?.Invoke(_mpv, "hr-seek-framedrop", "yes");
        _setOption?.Invoke(_mpv, "demuxer-seekable-cache", "yes");
        _setOption?.Invoke(_mpv, "cache-pause-initial", "yes");
        _setOption?.Invoke(_mpv, "cache-pause-wait", "0.3");
        _setOption?.Invoke(_mpv, "video-sync", "audio");
        _setOption?.Invoke(_mpv, "autosync", "30");
        _setOption?.Invoke(_mpv, "framedrop", "vo");
        _setOption?.Invoke(_mpv, "audio-pitch-correction", "yes");
        _setOption?.Invoke(_mpv, "volume-max", "200");
        _setOption?.Invoke(_mpv, "hls-bitrate", "max");
        _setOption?.Invoke(_mpv, "network-timeout", "15");
        _setOption?.Invoke(_mpv, "stream-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_delay_max=2,http_persistent=1,multiple_requests=1");

        if (_init!(_mpv) < 0)
        {
            _destroy?.Invoke(_mpv);
            _mpv = IntPtr.Zero;
            return false;
        }
        return true;
    }

    public bool Play(IntPtr hwnd, string url, Dictionary<string, string>? headers, bool hwdec, double startSec = 0, bool isLive = false, string voMode = "auto", bool preferDedicatedGpu = true, string? decryptionKey = null, string? audioUrl = null)
    {
        Interlocked.Increment(ref _playGeneration);
        lock (_mpvLock)
        {
            _currentIsLive = isLive;
            if (!EnsureInitialized(hwnd, hwdec, voMode, preferDedicatedGpu)) return false;

            _setProp?.Invoke(_mpv, "http-header-fields", "");
            _setProp?.Invoke(_mpv, "referrer", "");
            _setProp?.Invoke(_mpv, "demuxer-lavf-o", "");
            _setProp?.Invoke(_mpv, "audio-files", "");

            if (headers != null && headers.Count > 0)
            {
                var extra = new List<string>();
                foreach (var kv in headers)
                {
                    if (string.IsNullOrWhiteSpace(kv.Key) || string.IsNullOrWhiteSpace(kv.Value)) continue;
                    if (kv.Key.Equals("User-Agent", StringComparison.OrdinalIgnoreCase))
                    {
                        _setProp?.Invoke(_mpv, "user-agent", kv.Value);
                    }
                    else if (kv.Key.Equals("Referer", StringComparison.OrdinalIgnoreCase))
                    {
                        _setProp?.Invoke(_mpv, "referrer", kv.Value);
                    }
                    else if (!kv.Value.Contains(',') && !kv.Value.Contains('\r') && !kv.Value.Contains('\n'))
                    {
                        extra.Add($"{kv.Key}: {kv.Value}");
                    }
                }
                if (extra.Count > 0)
                    _setProp?.Invoke(_mpv, "http-header-fields", string.Join(",", extra));
            }

            if (isLive)
            {
                _setProp?.Invoke(_mpv, "keep-open", "no");
                _setProp?.Invoke(_mpv, "stream-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_at_eof=1,reconnect_delay_max=2,http_persistent=1");
                _setProp?.Invoke(_mpv, "interpolation", "no");
                _setProp?.Invoke(_mpv, "video-sync", "audio");
                _setProp?.Invoke(_mpv, "audio-delay", "0");
                _setProp?.Invoke(_mpv, "cache-pause-initial", "no");
                _setProp?.Invoke(_mpv, "cache-pause", "no");
                _setProp?.Invoke(_mpv, "cache-secs", "12");
                _setProp?.Invoke(_mpv, "demuxer-readahead-secs", "8");
                _setProp?.Invoke(_mpv, "demuxer-max-bytes", "96MiB");
                _setProp?.Invoke(_mpv, "demuxer-max-back-bytes", "48MiB");
                _setProp?.Invoke(_mpv, "hr-seek", "no");
                _setProp?.Invoke(_mpv, "start", "none");
            }
            else
            {
                _setProp?.Invoke(_mpv, "keep-open", "yes");
                _setProp?.Invoke(_mpv, "stream-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_delay_max=2,http_persistent=1,multiple_requests=1");
                _setProp?.Invoke(_mpv, "cache-pause-initial", "yes");
                _setProp?.Invoke(_mpv, "cache-pause", "yes");
                _setProp?.Invoke(_mpv, "cache-secs", "60");
                _setProp?.Invoke(_mpv, "demuxer-readahead-secs", "30");
                _setProp?.Invoke(_mpv, "demuxer-max-bytes", "256MiB");
                _setProp?.Invoke(_mpv, "demuxer-max-back-bytes", "128MiB");
                _setProp?.Invoke(_mpv, "hr-seek", "yes");
                _setProp?.Invoke(_mpv, "start", startSec > 2
                    ? startSec.ToString(System.Globalization.CultureInfo.InvariantCulture)
                    : "none");
            }

            _setProp?.Invoke(_mpv, "vid", "auto");
            _setProp?.Invoke(_mpv, "aid", "auto");
            _setProp?.Invoke(_mpv, "brightness", "0");
            _setProp?.Invoke(_mpv, "contrast", "0");
            _setProp?.Invoke(_mpv, "saturation", "0");
            _setProp?.Invoke(_mpv, "hls-bitrate", "max");
            _setProp?.Invoke(_mpv, "hwdec", hwdec ? "auto-safe" : "no");
            if (!string.IsNullOrWhiteSpace(decryptionKey))
                _setProp?.Invoke(_mpv, "demuxer-lavf-o", $"decryption_key={decryptionKey.Trim()}");
            if (!string.IsNullOrWhiteSpace(audioUrl))
                _setProp?.Invoke(_mpv, "audio-files", audioUrl.Trim());
            _setProp?.Invoke(_mpv, "pause", "no");
            return RunCommandAsync("loadfile", url, "replace") >= 0;
        }
    }

    public void SetPause(bool paused) => SetProp("pause", paused ? "yes" : "no");
    public void Seek(double seconds, bool exact = false) =>
        RunCommandAsync("seek", seconds.ToString(System.Globalization.CultureInfo.InvariantCulture), exact ? "absolute+exact" : "absolute+keyframes");
    public void SeekRelative(double deltaSec) =>
        RunCommandAsync("seek", deltaSec.ToString(System.Globalization.CultureInfo.InvariantCulture), "relative+exact");
    public void SetSpeed(double speed) => SetProp("speed", speed.ToString(System.Globalization.CultureInfo.InvariantCulture));
    public void SetVolume(double vol01) => SetProp("volume", Math.Clamp(vol01 * 100, 0, 200).ToString(System.Globalization.CultureInfo.InvariantCulture));
    public void SetProp(string name, string value)
    {
        if (_mpv != IntPtr.Zero) _setProp?.Invoke(_mpv, name, value);
    }

    public string? GetProp(string name)
    {
        if (_mpv == IntPtr.Zero || _getProp == null) return null;
        var ptr = _getProp(_mpv, name);
        if (ptr == IntPtr.Zero) return null;
        try { return Marshal.PtrToStringUTF8(ptr); }
        finally { _free?.Invoke(ptr); }
    }

    public void ApplyEnhance(string preset, bool deband, bool rtxHdr, bool interpolation)
    {
        lock (_mpvLock)
        {
            if (_mpv == IntPtr.Zero) return;

            var gpu = GpuDetector.Detect();
            var shaderDir = Path.Combine(AppContext.BaseDirectory, "shaders");

            _setProp?.Invoke(_mpv, "glsl-shaders", "");
            _setProp?.Invoke(_mpv, "vf", "");
            _setProp?.Invoke(_mpv, "scale", "spline36");

            string? shaderFile = preset switch
            {
                "anime_balanced" => Path.Combine(shaderDir, "anime_balanced.glsl"),
                "anime_ultra" => Path.Combine(shaderDir, "anime_ultra.glsl"),
                "cinema_clear" => Path.Combine(shaderDir, "cinema_cas.glsl"),
                _ => null
            };

            if (!string.IsNullOrEmpty(shaderFile) && File.Exists(shaderFile))
            {
                _setProp?.Invoke(_mpv, "glsl-shaders", shaderFile);
                _setProp?.Invoke(_mpv, "scale", preset == "anime_balanced" ? "ewa_lanczos" : "ewa_lanczossharp");
            }
            else if (preset == "rtx_vsr" && gpu.HasNvidiaRtx)
            {
                var vfVal = rtxHdr
                    ? "d3d11vpp=scale=2:scaling-mode=nvidia:nvidia-true-hdr=yes"
                    : "d3d11vpp=scale=2:scaling-mode=nvidia";
                _setProp?.Invoke(_mpv, "vf", vfVal);
            }
            else if (rtxHdr && gpu.HasNvidiaRtx)
            {
                _setProp?.Invoke(_mpv, "vf", "d3d11vpp=nvidia-true-hdr=yes");
            }

            _setProp?.Invoke(_mpv, "deband", deband ? "yes" : "no");
            if (interpolation && !_currentIsLive)
            {
                _setProp?.Invoke(_mpv, "video-sync", "display-resample");
                _setProp?.Invoke(_mpv, "interpolation", "yes");
                _setProp?.Invoke(_mpv, "tscale", "oversample");
            }
            else
            {
                _setProp?.Invoke(_mpv, "interpolation", "no");
                _setProp?.Invoke(_mpv, "video-sync", "audio");
            }
        }
    }

    public void ApplyAudioEnhance(string mode, int boostPct, double baseVol01)
    {
        lock (_mpvLock)
        {
            if (_mpv == IntPtr.Zero) return;
            string af = mode switch
            {
                "loud" => "lavfi=[dynaudnorm=f=150:g=15:p=0.92:m=6]",
                "voice" => "lavfi=[highpass=f=120,equalizer=f=2500:t=q:w=1.2:g=4.5,dynaudnorm=f=150:g=15:p=0.88:m=5]",
                "bass" => "lavfi=[bass=g=5:f=95:w=0.6,treble=g=2:f=6000,dynaudnorm=f=200:g=15:p=0.9]",
                _ => ""
            };
            _setProp?.Invoke(_mpv, "af", af);
            int safeBoost = Math.Clamp(boostPct, 100, 200);
            double vol = Math.Clamp(baseVol01 * safeBoost, 0, 200);
            _setProp?.Invoke(_mpv, "volume", vol.ToString(System.Globalization.CultureInfo.InvariantCulture));
        }
    }

    public object GetState() => new
    {
        available = IsAvailable,
        active = _mpv != IntPtr.Zero,
        paused = GetProp("pause") == "yes",
        timePos = double.TryParse(GetProp("time-pos"), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var tp) ? tp : 0,
        duration = double.TryParse(GetProp("duration"), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var dur) ? dur : 0,
        bufferedEnd = double.TryParse(GetProp("demuxer-cache-time"), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var bt) ? bt : 0,
        width = int.TryParse(GetProp("video-params/w"), out var w) ? w : 0,
        height = int.TryParse(GetProp("video-params/h"), out var h) ? h : 0,
        dropped = int.TryParse(GetProp("drop-frame-count"), out var d) ? d : 0,
        fps = double.TryParse(GetProp("estimated-vf-fps"), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var f) ? Math.Round(f, 1) : 0,
        voCurrent = GetProp("current-vo") ?? "",
        hwdecCurrent = GetProp("hwdec-current") ?? "",
        eofReached = GetProp("eof-reached") == "yes",
        idleActive = GetProp("idle-active") == "yes",
        pausedForCache = GetProp("paused-for-cache") == "yes"
    };

    public object GetTracks()
    {
        var audio = new List<object>();
        var sub = new List<object>();
        var video = new List<object>();
        if (_mpv == IntPtr.Zero) return new { audio, sub, video };
        var count = int.TryParse(GetProp("track-list/count"), out var c) ? c : 0;
        for (int i = 0; i < count; i++)
        {
            var type = GetProp($"track-list/{i}/type") ?? "";
            var id = GetProp($"track-list/{i}/id") ?? "";
            var title = GetProp($"track-list/{i}/title") ?? "";
            var lang = GetProp($"track-list/{i}/lang") ?? "";
            var selected = GetProp($"track-list/{i}/selected") == "yes";
            var label = string.Join(" · ", new[] { title, lang }.Where(s => !string.IsNullOrWhiteSpace(s)));
            if (string.IsNullOrWhiteSpace(label)) label = $"轨道 {id}";
            var item = new { id, type, label, selected };
            if (type == "audio") audio.Add(item);
            else if (type == "sub") sub.Add(item);
            else if (type == "video") video.Add(item);
        }
        return new { audio, sub, video };
    }

    public void SetTrack(string type, string id)
    {
        if (_mpv == IntPtr.Zero) return;
        var prop = type switch
        {
            "audio" => "aid",
            "sub" => "sid",
            "video" => "vid",
            _ => ""
        };
        if (!string.IsNullOrEmpty(prop))
            SetProp(prop, string.IsNullOrWhiteSpace(id) ? "auto" : id);
    }

    public void SetVideoLayout(string fillMode, string aspectOverride, double zoom)
    {
        lock (_mpvLock)
        {
            if (_mpv == IntPtr.Zero) return;
            if (fillMode == "crop" || fillMode == "pan")
            {
                _setProp?.Invoke(_mpv, "keepaspect", "yes");
                _setProp?.Invoke(_mpv, "panscan", "1.0");
            }
            else if (fillMode == "stretch")
            {
                _setProp?.Invoke(_mpv, "panscan", "0.0");
                _setProp?.Invoke(_mpv, "keepaspect", "no");
            }
            else
            {
                _setProp?.Invoke(_mpv, "keepaspect", "yes");
                _setProp?.Invoke(_mpv, "panscan", "0.0");
            }

            var ar = string.IsNullOrWhiteSpace(aspectOverride) || aspectOverride == "auto" ? "-1" : aspectOverride;
            _setProp?.Invoke(_mpv, "video-aspect-override", ar);
            _setProp?.Invoke(_mpv, "video-zoom", Math.Clamp(zoom, -0.6, 1.2).ToString(System.Globalization.CultureInfo.InvariantCulture));
        }
    }

    public void SetVideoEq(int brightness, int contrast, int saturation)
    {
        lock (_mpvLock)
        {
            if (_mpv == IntPtr.Zero) return;
            _setProp?.Invoke(_mpv, "brightness", Math.Clamp(brightness, -50, 50).ToString());
            _setProp?.Invoke(_mpv, "contrast", Math.Clamp(contrast, -50, 50).ToString());
            _setProp?.Invoke(_mpv, "saturation", Math.Clamp(saturation, -50, 50).ToString());
        }
    }

    public bool LoadExternalSub(string filePath)
    {
        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath)) return false;
        lock (_mpvLock)
        {
            if (_mpv == IntPtr.Zero) return false;
            return RunCommandAsync("sub-add", filePath, "select") >= 0;
        }
    }

    public void Stop(long? expectedGeneration = null)
    {
        lock (_mpvLock)
        {
            if (expectedGeneration.HasValue && expectedGeneration.Value != Interlocked.Read(ref _playGeneration))
                return;
            if (_mpv != IntPtr.Zero) RunCommandAsync("stop");
        }
    }

    private int RunCommandAsync(params string[] args)
    {
        if (_mpv == IntPtr.Zero) return -1;
        if (_commandAsync == null) return RunCommand(args);
        var ptrs = new IntPtr[args.Length + 1];
        try
        {
            for (int i = 0; i < args.Length; i++)
                ptrs[i] = Marshal.StringToCoTaskMemUTF8(args[i]);
            ptrs[args.Length] = IntPtr.Zero;
            return _commandAsync(_mpv, 0, ptrs);
        }
        finally
        {
            for (int i = 0; i < args.Length; i++)
                if (ptrs[i] != IntPtr.Zero) Marshal.FreeCoTaskMem(ptrs[i]);
        }
    }

    private int RunCommand(params string[] args)
    {
        if (_mpv == IntPtr.Zero || _command == null) return -1;
        var ptrs = new IntPtr[args.Length + 1];
        try
        {
            for (int i = 0; i < args.Length; i++)
                ptrs[i] = Marshal.StringToCoTaskMemUTF8(args[i]);
            ptrs[args.Length] = IntPtr.Zero;
            return _command(_mpv, ptrs);
        }
        finally
        {
            for (int i = 0; i < args.Length; i++)
                if (ptrs[i] != IntPtr.Zero) Marshal.FreeCoTaskMem(ptrs[i]);
        }
    }

    public void Dispose()
    {
        lock (_mpvLock)
        {
            if (_mpv != IntPtr.Zero)
            {
                _destroy?.Invoke(_mpv);
                _mpv = IntPtr.Zero;
            }
            if (_dll != IntPtr.Zero)
            {
                FreeLibrary(_dll);
                _dll = IntPtr.Zero;
            }
        }
    }
}
