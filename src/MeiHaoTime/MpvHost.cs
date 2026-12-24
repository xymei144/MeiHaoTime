using System.Runtime.InteropServices;

namespace MeiHaoTime;

public sealed class MpvHost : IDisposable
{
    private IntPtr _dll = IntPtr.Zero;
    private IntPtr _mpv = IntPtr.Zero;
    private readonly object _mpvLock = new();
    private long _playGeneration;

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

    public bool EnsureInitialized(IntPtr hwnd, bool hwdec)
    {
        if (!IsAvailable) return false;
        lock (_mpvLock)
        {
            if (_mpv != IntPtr.Zero)
            {
                _setProp?.Invoke(_mpv, "hwdec", hwdec ? "auto-safe" : "no");
                return true;
            }
            _mpv = _create!();
            if (_mpv == IntPtr.Zero) return false;
            _setOption?.Invoke(_mpv, "wid", hwnd.ToInt64().ToString());
            _setOption?.Invoke(_mpv, "vo", "gpu");
            _setOption?.Invoke(_mpv, "gpu-api", "d3d11");
            _setOption?.Invoke(_mpv, "force-window", "yes");
            _setOption?.Invoke(_mpv, "hwdec", hwdec ? "auto-safe" : "no");
            _setOption?.Invoke(_mpv, "hwdec-codecs", "all");
            _setOption?.Invoke(_mpv, "keep-open", "yes");
            _setOption?.Invoke(_mpv, "ytdl", "no");
            // Fast start + bidirectional cache + instant keyframe seek
            _setOption?.Invoke(_mpv, "cache", "yes");
            _setOption?.Invoke(_mpv, "cache-secs", "60");
            _setOption?.Invoke(_mpv, "demuxer-max-bytes", "128MiB");
            _setOption?.Invoke(_mpv, "demuxer-max-back-bytes", "64MiB");
            _setOption?.Invoke(_mpv, "demuxer-readahead-secs", "30");
            _setOption?.Invoke(_mpv, "hr-seek", "no");
            _setOption?.Invoke(_mpv, "hr-seek-framedrop", "yes");
            _setOption?.Invoke(_mpv, "demuxer-seekable-cache", "yes");
            _setOption?.Invoke(_mpv, "cache-pause-initial", "yes");
            _setOption?.Invoke(_mpv, "cache-pause-wait", "0.5");
            _setOption?.Invoke(_mpv, "video-sync", "audio");
            _setOption?.Invoke(_mpv, "autosync", "30");
            _setOption?.Invoke(_mpv, "framedrop", "vo");
            _setOption?.Invoke(_mpv, "audio-pitch-correction", "yes");
            _setOption?.Invoke(_mpv, "hls-bitrate", "max");
            _setOption?.Invoke(_mpv, "network-timeout", "15");
            _setOption?.Invoke(_mpv, "stream-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_delay_max=2");
            if (_init!(_mpv) < 0)
            {
                _destroy?.Invoke(_mpv);
                _mpv = IntPtr.Zero;
                return false;
            }
            return true;
        }
    }

    public bool Play(IntPtr hwnd, string url, Dictionary<string, string>? headers, bool hwdec, double startSec = 0, bool isLive = false)
    {
        Interlocked.Increment(ref _playGeneration);
        lock (_mpvLock)
        {
            if (!EnsureInitialized(hwnd, hwdec)) return false;

            _setProp?.Invoke(_mpv, "http-header-fields", "");
            _setProp?.Invoke(_mpv, "referrer", "");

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
                _setProp?.Invoke(_mpv, "cache-pause-initial", "no");
                _setProp?.Invoke(_mpv, "cache-pause", "no");
                _setProp?.Invoke(_mpv, "cache-secs", "12");
                _setProp?.Invoke(_mpv, "demuxer-readahead-secs", "8");
                _setProp?.Invoke(_mpv, "hr-seek", "no");
                _setProp?.Invoke(_mpv, "start", "none");
            }
            else
            {
                _setProp?.Invoke(_mpv, "cache-pause-initial", "yes");
                _setProp?.Invoke(_mpv, "cache-pause", "yes");
                _setProp?.Invoke(_mpv, "cache-secs", "60");
                _setProp?.Invoke(_mpv, "demuxer-readahead-secs", "30");
                _setProp?.Invoke(_mpv, "hr-seek", "no");
                _setProp?.Invoke(_mpv, "start", startSec > 2
                    ? startSec.ToString(System.Globalization.CultureInfo.InvariantCulture)
                    : "none");
            }

            _setProp?.Invoke(_mpv, "pause", "no");
            return RunCommandAsync("loadfile", url, "replace") >= 0;
        }
    }

    public void SetPause(bool paused) => SetProp("pause", paused ? "yes" : "no");
    public void Seek(double seconds) => RunCommandAsync("seek", seconds.ToString(System.Globalization.CultureInfo.InvariantCulture), "absolute+keyframes");
    public void SetSpeed(double speed) => SetProp("speed", speed.ToString(System.Globalization.CultureInfo.InvariantCulture));
    public void SetVolume(double vol01) => SetProp("volume", Math.Clamp(vol01 * 100, 0, 100).ToString(System.Globalization.CultureInfo.InvariantCulture));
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
        dropped = int.TryParse(GetProp("drop-frame-count"), out var d) ? d : 0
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
