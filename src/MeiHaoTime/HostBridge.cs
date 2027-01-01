using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MeiHaoTime;

public sealed class HostBridge : IDisposable
{
    private readonly Form _form;
    private readonly WebView2 _webView;
    private readonly StoragePaths _paths;
    private readonly LocalMediaProxy _proxy;
    private readonly ProxyCoreManager _proxyCore;
    private readonly MpvHost _mpv;
    private readonly Panel _mpvPanel;
    private readonly HttpClient _http;
    private readonly HttpClient _downloadHttp;
    private MpvOverlayWindow? _mpvOverlay;
    private readonly MpvKeyMessageFilter _keyFilter;
    private readonly ConcurrentDictionary<string, byte[]> _binaryBuffers = new();
    private readonly ConcurrentDictionary<string, DownloadEntry> _downloads = new();
    private readonly SemaphoreSlim _downloadQueueSem = new(3, 3);
    private readonly ConcurrentDictionary<string, Form> _browserSessions = new();
    private readonly ConcurrentDictionary<string, bool> _proxyDomains = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, bool> _chromeHttpDomains = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, ChromeHttpWorker> _chromeWorkers = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, List<(string Name, string Value)>> _chromePendingHeaders = new();
    private readonly ConcurrentDictionary<string, TaskCompletionSource<JsonElement>> _chromePendingTcs = new();
    private readonly SemaphoreSlim _wvEnvLock = new(1, 1);
    private readonly ConcurrentDictionary<string, string> _cfCookies = new(StringComparer.OrdinalIgnoreCase);

    private void LogChromeHttp(string msg)
    {
#if DEBUG
        try
        {
            var logPath = Path.Combine(_paths.DataRoot, "chrome_http.log");
            File.AppendAllText(logPath, $"[{DateTime.Now:HH:mm:ss.fff}] {msg}{Environment.NewLine}");
        }
        catch { }
#endif
    }
    private readonly ConcurrentDictionary<string, Task<string?>> _cfInflight = new(StringComparer.OrdinalIgnoreCase);
    private string? _detectedProxy;
    private DateTime _proxyCheckedAt = DateTime.MinValue;
    private CancellationTokenSource? _updateCts;
    private string? _stagedUpdateDir;
    private string? _stagedUpdateVersion;

    private sealed class HiddenToolForm : Form
    {
        protected override bool ShowWithoutActivation => true;
        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x00000080 | 0x08000000; // WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
                return cp;
            }
        }
    }

    private static void ConfigurePopupWebView(CoreWebView2 core)
    {
#if !DEBUG
        core.Settings.AreDevToolsEnabled = false;
#endif
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
    }

    private static string MergeCookies(string? existing, IEnumerable<string> setCookieHeaders)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var order = new List<string>();
        void AddPair(string name, string val)
        {
            if (string.IsNullOrWhiteSpace(name)) return;
            if (!map.ContainsKey(name)) order.Add(name);
            map[name] = val;
        }
        if (!string.IsNullOrWhiteSpace(existing))
        {
            foreach (var part in existing.Split(';'))
            {
                var p = part.Trim();
                var eq = p.IndexOf('=');
                if (eq > 0) AddPair(p[..eq].Trim(), p[(eq + 1)..].Trim());
            }
        }
        foreach (var raw in setCookieHeaders)
        {
            if (string.IsNullOrWhiteSpace(raw)) continue;
            var semi = raw.IndexOf(';');
            var first = (semi >= 0 ? raw[..semi] : raw).Trim();
            var eq = first.IndexOf('=');
            if (eq > 0) AddPair(first[..eq].Trim(), first[(eq + 1)..].Trim());
        }
        return string.Join("; ", order.Where(k => map.ContainsKey(k)).Select(k => $"{k}={map[k]}"));
    }

    private void ShowModalBrowserWindow(Form win)
    {
        if (_form.TopMost) win.TopMost = true;
        win.Show(_form);
        win.BringToFront();
        win.Activate();
    }

    private sealed class DownloadEntry
    {
        public string Id { get; init; } = "";
        public string Title { get; init; } = "";
        public string SeriesTitle { get; init; } = "";
        public string EpisodeTitle { get; init; } = "";
        public string Url { get; init; } = "";
        public string? Manifest { get; init; }
        public string? BaseUrl { get; init; }
        public string FilePath { get; init; } = "";
        public string Poster { get; init; } = "";
        public Dictionary<string, string>? Headers { get; init; }
        public string Status { get; set; } = "queued";
        public long ReceivedBytes { get; set; }
        public long TotalBytes { get; set; }
        public long SpeedBytesPerSec { get; set; }
        public int TotalSegments { get; set; }
        public int DoneSegments { get; set; }
        public long CreatedAtMs { get; init; } = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        public string? Error { get; set; }
        public CancellationTokenSource Cts { get; set; } = new();
    }

    private const int WM_NCLBUTTONDOWN = 0x00A1;

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    private bool StartWindowDrag()
    {
        ReleaseCapture();
        SendMessage(_form.Handle, WM_NCLBUTTONDOWN, (IntPtr)2, IntPtr.Zero);
        return true;
    }

    private bool StartWindowResize(string dir)
    {
        if (_form.WindowState != FormWindowState.Normal) return false;
        int ht = dir switch
        {
            "left" => 10,
            "right" => 11,
            "top" => 12,
            "top-left" => 13,
            "top-right" => 14,
            "bottom" => 15,
            "bottom-left" => 16,
            "bottom-right" => 17,
            _ => 0
        };
        if (ht == 0) return false;
        ReleaseCapture();
        SendMessage(_form.Handle, WM_NCLBUTTONDOWN, (IntPtr)ht, IntPtr.Zero);
        return true;
    }

    public HostBridge(Form form, WebView2 webView, StoragePaths paths, LocalMediaProxy proxy, MpvHost mpv, Panel mpvPanel, ProxyCoreManager proxyCore)
    {
        _form = form;
        _webView = webView;
        _paths = paths;
        _proxy = proxy;
        _proxyCore = proxyCore;
        _mpv = mpv;
        _mpvPanel = mpvPanel;

        var handler = new HttpClientHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            AllowAutoRedirect = true,
            UseCookies = false,
            ServerCertificateCustomValidationCallback = (_, _, _, _) => true
        };
        _http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(30) };
        var dlHandler = new HttpClientHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            AllowAutoRedirect = true,
            UseCookies = false,
            ServerCertificateCustomValidationCallback = (_, _, _, _) => true
        };
        _downloadHttp = new HttpClient(dlHandler) { Timeout = Timeout.InfiniteTimeSpan };
        _form.Move += (_, _) => SyncMpvOverlay();
        _form.SizeChanged += (_, _) => SyncMpvOverlay();
        _form.VisibleChanged += (_, _) => SyncMpvOverlay();
        _mpvPanel.LocationChanged += (_, _) => SyncMpvOverlay();
        _mpvPanel.SizeChanged += (_, _) => SyncMpvOverlay();
        _mpvPanel.VisibleChanged += (_, _) => SyncMpvOverlay();
        _keyFilter = new MpvKeyMessageFilter(this);
        Application.AddMessageFilter(_keyFilter);
        LoadSpaceCookies();
    }

    private sealed class MpvKeyMessageFilter(HostBridge owner) : IMessageFilter
    {
        private Point _lastMouseScreenPt = Point.Empty;

        public bool PreFilterMessage(ref Message m)
        {
            if (!owner._mpvPanel.Visible || owner._mpvOverlay == null || !owner._mpvOverlay.IsVisible)
                return false;

            if (m.Msg == 0x0200) // WM_MOUSEMOVE
            {
                var pt = Cursor.Position;
                if (Math.Abs(pt.X - _lastMouseScreenPt.X) > 2 || Math.Abs(pt.Y - _lastMouseScreenPt.Y) > 2)
                {
                    _lastMouseScreenPt = pt;
                    owner._mpvOverlay.BumpHud();
                }
                return false;
            }
            if (m.Msg == 0x0201) // WM_LBUTTONDOWN
            {
                owner._mpvOverlay.BumpHud();
                return false;
            }
            if (m.Msg != 0x0100 && m.Msg != 0x0101) return false;
            int vk = (int)m.WParam;
            bool isRepeat = (m.LParam.ToInt64() & (1L << 30)) != 0;
            return owner._mpvOverlay.HandleWin32Key(m.Msg, vk, isRepeat);
        }
    }

    public async void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string? raw = null;
        try
        {
            raw = e.TryGetWebMessageAsString();
            if (string.IsNullOrWhiteSpace(raw)) return;

            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            var id = root.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
            var action = root.TryGetProperty("action", out var actEl) ? actEl.GetString() ?? "" : "";
            var payload = root.TryGetProperty("payload", out var payEl) ? payEl : default;

            object? result = await DispatchAsync(action, payload).ConfigureAwait(false);
            if (!string.IsNullOrEmpty(id))
                SendResponse(id, true, result, null);
        }
        catch (Exception ex)
        {
            try
            {
                if (!string.IsNullOrEmpty(raw))
                {
                    using var doc = JsonDocument.Parse(raw);
                    if (doc.RootElement.TryGetProperty("id", out var idEl))
                    {
                        var id = idEl.GetString();
                        if (!string.IsNullOrEmpty(id))
                            SendResponse(id, false, null, ex.Message);
                    }
                }
            }
            catch { }
        }
    }

    private void SendResponse(string id, bool ok, object? data, string? error)
    {
        var msg = JsonSerializer.Serialize(new { id, ok, data, error });
        PostJsonToWeb(msg);
    }

    public void SendEvent(string eventName, object? data)
    {
        var msg = JsonSerializer.Serialize(new { @event = eventName, data });
        PostJsonToWeb(msg);
    }

    private void PostJsonToWeb(string json)
    {
        if (_form.IsDisposed) return;
        _form.BeginInvoke(() =>
        {
            try { _webView.CoreWebView2?.PostWebMessageAsJson(json); } catch { }
        });
    }

    private async Task<object?> DispatchAsync(string action, JsonElement payload)
    {
        return action switch
        {
            // Window controls
            "window.minimize" => OnUi(() => { _form.WindowState = FormWindowState.Minimized; return true; }),
            "window.maximize" => OnUi(() =>
            {
                if (_form is MainForm mf)
                {
                    bool maximized = mf.ToggleMaximizeOrRestore();
                    _mpvOverlay?.SetMiniPipMode(mf.IsMiniPip);
                    SyncMpvOverlay();
                    _mpvOverlay?.EnsureOnTopAndWake();
                    _form.BeginInvoke(() =>
                    {
                        SyncMpvOverlay();
                        _mpvOverlay?.EnsureOnTopAndWake();
                    });
                    SendEvent("window.stateChanged", new
                    {
                        maximized,
                        fullscreen = mf.IsFullscreen,
                        topMost = mf.IsMiniPip
                    });
                    return maximized;
                }
                _form.WindowState = _form.WindowState == FormWindowState.Maximized
                    ? FormWindowState.Normal
                    : FormWindowState.Maximized;
                return _form.WindowState == FormWindowState.Maximized;
            }),
            "window.close" => OnUi(() => { _form.Close(); return true; }),
            "window.hideToTray" => OnUi(() => { (_form as MainForm)?.HideToTray(); return true; }),
            "window.forceExit" => OnUi(() => { (_form as MainForm)?.ForceExit(); return true; }),
            "window.startDrag" => OnUi(() => StartWindowDrag()),
            "window.startResize" => OnUi(() => StartWindowResize(payload.TryGetProperty("dir", out var dEl) ? (dEl.GetString() ?? "") : "")),
            "window.fullscreen" => OnUi(() => ToggleFullscreen(payload)),
            "window.setTopMost" => OnUi(() =>
            {
                bool on = payload.TryGetProperty("topMost", out var tm) && tm.GetBoolean();
                bool res = (_form as MainForm)?.SetMiniPip(on) ?? false;
                _mpvOverlay?.SetMiniPipMode(res);
                SyncMpvOverlay();
                SendEvent("window.stateChanged", new
                {
                    maximized = _form.WindowState == FormWindowState.Maximized,
                    fullscreen = (_form as MainForm)?.IsFullscreen ?? false,
                    topMost = res
                });
                return res;
            }),
            "window.getState" => OnUi(() =>
            {
                var wa = Screen.FromControl(_form)?.WorkingArea ?? new Rectangle(0, 0, 1920, 1080);
                return new
                {
                    maximized = _form.WindowState == FormWindowState.Maximized,
                    fullscreen = (_form as MainForm)?.IsFullscreen ?? false,
                    topMost = _form.TopMost,
                    width = _form.Width,
                    height = _form.Height,
                    screenWidth = wa.Width,
                    screenHeight = wa.Height,
                    mpvAvailable = _mpv.IsAvailable,
                    proxyBaseUrl = _proxy.BaseUrl,
                    space = _paths.ActiveSpace,
                    dataDir = _paths.GetSpaceDir(),
                    downloadDir = _paths.GetDownloadsDir()
                };
            }),
            "window.setDefaultSize" => OnUi(() =>
            {
                var mode = payload.TryGetProperty("mode", out var mEl) ? (mEl.GetString() ?? "auto") : "auto";
                int w = payload.TryGetProperty("width", out var wEl) ? wEl.GetInt32() : 1440;
                int h = payload.TryGetProperty("height", out var hEl) ? hEl.GetInt32() : 860;
                bool applyNow = !payload.TryGetProperty("applyNow", out var aEl) || aEl.GetBoolean();
                return (_form as MainForm)?.ApplyDefaultWindowSize(mode, w, h, applyNow) ?? (object)false;
            }),

            // MPV native engine (non-UI libmpv calls run off the WinForms UI thread)
            "mpv.available" => _mpv.IsAvailable,
            "mpv.play" => await MpvPlayAsync(payload).ConfigureAwait(false),
            "mpv.pause" => MpvPauseOffUi(payload),
            "mpv.seek" => MpvSeekOffUi(payload),
            "mpv.setProp" => MpvSetPropOffUi(payload),
            "mpv.getState" => _mpv.GetState(),
            "mpv.getTracks" => _mpv.GetTracks(),
            "mpv.setTrack" => MpvSetTrackOffUi(payload),
            "mpv.setBounds" => OnUi(() => MpvSetBounds(payload)),
            "mpv.setVisible" => OnUi(() => MpvSetVisible(payload)),
            "mpv.updateOverlay" => OnUi(() => { _mpvOverlay?.UpdateState(payload); return true; }),
            "mpv.updateDrawer" => OnUi(() =>
            {
                _mpvOverlay?.UpdateDrawer(payload, false);
                return true;
            }),
            "mpv.updateSwitchSources" => OnUi(() => { _mpvOverlay?.UpdateSwitchSources(payload); return true; }),
            "mpv.setEnhance" => MpvSetEnhance(payload),
            "mpv.setAudioEnhance" => MpvSetAudioEnhance(payload),
            "mpv.setVideoLayout" => MpvSetVideoLayout(payload),
            "mpv.setVideoEq" => MpvSetVideoEq(payload),
            "mpv.loadSub" => _mpv.LoadExternalSub(payload.TryGetProperty("path", out var lsubP) ? (lsubP.GetString() ?? "") : ""),
            "mpv.getGpuInfo" => GetGpuInfoJson(),
            "mpv.osd" => OnUi(() => { _mpvOverlay?.ShowOsd(payload.TryGetProperty("text", out var t) ? (t.GetString() ?? "") : ""); return true; }),
            "mpv.danmakuEmit" => OnUi(() => { _mpvOverlay?.EmitDanmakuBatch(payload); return true; }),
            "mpv.danmakuClear" => OnUi(() => { _mpvOverlay?.ClearDanmaku(); return true; }),
            "mpv.stop" => MpvStopOffUi(),

            // Lossless Scaling (external frame-gen integration)
            "ls.detect" => LosslessScalingService.Detect(payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("path", out var ldp) ? ldp.GetString() : null),
            "ls.pickPath" => OnUi(() => PickLosslessScalingExe()),
            "ls.toggle" => await LosslessScalingService.ToggleAsync(
                _form,
                payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("path", out var ltp) ? ltp.GetString() : null,
                payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("hotkey", out var lth) ? lth.GetString() : "Ctrl+Alt+S",
                payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("enable", out var lte) && lte.GetBoolean()
            ).ConfigureAwait(false),
            "ls.stop" => MpvStopLosslessScaling(),

            // Cache management
            "cache.getUsage" => CacheGetUsage(),
            "cache.clear" => await CacheClearAsync(payload).ConfigureAwait(false),

            // HTTP
            "http.request" => await HandleHttpRequestAsync(payload).ConfigureAwait(false),

            // Binary native host capability
            "binary.fromBase64" => BinaryFromBase64(payload),
            "binary.toBase64" => BinaryToBase64(payload),
            "binary.size" => BinarySize(payload),
            "binary.read" => BinaryRead(payload),
            "binary.write" => BinaryWrite(payload),
            "binary.patch" => BinaryPatch(payload),
            "binary.concat" => BinaryConcat(payload),
            "binary.free" => BinaryFree(payload),

            // Crypto native host capability
            "crypto.hash" => CryptoHash(payload),
            "crypto.hmac" => CryptoHmac(payload),
            "crypto.aes" => CryptoAes(payload),
            "crypto.decryptScript" => DecryptScript(payload),

            // Storage & Space
            "storage.get" => StorageGet(payload),
            "storage.getFromSpace" => StorageGet(payload),
            "storage.set" => StorageSet(payload),
            "storage.remove" => StorageRemove(payload),
            "storage.switchSpace" => StorageSwitchSpace(payload),
            "storage.getPaths" => new
            {
                space = _paths.ActiveSpace,
                dataDir = _paths.GetSpaceDir(),
                downloadDir = _paths.GetDownloadsDir()
            },
            "storage.setDownloadDir" => StorageSetDownloadDir(payload),
            "storage.exportBackup" => StorageExportBackup(),
            "storage.importBackup" => StorageImportBackup(payload),

            // Dialogs
            "dialog.openFile" => OnUi(() => DialogOpenFile(payload)),
            "dialog.selectFolder" => OnUi(() => DialogSelectFolder()),
            "dialog.saveFile" => OnUi(() => DialogSaveFile(payload)),

            // Downloads
            "downloads.start" => StartDownload(payload),
            "downloads.list" => ListDownloads(),
            "downloads.pause" => PauseDownload(payload),
            "downloads.resume" => ResumeDownload(payload),
            "downloads.cancel" => CancelDownload(payload),
            "downloads.remove" => RemoveDownload(payload),
            "downloads.clearCompleted" => ClearCompletedDownloads(),
            "downloads.scanLocal" => ScanLocalDownloads(),
            "downloads.openFolder" => OpenDownloadFolder(),

            // Browser session & Media sniffer
            "browser.run" => await HandleBrowserRunAsync(payload).ConfigureAwait(false),
            "browser.loginWeb" => await HandleInteractiveLoginAsync(payload).ConfigureAwait(false),
            "browserSession.open" => OnUi(() => OpenBrowserSession(payload)),
            "browserSession.close" => OnUi(() => CloseBrowserSession(payload)),
            "webCinema.open" => await HandleWebCinemaOpenAsync(payload).ConfigureAwait(false),
            "webView.attach" => await HandleWebViewAttachAsync(payload).ConfigureAwait(false),
            "webView.resize" => OnUi(() => ((MainForm)_form).ResizeWebSource(ParseRect(payload))),
            "webView.hide" => OnUi(() => ((MainForm)_form).HideWebSource(payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("stopMedia", out var sm) && sm.ValueKind == JsonValueKind.True)),
            "webView.goBack" => OnUi(() => ((MainForm)_form).WebSourceGoBack()),
            "webView.goForward" => OnUi(() => ((MainForm)_form).WebSourceGoForward()),
            "webView.reload" => OnUi(() => ((MainForm)_form).WebSourceReload()),

            // System & Updater
            "system.openExternal" => OpenExternal(payload),
            "system.openExternalPlayer" => OpenExternal(payload),
            "app.checkUpdate" => await CheckAppUpdateAsync(payload).ConfigureAwait(false),
            "app.downloadUpdate" => await DownloadAppUpdateAsync(payload).ConfigureAwait(false),
            "app.cancelUpdate" => CancelAppUpdate(),
            "app.installUpdate" => await InstallStagedUpdateAsync().ConfigureAwait(false),
            "app.applyUpdate" => await DownloadAppUpdateAsync(payload).ConfigureAwait(false),

            // Sidecar Proxy Core
            "proxy.status" => _proxyCore.GetStatus(),
            "proxy.downloadCore" => await _proxyCore.DownloadCoreAsync(
                payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("proxyUrl", out var pduEl) && pduEl.ValueKind == JsonValueKind.String ? pduEl.GetString() : null,
                CancellationToken.None).ConfigureAwait(false),
            "proxy.importCore" => OnUi(() =>
            {
                using var dlg = new OpenFileDialog { Title = "选择 sing-box 内核文件", Filter = "sing-box.exe|sing-box.exe|可执行文件 (*.exe)|*.exe" };
                if (dlg.ShowDialog(_form) != DialogResult.OK) return (object)new { cancelled = true };
                _proxyCore.ImportLocalCore(dlg.FileName);
                return _proxyCore.GetStatus();
            }),
            "proxy.start" => await _proxyCore.StartAsync(
                payload.GetProperty("configJson").GetString() ?? "{}",
                payload.TryGetProperty("port", out var pPortEl) && pPortEl.TryGetInt32(out var pPort) ? pPort : 17890,
                payload.TryGetProperty("mode", out var pModeEl) ? pModeEl.GetString() ?? "smart" : "smart").ConfigureAwait(false),
            "proxy.stop" => ((Func<object>)(() => { _proxyCore.Stop(); return _proxyCore.GetStatus(); }))(),
            "proxy.testTcp" => await HandleProxyTestTcpAsync(payload).ConfigureAwait(false),
            _ => throw new NotSupportedException($"Unknown bridge action: {action}")
        };
    }

    private bool ToggleFullscreen(JsonElement payload)
    {
        if (_form is not MainForm mf) return false;
        bool result = payload.ValueKind == JsonValueKind.Object &&
                      payload.TryGetProperty("enable", out var enEl) &&
                      (enEl.ValueKind == JsonValueKind.True || enEl.ValueKind == JsonValueKind.False)
            ? mf.SetFullscreen(enEl.GetBoolean())
            : mf.ToggleFullscreen();
        SendEvent("window.state", new { fullscreen = result });
        return result;
    }

    private T OnUi<T>(Func<T> fn)
    {
        if (!_form.InvokeRequired) return fn();
        return (T)_form.Invoke(fn)!;
    }

    private static Rectangle ParseRect(JsonElement p)
    {
        if (p.ValueKind != JsonValueKind.Object || !p.TryGetProperty("rect", out var r)) return new Rectangle(0, 108, 1200, 700);
        int x = r.TryGetProperty("x", out var xEl) && xEl.TryGetInt32(out var xv) ? xv : 0;
        int y = r.TryGetProperty("y", out var yEl) && yEl.TryGetInt32(out var yv) ? yv : 108;
        int w = r.TryGetProperty("width", out var wEl) && wEl.TryGetInt32(out var wv) ? Math.Max(100, wv) : 1200;
        int h = r.TryGetProperty("height", out var hEl) && hEl.TryGetInt32(out var hv) ? Math.Max(100, hv) : 700;
        return new Rectangle(x, y, w, h);
    }

    private async Task<object> HandleWebViewAttachAsync(JsonElement p)
    {
        var url = p.TryGetProperty("url", out var uEl) ? (uEl.GetString() ?? "") : "";
        var proxyUrl = p.TryGetProperty("proxyUrl", out var pxEl) && pxEl.ValueKind == JsonValueKind.String ? pxEl.GetString() : null;
        var rect = ParseRect(p);
        return await ((MainForm)_form).AttachWebSourceAsync(url, rect, proxyUrl, SendEvent).ConfigureAwait(false);
    }

    private async Task<object> HandleBrowserRunAsync(JsonElement p)
    {
        var url = p.TryGetProperty("url", out var uEl) ? (uEl.GetString() ?? "") : "";
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException("MHT_BROWSER:" + JsonSerializer.Serialize(new { code = "INVALID_RESPONSE", message = "无效的网页地址" }));
        }

        var host = uri.Host;
        var interactive = p.TryGetProperty("interactive", out var intEl) && intEl.ValueKind == JsonValueKind.True;
        var winTitle = p.TryGetProperty("title", out var wtEl) && wtEl.ValueKind == JsonValueKind.String ? wtEl.GetString() : null;
        var timeoutMs = p.TryGetProperty("timeoutMs", out var tEl) && tEl.TryGetInt32(out var tm)
            ? Math.Clamp(tm, 5000, 120000)
            : (p.TryGetProperty("timeoutSec", out var tsEl) && tsEl.TryGetInt32(out var ts)
                ? Math.Clamp(ts * 1000, 5000, 120000)
                : (interactive ? 90000 : 12000));
        var returnHtml = p.TryGetProperty("returnHtml", out var rhEl) && rhEl.ValueKind == JsonValueKind.True;
        var sniffMedia = p.TryGetProperty("sniffMedia", out var smEl) && smEl.ValueKind == JsonValueKind.True;
        var customUa = p.TryGetProperty("userAgent", out var uaEl) && uaEl.ValueKind == JsonValueKind.String ? uaEl.GetString() : null;
        var successExpr = p.TryGetProperty("success", out var sEl) && sEl.TryGetProperty("expression", out var seEl) ? seEl.GetString() : null;
        var failureExpr = p.TryGetProperty("failure", out var fEl) && fEl.TryGetProperty("expression", out var feEl) ? feEl.GetString() : null;
        var extractExpr = p.TryGetProperty("result", out var rEl) && rEl.TryGetProperty("expression", out var reEl) ? reEl.GetString()
            : (p.TryGetProperty("extract", out var eEl) && eEl.TryGetProperty("expression", out var eeEl) ? eeEl.GetString() : null);

        var explicitProxy = p.TryGetProperty("proxyUrl", out var pxEl) && pxEl.ValueKind == JsonValueKind.String ? pxEl.GetString() : null;
        string? proxyUrl = string.Equals(explicitProxy, "__DIRECT__", StringComparison.OrdinalIgnoreCase)
            ? null
            : (!string.IsNullOrWhiteSpace(explicitProxy)
                ? explicitProxy
                : (!string.IsNullOrEmpty(host) && _proxyDomains.ContainsKey(host) ? await DetectLocalProxyAsync().ConfigureAwait(false) : null));

        var sniffTcs = new TaskCompletionSource<(string MediaUrl, Dictionary<string, string> Headers)?>(TaskCreationOptions.RunContinuationsAsynchronously);
        string? lastReqReferer = url;
        string? lastReqUa = customUa;

        Form? hiddenForm = null;
        try
        {
            WebView2? wv = null;
            bool navDone = false;
            var initTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

            var solverDir = Path.Combine(_paths.WebViewUserData, "cf_solver_" + Guid.NewGuid().ToString("N")[..8]);
            await _wvEnvLock.WaitAsync().ConfigureAwait(false);
            try
            {
                await OnUiAsync(async () =>
                {
                    if (interactive)
                    {
                        hiddenForm = new Form
                        {
                            Text = string.IsNullOrWhiteSpace(winTitle) ? "请完成网页验证或点击播放（捕获视频后自动关闭）" : winTitle,
                            Width = 1040,
                            Height = 720,
                            StartPosition = FormStartPosition.CenterParent,
                            BackColor = Color.FromArgb(14, 16, 21)
                        };
                    }
                    else
                    {
                        hiddenForm = new HiddenToolForm
                        {
                            ShowInTaskbar = false,
                            Opacity = 0.01,
                            FormBorderStyle = FormBorderStyle.None,
                            StartPosition = FormStartPosition.Manual,
                            Location = new Point(0, 0),
                            Size = new Size(960, 600)
                        };
                    }
                    wv = new WebView2 { Dock = DockStyle.Fill };
                    hiddenForm.Controls.Add(wv);
                    hiddenForm.Show();

                    Directory.CreateDirectory(solverDir);
                    const string antiThrottle = "--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disk-cache-size=16777216 --media-cache-size=8388608";
                    var solverArgs = string.IsNullOrWhiteSpace(proxyUrl)
                        ? antiThrottle
                        : $"--proxy-server={proxyUrl} {antiThrottle}";
                    var opts = new CoreWebView2EnvironmentOptions(solverArgs);
                    var env = await CoreWebView2Environment.CreateAsync(null, solverDir, opts);
                    await wv.EnsureCoreWebView2Async(env);
                    if (!interactive) ConfigurePopupWebView(wv.CoreWebView2);
                    if (!string.IsNullOrWhiteSpace(customUa))
                        wv.CoreWebView2.Settings.UserAgent = customUa;
                    if (!string.IsNullOrEmpty(host) && _cfCookies.TryGetValue(host, out var savedCookieStr) && !string.IsNullOrWhiteSpace(savedCookieStr))
                    {
                        foreach (var pair in savedCookieStr.Split(';', StringSplitOptions.RemoveEmptyEntries))
                        {
                            var eq = pair.IndexOf('=');
                            if (eq <= 0) continue;
                            var ckName = pair[..eq].Trim();
                            var ckVal = pair[(eq + 1)..].Trim();
                            if (!string.IsNullOrEmpty(ckName))
                            {
                                try
                                {
                                    var ck = wv.CoreWebView2.CookieManager.CreateCookie(ckName, ckVal, host, "/");
                                    wv.CoreWebView2.CookieManager.AddOrUpdateCookie(ck);
                                }
                                catch { }
                            }
                        }
                    }
                    if (sniffMedia)
                    {
                        wv.CoreWebView2.AddWebResourceRequestedFilter("*", Microsoft.Web.WebView2.Core.CoreWebView2WebResourceContext.All);
                        wv.CoreWebView2.WebResourceRequested += (_, reqArgs) =>
                        {
                            try
                            {
                                var reqUrl = reqArgs.Request.Uri ?? "";
                                if (string.IsNullOrWhiteSpace(reqUrl) || reqUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return;
                                var hRef = reqArgs.Request.Headers.Contains("Referer") ? reqArgs.Request.Headers.GetHeader("Referer") : null;
                                var hUa = reqArgs.Request.Headers.Contains("User-Agent") ? reqArgs.Request.Headers.GetHeader("User-Agent") : null;
                                if (!string.IsNullOrWhiteSpace(hRef)) lastReqReferer = hRef;
                                if (!string.IsNullOrWhiteSpace(hUa)) lastReqUa = hUa;
                                if (IsPlayableMediaUrl(reqUrl))
                                {
                                    var hdrs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                                    hdrs["Referer"] = !string.IsNullOrWhiteSpace(hRef) ? hRef : url;
                                    if (!string.IsNullOrWhiteSpace(hUa)) hdrs["User-Agent"] = hUa;
                                    sniffTcs.TrySetResult((reqUrl, hdrs));
                                }
                            }
                            catch { }
                        };
                        wv.CoreWebView2.WebResourceResponseReceived += (_, respArgs) =>
                        {
                            try
                            {
                                var rUrl = respArgs.Request.Uri ?? "";
                                if (string.IsNullOrWhiteSpace(rUrl) || rUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return;
                                var ctype = respArgs.Response.Headers.Contains("Content-Type") ? respArgs.Response.Headers.GetHeader("Content-Type") : "";
                                var hasRange = respArgs.Response.Headers.Contains("Content-Range");
                                long.TryParse(respArgs.Response.Headers.Contains("Content-Length") ? respArgs.Response.Headers.GetHeader("Content-Length") : "0", out var clen);
                                bool isOctetStream = (ctype.Contains("octet-stream", StringComparison.OrdinalIgnoreCase))
                                    && (hasRange || clen >= 500_000)
                                    && !System.Text.RegularExpressions.Regex.IsMatch(rUrl.Split('?')[0], @"\.(js|css|woff2?|png|jpe?g|webp|svg|wasm)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                                bool isMediaMime = ctype.Contains("mpegurl", StringComparison.OrdinalIgnoreCase)
                                    || ctype.Contains("dash+xml", StringComparison.OrdinalIgnoreCase)
                                    || ctype.StartsWith("video/", StringComparison.OrdinalIgnoreCase)
                                    || isOctetStream;
                                if ((isMediaMime || IsPlayableMediaUrl(rUrl)) && !rUrl.EndsWith(".ts", StringComparison.OrdinalIgnoreCase))
                                {
                                    var hdrs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                                    hdrs["Referer"] = !string.IsNullOrWhiteSpace(lastReqReferer) ? lastReqReferer : url;
                                    if (!string.IsNullOrWhiteSpace(lastReqUa)) hdrs["User-Agent"] = lastReqUa;
                                    sniffTcs.TrySetResult((rUrl, hdrs));
                                }
                            }
                            catch { }
                        };
                    }
                    wv.CoreWebView2.NavigationCompleted += (_, _) => { navDone = true; };
                    wv.Source = uri;
                    initTcs.TrySetResult(true);
                    return true;
                }).ConfigureAwait(false);
            }
            finally
            {
                _wvEnvLock.Release();
            }

            await initTcs.Task.ConfigureAwait(false);

            // Wait up to 6s for initial navigation
            for (int i = 0; i < 18 && !navDone; i++)
                await Task.Delay(330).ConfigureAwait(false);

            if (!navDone && string.IsNullOrWhiteSpace(proxyUrl))
            {
                var detected = await DetectLocalProxyAsync().ConfigureAwait(false);
                if (!string.IsNullOrWhiteSpace(detected) && !string.IsNullOrEmpty(host))
                {
                    _proxyDomains[host] = true;
                }
            }

            // Execute optional steps
            if (p.TryGetProperty("steps", out var stepsEl) && stepsEl.ValueKind == JsonValueKind.Array && wv != null)
            {
                foreach (var step in stepsEl.EnumerateArray())
                {
                    var kind = step.TryGetProperty("type", out var kEl) ? (kEl.GetString() ?? "").ToLowerInvariant()
                        : (step.TryGetProperty("action", out var aEl) ? (aEl.GetString() ?? "").ToLowerInvariant() : "");
                    var selector = step.TryGetProperty("selector", out var selEl) ? selEl.GetString() : null;
                    var script = step.TryGetProperty("script", out var scEl) ? scEl.GetString()
                        : (step.TryGetProperty("expression", out var exEl) ? exEl.GetString() : null);

                    if ((kind == "click" || kind == "tap") && !string.IsNullOrWhiteSpace(selector))
                    {
                        var selJson = JsonSerializer.Serialize(selector);
                        await OnUiAsync(() => wv.CoreWebView2.ExecuteScriptAsync($"document.querySelector({selJson})?.click()")).ConfigureAwait(false);
                    }
                    else if (!string.IsNullOrWhiteSpace(script))
                    {
                        await OnUiAsync(() => wv.CoreWebView2.ExecuteScriptAsync(script)).ConfigureAwait(false);
                    }
                    await Task.Delay(400).ConfigureAwait(false);
                }
            }

            var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            while (DateTime.UtcNow < deadline && hiddenForm != null && !hiddenForm.IsDisposed && wv != null)
            {
                if (sniffMedia && sniffTcs.Task.IsCompletedSuccessfully && sniffTcs.Task.Result is { } foundMedia)
                {
                    var ckList = await OnUiAsync(() => wv.CoreWebView2.CookieManager.GetCookiesAsync(foundMedia.MediaUrl)).ConfigureAwait(false);
                    var ckStr = string.Join("; ", ckList.Select(c => $"{c.Name}={c.Value}"));
                    if (!string.IsNullOrWhiteSpace(ckStr))
                        foundMedia.Headers["Cookie"] = ckStr;
                    var siteCkList = await OnUiAsync(() => wv.CoreWebView2.CookieManager.GetCookiesAsync(url)).ConfigureAwait(false);
                    var siteCkStr = string.Join("; ", siteCkList.Select(c => $"{c.Name}={c.Value}"));
                    if (!string.IsNullOrWhiteSpace(siteCkStr) && !string.IsNullOrEmpty(host))
                    {
                        _cfCookies[host] = siteCkStr;
                        SaveSpaceCookies();
                    }
                    return new
                    {
                        ok = true,
                        outcome = "completed",
                        mediaUrl = foundMedia.MediaUrl,
                        headers = foundMedia.Headers
                    };
                }

                if (sniffMedia && navDone && !sniffTcs.Task.IsCompleted)
                {
                    try
                    {
                        var domMediaRaw = await OnUiAsync(() => wv.CoreWebView2.ExecuteScriptAsync(@"(() => {
                            const v = document.querySelector('video');
                            const s = v?.currentSrc || v?.src || document.querySelector('video source')?.src || '';
                            if (s && !s.startsWith('blob:') && /^https?:\/\//i.test(s)) return s;
                            if (window.player_aaaa && window.player_aaaa.url) {
                                let u = String(window.player_aaaa.url).replace(/\\\//g, '/');
                                if (window.player_aaaa.encrypt === 1) u = decodeURIComponent(u);
                                else if (window.player_aaaa.encrypt === 2) u = decodeURIComponent(atob(u));
                                if (/^https?:\/\//i.test(u)) return u;
                            }
                            return '';
                        })()")).ConfigureAwait(false);
                        var domMedia = JsonSerializer.Deserialize<string>(domMediaRaw) ?? "";
                        if (!string.IsNullOrWhiteSpace(domMedia) && IsPlayableMediaUrl(domMedia))
                        {
                            var hdrs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["Referer"] = url };
                            sniffTcs.TrySetResult((domMedia, hdrs));
                        }
                    }
                    catch { }
                }

                if (navDone && !returnHtml && !sniffMedia)
                {
                    var probeTitle = await OnUiAsync(() =>
                    {
                        var t = wv.CoreWebView2?.DocumentTitle ?? "";
                        var cur = wv.CoreWebView2?.Source ?? "";
                        return Task.FromResult((t, cur));
                    }).ConfigureAwait(false);
                    bool needsHuman = probeTitle.t.Contains("Just a moment", StringComparison.OrdinalIgnoreCase)
                        || probeTitle.t.Contains("Attention Required", StringComparison.OrdinalIgnoreCase)
                        || probeTitle.t.Contains("登录", StringComparison.OrdinalIgnoreCase)
                        || probeTitle.t.Contains("Sign in", StringComparison.OrdinalIgnoreCase)
                        || probeTitle.t.Contains("Log in", StringComparison.OrdinalIgnoreCase)
                        || probeTitle.cur.Contains("login", StringComparison.OrdinalIgnoreCase)
                        || probeTitle.cur.Contains("signin", StringComparison.OrdinalIgnoreCase);
                    if (needsHuman)
                    {
                        throw new InvalidOperationException("MHT_BROWSER:" + JsonSerializer.Serialize(new { code = "INTERACTION_REQUIRED", message = "该内容源需要人工安全校验或登录，请在内容源列表右键点击「安全校验 / 登录」完成一次验证" }));
                    }
                }
                if (navDone && !string.IsNullOrWhiteSpace(failureExpr))
                {
                    var failRaw = await OnUiAsync(() => wv.CoreWebView2.ExecuteScriptAsync($"(() => ({failureExpr}))()")).ConfigureAwait(false);
                    bool isFail = failRaw == "true" || (failRaw.StartsWith("\"") && failRaw.Length > 2 && failRaw != "\"null\"" && failRaw != "\"undefined\"");
                    if (isFail)
                        throw new InvalidOperationException("MHT_BROWSER:" + JsonSerializer.Serialize(new { code = "BROWSER_REJECTED", message = "网页验证未通过" }));
                }

                bool ok = sniffMedia
                    ? false
                    : (string.IsNullOrWhiteSpace(successExpr)
                        ? navDone
                        : (await OnUiAsync(() => wv.CoreWebView2.ExecuteScriptAsync($"Boolean((() => ({successExpr}))())")).ConfigureAwait(false)) == "true");

                if (ok)
                {
                    var snapshot = await OnUiAsync(async () =>
                    {
                        var curUrl = wv.CoreWebView2.Source ?? url;
                        var htmlRaw = await wv.CoreWebView2.ExecuteScriptAsync("document.documentElement ? document.documentElement.outerHTML : ''");
                        var uaRaw = await wv.CoreWebView2.ExecuteScriptAsync("navigator.userAgent");
                        string? valRaw = null;
                        if (!string.IsNullOrWhiteSpace(extractExpr))
                            valRaw = await wv.CoreWebView2.ExecuteScriptAsync(extractExpr);
                        var cookieList = await wv.CoreWebView2.CookieManager.GetCookiesAsync(curUrl);
                        var cookies = cookieList.Select(c => new { name = c.Name, value = c.Value, domain = c.Domain, path = c.Path }).ToList();
                        var cookieStr = string.Join("; ", cookieList.Select(c => $"{c.Name}={c.Value}"));
                        return new { curUrl, htmlRaw, uaRaw, valRaw, cookies, cookieStr };
                    }).ConfigureAwait(false);

                    if (!string.IsNullOrWhiteSpace(snapshot.cookieStr) && !string.IsNullOrEmpty(host))
                    {
                        _cfCookies[host] = snapshot.cookieStr;
                        SaveSpaceCookies();
                    }

                    string html = "";
                    try { html = JsonSerializer.Deserialize<string>(snapshot.htmlRaw) ?? ""; } catch { }
                    string ua = "";
                    try { ua = JsonSerializer.Deserialize<string>(snapshot.uaRaw) ?? ""; } catch { }
                    object? val = null;
                    if (!string.IsNullOrWhiteSpace(snapshot.valRaw))
                    {
                        try { val = JsonSerializer.Deserialize<JsonElement>(snapshot.valRaw); } catch { }
                    }

                    return new
                    {
                        ok = true,
                        outcome = "completed",
                        cookiesSynced = true,
                        nativeChecked = true,
                        url = snapshot.curUrl,
                        html,
                        userAgent = ua,
                        cookieHeader = snapshot.cookieStr,
                        cookies = snapshot.cookies,
                        value = val
                    };
                }

                await Task.Delay(260).ConfigureAwait(false);
            }

            if (sniffMedia && sniffTcs.Task.IsCompletedSuccessfully && sniffTcs.Task.Result is { } lastFound)
            {
                return new { ok = true, outcome = "completed", mediaUrl = lastFound.MediaUrl, headers = lastFound.Headers };
            }

            throw new TimeoutException("MHT_BROWSER:" + JsonSerializer.Serialize(new { code = "TIMEOUT", message = sniffMedia ? "媒体流嗅探超时" : "网页验证超时" }));
        }
        finally
        {
            if (hiddenForm != null && !hiddenForm.IsDisposed)
            {
                try { _form.BeginInvoke(() => { try { hiddenForm.Close(); hiddenForm.Dispose(); } catch { } }); } catch { }
            }
        }
    }

    internal static bool IsPlayableMediaUrl(string url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        var clean = url.Split('?')[0].Split('#')[0].ToLowerInvariant();
        if (clean.EndsWith(".ts") || clean.EndsWith(".js") || clean.EndsWith(".css") || clean.EndsWith(".png") || clean.EndsWith(".jpg") || clean.EndsWith(".webp") || clean.EndsWith(".svg"))
            return false;
        if (clean.EndsWith(".m3u8") || clean.EndsWith(".mp4") || clean.EndsWith(".flv") || clean.EndsWith(".mpd"))
            return true;
        return url.Contains(".m3u8?", StringComparison.OrdinalIgnoreCase)
            || url.Contains(".mp4?", StringComparison.OrdinalIgnoreCase)
            || url.Contains("mime=video", StringComparison.OrdinalIgnoreCase);
    }

    private async Task<string?> DetectLocalProxyAsync()
    {
        var sidecarUrl = _proxyCore.ActiveProxyUrl;
        if (!string.IsNullOrWhiteSpace(sidecarUrl)) return sidecarUrl;

        if ((DateTime.UtcNow - _proxyCheckedAt).TotalSeconds < 60)
            return _detectedProxy;

        string? found = null;
        try
        {
            var sys = WebRequest.GetSystemWebProxy();
            var probe = new Uri("https://www.google.com");
            var proxyUri = sys.GetProxy(probe);
            if (proxyUri != null && !proxyUri.Host.Equals(probe.Host, StringComparison.OrdinalIgnoreCase))
                found = proxyUri.GetLeftPart(UriPartial.Authority);
        }
        catch { }

        if (string.IsNullOrEmpty(found))
        {
            int[] ports = { 7890, 7897, 10809, 10808, 1080, 20171 };
            foreach (var port in ports)
            {
                try
                {
                    using var tcp = new TcpClient();
                    using var cts = new CancellationTokenSource(200);
                    await tcp.ConnectAsync("127.0.0.1", port, cts.Token).ConfigureAwait(false);
                    if (tcp.Connected)
                    {
                        bool isSocks5 = false;
                        try
                        {
                            var stream = tcp.GetStream();
                            stream.ReadTimeout = 250;
                            stream.WriteTimeout = 250;
                            await stream.WriteAsync(new byte[] { 0x05, 0x01, 0x00 }, cts.Token).ConfigureAwait(false);
                            var buf = new byte[2];
                            var n = await stream.ReadAsync(buf, 0, 2, cts.Token).ConfigureAwait(false);
                            isSocks5 = n >= 2 && buf[0] == 0x05;
                        }
                        catch { }
                        found = isSocks5 ? $"socks5://127.0.0.1:{port}" : $"http://127.0.0.1:{port}";
                        break;
                    }
                }
                catch { }
            }
        }

        _detectedProxy = found;
        _proxyCheckedAt = DateTime.UtcNow;
        return found;
    }

    private async Task<(string? CookieHeader, string? Html, string? FinalUrl)> SolveChallengeHiddenAsync(string url, string? proxyUrl)
    {
        var host = Uri.TryCreate(url, UriKind.Absolute, out var u) ? u.Host : url;
        var task = _cfInflight.GetOrAdd(host, _ => SolveChallengeCoreAsync(url, host, proxyUrl));
        var ck = await task.ConfigureAwait(false);
        _cfLastHtml.TryGetValue(host, out var html);
        return (ck, html, url);
    }

    private readonly ConcurrentDictionary<string, string> _cfLastHtml = new(StringComparer.OrdinalIgnoreCase);

    private async Task<string?> SolveChallengeCoreAsync(string url, string host, string? proxyUrl)
    {
        Form? hiddenForm = null;
        try
        {
            var tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            WebView2? wv = null;
            bool navDone = false;

            await _wvEnvLock.WaitAsync().ConfigureAwait(false);
            try
            {
                await OnUiAsync(async () =>
                {
                    hiddenForm = new HiddenToolForm
                    {
                        ShowInTaskbar = false,
                        Opacity = 0,
                        FormBorderStyle = FormBorderStyle.None,
                        StartPosition = FormStartPosition.Manual,
                        Location = new Point(-32000, -32000),
                        Size = new Size(900, 600)
                    };
                    wv = new WebView2 { Dock = DockStyle.Fill };
                    hiddenForm.Controls.Add(wv);
                    hiddenForm.Show();

                    var solverDir = Path.Combine(_paths.WebViewUserData, "cf_solver_" + Guid.NewGuid().ToString("N")[..8]);
                    Directory.CreateDirectory(solverDir);
                    var solverArgs = string.IsNullOrWhiteSpace(proxyUrl)
                        ? "--disk-cache-size=16777216 --media-cache-size=8388608"
                        : $"--proxy-server={proxyUrl} --disk-cache-size=16777216 --media-cache-size=8388608";
                    var opts = new CoreWebView2EnvironmentOptions(solverArgs);
                    var env = await CoreWebView2Environment.CreateAsync(null, solverDir, opts);
                    await wv.EnsureCoreWebView2Async(env);
                    ConfigurePopupWebView(wv.CoreWebView2);
                    wv.CoreWebView2.NavigationCompleted += (_, _) => { navDone = true; };
                    wv.Source = new Uri(url);
                    tcs.TrySetResult(true);
                    return true;
                }).ConfigureAwait(false);
            }
            finally
            {
                _wvEnvLock.Release();
            }

            await tcs.Task.ConfigureAwait(false);

            string? cookieHeader = null;
            int maxChecks = 10;
            for (int i = 0; i < maxChecks; i++)
            {
                await Task.Delay(500).ConfigureAwait(false);
                if (hiddenForm == null || hiddenForm.IsDisposed || wv == null) break;

                var check = await OnUiAsync(async () =>
                {
                    if (wv?.CoreWebView2 == null) return (done: false, challenging: false, cookies: (string?)null, html: (string?)null);
                    var title = wv.CoreWebView2.DocumentTitle ?? "";
                    bool challenging = title.Contains("Just a moment", StringComparison.OrdinalIgnoreCase)
                        || title.Contains("Attention Required", StringComparison.OrdinalIgnoreCase)
                        || title.Contains("Checking your browser", StringComparison.OrdinalIgnoreCase);

                    var list = await wv.CoreWebView2.CookieManager.GetCookiesAsync(url);
                    bool hasCf = list.Any(c => c.Name.Equals("cf_clearance", StringComparison.OrdinalIgnoreCase));
                    if ((navDone && !challenging) || hasCf)
                    {
                        var joined = string.Join("; ", list.Select(c => $"{c.Name}={c.Value}"));
                        var htmlRaw = await wv.CoreWebView2.ExecuteScriptAsync("document.documentElement ? document.documentElement.outerHTML : ''");
                        string htmlStr = "";
                        try { htmlStr = JsonSerializer.Deserialize<string>(htmlRaw) ?? ""; } catch { }
                        return (done: !challenging && (htmlStr.Length > 200 || !string.IsNullOrWhiteSpace(joined)), challenging, cookies: joined, html: htmlStr);
                    }
                    return (done: false, challenging, cookies: (string?)null, html: (string?)null);
                }).ConfigureAwait(false);

                if (check.done)
                {
                    cookieHeader = check.cookies;
                    if (!string.IsNullOrWhiteSpace(check.html))
                        _cfLastHtml[host] = check.html;
                    break;
                }
            }

            if (!string.IsNullOrWhiteSpace(cookieHeader))
                _cfCookies[host] = cookieHeader;
            return cookieHeader;
        }
        catch
        {
            return null;
        }
        finally
        {
            _cfInflight.TryRemove(host, out _);
            if (hiddenForm != null && !hiddenForm.IsDisposed)
            {
                try { _form.BeginInvoke(() => { try { hiddenForm.Close(); hiddenForm.Dispose(); } catch { } }); } catch { }
            }
        }
    }

    private Task<T> OnUiAsync<T>(Func<Task<T>> fn)
    {
        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        _form.BeginInvoke(async () =>
        {
            try { tcs.SetResult(await fn()); }
            catch (Exception ex) { tcs.SetException(ex); }
        });
        return tcs.Task;
    }

    private static bool LooksLikeAntiBot(int status, Dictionary<string, string> headers, string? body)
    {
        if (status == 403 || status == 458 || status == 503 || status == 429) return true;
        if (status == 200 && !string.IsNullOrEmpty(body) && body.Length < 3000)
        {
            bool hasScript = body.Contains("<html", StringComparison.OrdinalIgnoreCase) && body.Contains("<script", StringComparison.OrdinalIgnoreCase);
            bool hasChallengeHint = body.Contains("location.", StringComparison.OrdinalIgnoreCase)
                || body.Contains("document.cookie", StringComparison.OrdinalIgnoreCase)
                || body.Contains("challenge", StringComparison.OrdinalIgnoreCase)
                || body.Contains("waf", StringComparison.OrdinalIgnoreCase)
                || body.Contains("verify", StringComparison.OrdinalIgnoreCase)
                || body.Contains("请稍候")
                || body.Contains("正在跳转");
            bool looksLikeCatalog = body.Contains("vod", StringComparison.OrdinalIgnoreCase)
                || body.Contains("movie", StringComparison.OrdinalIgnoreCase)
                || body.Contains("anime", StringComparison.OrdinalIgnoreCase);
            if (hasScript && hasChallengeHint && !looksLikeCatalog) return true;
        }
        return false;
    }

    private async Task<object> HandleHttpRequestAsync(JsonElement p)
    {
        var url = p.GetProperty("url").GetString() ?? throw new ArgumentException("url required");
        var methodStr = p.TryGetProperty("method", out var mEl) ? mEl.GetString() ?? "GET" : "GET";
        var respType = p.TryGetProperty("responseType", out var rtEl) ? rtEl.GetString() ?? "text" : "text";
        var timeoutSec = p.TryGetProperty("timeoutSec", out var toEl) && toEl.TryGetInt32(out var t) ? Math.Clamp(t, 3, 90) : 25;
        var allowRedirects = !p.TryGetProperty("allowRedirects", out var arEl) || arEl.GetBoolean();
        var explicitProxy = p.TryGetProperty("proxyUrl", out var prEl) && prEl.ValueKind == JsonValueKind.String ? prEl.GetString() : null;
        var skipAntiBot = p.TryGetProperty("skipAntiBot", out var saEl) && saEl.ValueKind == JsonValueKind.True;
        var host = Uri.TryCreate(url, UriKind.Absolute, out var parsedUri) ? parsedUri.Host : "";

        string contentType = "application/x-www-form-urlencoded";
        var reqHeaders = new List<(string Name, string Value)>();
        bool hasExplicitCookie = false;
        if (p.TryGetProperty("headers", out var hdrEl) && hdrEl.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in hdrEl.EnumerateObject())
            {
                var val = prop.Value.GetString();
                if (val == null) continue;
                if (prop.Name.Equals("Content-Type", StringComparison.OrdinalIgnoreCase))
                {
                    contentType = val;
                    continue;
                }
                if (prop.Name.Equals("Cookie", StringComparison.OrdinalIgnoreCase))
                    hasExplicitCookie = true;
                reqHeaders.Add((prop.Name, val));
            }
        }

        byte[]? rawBodyBytes = null;
        string? rawBodyStr = null;
        if (p.TryGetProperty("bodyBase64", out var b64El) && b64El.ValueKind == JsonValueKind.String)
            rawBodyBytes = Convert.FromBase64String(b64El.GetString() ?? "");
        else if (p.TryGetProperty("body", out var bodyEl) && bodyEl.ValueKind == JsonValueKind.String)
            rawBodyStr = bodyEl.GetString() ?? "";

        async Task<(int Status, bool Ok, string FinalUrl, Dictionary<string, string> Headers, string? Body, string? BodyBase64)> SendOnceAsync(string? useProxy, string? extraCookie)
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSec));
            using var req = new HttpRequestMessage(new HttpMethod(methodStr.ToUpperInvariant()), url);

            if (rawBodyBytes != null)
            {
                req.Content = new ByteArrayContent(rawBodyBytes);
                req.Content.Headers.TryAddWithoutValidation("Content-Type", contentType);
            }
            else if (rawBodyStr != null)
            {
                var useLatin1 = contentType.Contains("ISO-8859-1", StringComparison.OrdinalIgnoreCase)
                    || contentType.Contains("latin1", StringComparison.OrdinalIgnoreCase);
                var bodyBytes = useLatin1 ? Encoding.Latin1.GetBytes(rawBodyStr) : Encoding.UTF8.GetBytes(rawBodyStr);
                req.Content = new ByteArrayContent(bodyBytes);
                req.Content.Headers.TryAddWithoutValidation("Content-Type", contentType);
            }

            foreach (var (name, val) in reqHeaders)
            {
                if (name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)) continue;
                if (name.Equals("Cookie", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty(extraCookie))
                {
                    req.Headers.TryAddWithoutValidation(name, $"{val}; {extraCookie}");
                }
                else if (!req.Headers.TryAddWithoutValidation(name, val) && req.Content != null)
                {
                    req.Content.Headers.TryAddWithoutValidation(name, val);
                }
            }
            if (!reqHeaders.Any(h => h.Name.Equals("User-Agent", StringComparison.OrdinalIgnoreCase)))
                req.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
            if (!reqHeaders.Any(h => h.Name.Equals("Accept-Language", StringComparison.OrdinalIgnoreCase)))
                req.Headers.TryAddWithoutValidation("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
            if (!reqHeaders.Any(h => h.Name.Equals("Accept", StringComparison.OrdinalIgnoreCase)))
                req.Headers.TryAddWithoutValidation("Accept", "*/*");
            if (!hasExplicitCookie && !string.IsNullOrEmpty(extraCookie))
                req.Headers.TryAddWithoutValidation("Cookie", extraCookie);

            HttpClient client = _http;
            HttpClient? customClient = null;
            if (!string.IsNullOrWhiteSpace(useProxy) || !allowRedirects)
            {
                var h = new HttpClientHandler
                {
                    UseCookies = false,
                    AllowAutoRedirect = allowRedirects,
                    AutomaticDecompression = DecompressionMethods.All,
                    ServerCertificateCustomValidationCallback = (_, _, _, _) => true
                };
                if (!string.IsNullOrWhiteSpace(useProxy))
                {
                    h.Proxy = new WebProxy(useProxy);
                    h.UseProxy = true;
                }
                customClient = new HttpClient(h) { Timeout = TimeSpan.FromSeconds(timeoutSec) };
                client = customClient;
            }

            try
            {
                using var res = await client.SendAsync(req, cts.Token).ConfigureAwait(false);
                var bytes = await res.Content.ReadAsByteArrayAsync(cts.Token).ConfigureAwait(false);

                var outHeaders = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (var h in res.Headers) outHeaders[h.Key] = string.Join(", ", h.Value);
                foreach (var h in res.Content.Headers) outHeaders[h.Key] = string.Join(", ", h.Value);

                if (!string.IsNullOrEmpty(host) && res.Headers.TryGetValues("Set-Cookie", out var setCookies))
                {
                    var setCookieList = setCookies.ToList();
                    if (setCookieList.Count > 0)
                    {
                        var existingCookie = _cfCookies.TryGetValue(host, out var prevCk) ? prevCk : null;
                        var merged = MergeCookies(existingCookie, setCookieList);
                        if (!string.IsNullOrWhiteSpace(merged))
                        {
                            _cfCookies[host] = merged;
                            SaveSpaceCookies();
                        }
                        outHeaders["set-cookie"] = string.Join("\n", setCookieList);
                    }
                }

                string? bodyText = respType == "base64" ? null : Encoding.UTF8.GetString(bytes);
                string? bodyBase64 = respType == "base64" ? Convert.ToBase64String(bytes) : null;

                return ((int)res.StatusCode, res.IsSuccessStatusCode, res.RequestMessage?.RequestUri?.ToString() ?? url, outHeaders, bodyText, bodyBase64);
            }
            finally
            {
                customClient?.Dispose();
            }
        }

        var cachedCookie = !string.IsNullOrEmpty(host) && _cfCookies.TryGetValue(host, out var cc) ? cc : null;
        bool forceDirect = string.Equals(explicitProxy, "__DIRECT__", StringComparison.OrdinalIgnoreCase);
        string? usedProxy = (!forceDirect && !string.IsNullOrWhiteSpace(explicitProxy))
            ? explicitProxy
            : null;

        if (!forceDirect && string.IsNullOrWhiteSpace(usedProxy) && !string.IsNullOrEmpty(host))
        {
            var sidecarUrl = _proxyCore.ActiveProxyUrl;
            if (!string.IsNullOrWhiteSpace(sidecarUrl))
            {
                var isOverseasHost = host.EndsWith("themoviedb.org", StringComparison.OrdinalIgnoreCase)
                    || host.EndsWith("tmdb.org", StringComparison.OrdinalIgnoreCase)
                    || host.EndsWith("github.com", StringComparison.OrdinalIgnoreCase)
                    || host.EndsWith("githubusercontent.com", StringComparison.OrdinalIgnoreCase);
                if (string.Equals(_proxyCore.RoutingMode, "global", StringComparison.OrdinalIgnoreCase)
                    || isOverseasHost
                    || _proxyDomains.ContainsKey(host))
                {
                    usedProxy = sidecarUrl;
                }
            }
            else if (_proxyDomains.ContainsKey(host))
            {
                usedProxy = await DetectLocalProxyAsync().ConfigureAwait(false);
            }
        }

        (int Status, bool Ok, string FinalUrl, Dictionary<string, string> Headers, string? Body, string? BodyBase64) result;
        if (methodStr.Equals("GET", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty(host) && _chromeHttpDomains.ContainsKey(host))
        {
            try
            {
                result = await SendViaChromeHttpAsync(url, methodStr, reqHeaders, cachedCookie, hasExplicitCookie, rawBodyBytes, rawBodyStr, contentType, respType, timeoutSec, usedProxy).ConfigureAwait(false);
                if (result.Ok && !LooksLikeAntiBot(result.Status, result.Headers, result.Body))
                {
                    return new
                    {
                        status = result.Status,
                        ok = result.Ok,
                        url = result.FinalUrl,
                        headers = result.Headers,
                        body = result.Body,
                        bodyBase64 = result.BodyBase64
                    };
                }
            }
            catch { }
        }

        try
        {
            result = await SendOnceAsync(usedProxy, cachedCookie).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is HttpRequestException || ex is TaskCanceledException)
        {
            bool canRetryTransient = ex is HttpRequestException && (methodStr.Equals("GET", StringComparison.OrdinalIgnoreCase) || methodStr.Equals("HEAD", StringComparison.OrdinalIgnoreCase));
            if (!forceDirect && string.IsNullOrWhiteSpace(explicitProxy) && string.IsNullOrWhiteSpace(usedProxy))
            {
                var detected = await DetectLocalProxyAsync().ConfigureAwait(false);
                if (!string.IsNullOrWhiteSpace(detected))
                {
                    usedProxy = detected;
                    result = await SendOnceAsync(usedProxy, cachedCookie).ConfigureAwait(false);
                    if (!string.IsNullOrEmpty(host)) _proxyDomains[host] = true;
                }
                else if (canRetryTransient)
                {
                    await Task.Delay(150).ConfigureAwait(false);
                    result = await SendOnceAsync(usedProxy, cachedCookie).ConfigureAwait(false);
                }
                else
                {
                    throw;
                }
            }
            else if (canRetryTransient)
            {
                await Task.Delay(150).ConfigureAwait(false);
                result = await SendOnceAsync(usedProxy, cachedCookie).ConfigureAwait(false);
            }
            else
            {
                throw;
            }
        }

        if (!result.Ok && !string.IsNullOrEmpty(host) && result.Headers.ContainsKey("set-cookie")
            && _cfCookies.TryGetValue(host, out var refreshedCookie)
            && !string.Equals(refreshedCookie, cachedCookie, StringComparison.Ordinal))
        {
            try
            {
                result = await SendOnceAsync(usedProxy, refreshedCookie).ConfigureAwait(false);
            }
            catch { }
        }

        if (!skipAntiBot && LooksLikeAntiBot(result.Status, result.Headers, result.Body))
        {
            try
            {
                var chromeRes = await SendViaChromeHttpAsync(url, methodStr, reqHeaders, cachedCookie, hasExplicitCookie, rawBodyBytes, rawBodyStr, contentType, respType, timeoutSec, usedProxy).ConfigureAwait(false);
                LogChromeHttp($"DIRECT {host} => status={chromeRes.Status} ok={chromeRes.Ok} len={(chromeRes.Body ?? chromeRes.BodyBase64 ?? "").Length} antibot={LooksLikeAntiBot(chromeRes.Status, chromeRes.Headers, chromeRes.Body)}");
                if (chromeRes.Ok && !LooksLikeAntiBot(chromeRes.Status, chromeRes.Headers, chromeRes.Body))
                {
                    result = chromeRes;
                    if (!string.IsNullOrEmpty(host)) _chromeHttpDomains[host] = true;
                }
            }
            catch (Exception ex)
            {
                LogChromeHttp($"DIRECT_ERR {host} => {ex.GetType().Name}: {ex.Message}");
            }

            if ((!result.Ok || LooksLikeAntiBot(result.Status, result.Headers, result.Body))
                && string.IsNullOrWhiteSpace(explicitProxy) && string.IsNullOrWhiteSpace(usedProxy))
            {
                var detected = await DetectLocalProxyAsync().ConfigureAwait(false);
                if (!string.IsNullOrWhiteSpace(detected))
                {
                    try
                    {
                        var chromeProxied = await SendViaChromeHttpAsync(url, methodStr, reqHeaders, cachedCookie, hasExplicitCookie, rawBodyBytes, rawBodyStr, contentType, respType, timeoutSec, detected).ConfigureAwait(false);
                        LogChromeHttp($"PROXY {host} ({detected}) => status={chromeProxied.Status} ok={chromeProxied.Ok} len={(chromeProxied.Body ?? chromeProxied.BodyBase64 ?? "").Length} antibot={LooksLikeAntiBot(chromeProxied.Status, chromeProxied.Headers, chromeProxied.Body)}");
                        if (chromeProxied.Ok && !LooksLikeAntiBot(chromeProxied.Status, chromeProxied.Headers, chromeProxied.Body))
                        {
                            result = chromeProxied;
                            if (!string.IsNullOrEmpty(host))
                            {
                                _proxyDomains[host] = true;
                                _chromeHttpDomains[host] = true;
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        LogChromeHttp($"PROXY_ERR {host} => {ex.GetType().Name}: {ex.Message}");
                    }
                }
            }
        }

        if (false && !skipAntiBot && methodStr.Equals("GET", StringComparison.OrdinalIgnoreCase) && LooksLikeAntiBot(result.Status, result.Headers, result.Body))
        {
            var solved = await SolveChallengeHiddenAsync(url, usedProxy).ConfigureAwait(false);
            if (!string.IsNullOrWhiteSpace(solved.CookieHeader))
            {
                result = await SendOnceAsync(usedProxy, solved.CookieHeader).ConfigureAwait(false);
            }
            if ((!result.Ok || LooksLikeAntiBot(result.Status, result.Headers, result.Body))
                && !string.IsNullOrWhiteSpace(solved.Html)
                && !LooksLikeAntiBot(200, result.Headers, solved.Html)
                && !solved.Html.Contains("Just a moment", StringComparison.OrdinalIgnoreCase)
                && !solved.Html.Contains("Attention Required", StringComparison.OrdinalIgnoreCase))
            {
                result = (200, true, solved.FinalUrl ?? url, result.Headers, solved.Html, respType == "base64" ? Convert.ToBase64String(Encoding.UTF8.GetBytes(solved.Html)) : null);
            }

            if ((!result.Ok || LooksLikeAntiBot(result.Status, result.Headers, result.Body))
                && string.IsNullOrWhiteSpace(explicitProxy) && string.IsNullOrWhiteSpace(usedProxy))
            {
                var detected = await DetectLocalProxyAsync().ConfigureAwait(false);
                if (!string.IsNullOrWhiteSpace(detected))
                {
                    try
                    {
                        var proxied = await SendOnceAsync(detected, cachedCookie).ConfigureAwait(false);
                        if (proxied.Ok && !LooksLikeAntiBot(proxied.Status, proxied.Headers, proxied.Body))
                        {
                            result = proxied;
                            if (!string.IsNullOrEmpty(host)) _proxyDomains[host] = true;
                        }
                        else
                        {
                            var pSolved = await SolveChallengeHiddenAsync(url, detected).ConfigureAwait(false);
                            if (!string.IsNullOrWhiteSpace(pSolved.CookieHeader))
                                proxied = await SendOnceAsync(detected, pSolved.CookieHeader).ConfigureAwait(false);
                            if (proxied.Ok && !LooksLikeAntiBot(proxied.Status, proxied.Headers, proxied.Body))
                            {
                                result = proxied;
                                if (!string.IsNullOrEmpty(host)) _proxyDomains[host] = true;
                            }
                            else if (!string.IsNullOrWhiteSpace(pSolved.Html) && !LooksLikeAntiBot(200, result.Headers, pSolved.Html))
                            {
                                result = (200, true, pSolved.FinalUrl ?? url, result.Headers, pSolved.Html, respType == "base64" ? Convert.ToBase64String(Encoding.UTF8.GetBytes(pSolved.Html)) : null);
                                if (!string.IsNullOrEmpty(host)) _proxyDomains[host] = true;
                            }
                        }
                    }
                    catch { }
                }
            }
        }

        return new
        {
            status = result.Status,
            ok = result.Ok,
            url = result.FinalUrl,
            headers = result.Headers,
            body = result.Body,
            bodyBase64 = result.BodyBase64
        };
    }

    private sealed class ChromeHttpWorker : IDisposable
    {
        public readonly SemaphoreSlim InitLock = new(1, 1);
        public HiddenToolForm? Form;
        public WebView2? WebView;
        public bool Ready;

        public void Dispose()
        {
            Ready = false;
            try { Form?.BeginInvoke(() => { try { Form.Close(); Form.Dispose(); } catch { } }); } catch { }
            InitLock.Dispose();
        }
    }

    private async Task<ChromeHttpWorker> GetReadyChromeWorkerAsync(string? proxyUrl)
    {
        var workerKey = string.IsNullOrWhiteSpace(proxyUrl) ? "direct" : proxyUrl.Trim();
        var worker = _chromeWorkers.GetOrAdd(workerKey, _ => new ChromeHttpWorker());
        if (worker.Ready && worker.WebView != null && worker.Form != null && !worker.Form.IsDisposed)
            return worker;

        await _wvEnvLock.WaitAsync().ConfigureAwait(false);
        await worker.InitLock.WaitAsync().ConfigureAwait(false);
        try
        {
            if (worker.Ready && worker.WebView != null && worker.Form != null && !worker.Form.IsDisposed)
                return worker;

            var navTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            await OnUiAsync(async () =>
            {
                var hf = new HiddenToolForm
                {
                    ShowInTaskbar = false,
                    Opacity = 0,
                    FormBorderStyle = FormBorderStyle.None,
                    StartPosition = FormStartPosition.Manual,
                    Location = new Point(-32000, -32000),
                    Size = new Size(800, 600)
                };
                var wv = new WebView2 { Dock = DockStyle.Fill };
                hf.Controls.Add(wv);
                hf.Show();

                var keyHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(workerKey)))[..12].ToLowerInvariant();
                var dataDir = Path.Combine(_paths.WebViewUserData, "chrome_http_" + keyHash);
                Directory.CreateDirectory(dataDir);
                var args = "--disable-web-security --disable-features=IsolateOrigins,site-per-process --disk-cache-size=16777216 --media-cache-size=8388608";
                if (!string.IsNullOrWhiteSpace(proxyUrl))
                    args += $" --proxy-server={proxyUrl}";
                var env = await CoreWebView2Environment.CreateAsync(null, dataDir, new CoreWebView2EnvironmentOptions(args));
                await wv.EnsureCoreWebView2Async(env);
                ConfigurePopupWebView(wv.CoreWebView2);

                wv.CoreWebView2.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
                wv.CoreWebView2.WebResourceRequested += (_, e) =>
                {
                    if (string.Equals(e.Request.Uri, "https://mht.local.bridge/", StringComparison.OrdinalIgnoreCase))
                    {
                        var ms = new MemoryStream(Encoding.UTF8.GetBytes("<!doctype html><html><body></body></html>"));
                        e.Response = wv.CoreWebView2.Environment.CreateWebResourceResponse(ms, 200, "OK", "Content-Type: text/html; charset=utf-8");
                        return;
                    }
                    if (e.Request.Headers.Contains("X-Mht-Req-Id"))
                    {
                        var reqId = e.Request.Headers.GetHeader("X-Mht-Req-Id");
                        e.Request.Headers.RemoveHeader("X-Mht-Req-Id");
                        if (!string.IsNullOrEmpty(reqId) && _chromePendingHeaders.TryRemove(reqId, out var hdrs))
                        {
                            foreach (var (hn, hv) in hdrs)
                            {
                                try { e.Request.Headers.SetHeader(hn, hv); } catch { }
                            }
                        }
                    }
                };
                wv.CoreWebView2.WebMessageReceived += (_, args) =>
                {
                    try
                    {
                        var msg = args.TryGetWebMessageAsString();
                        if (string.IsNullOrWhiteSpace(msg)) return;
                        using var doc = JsonDocument.Parse(msg);
                        var root = doc.RootElement.Clone();
                        if (root.TryGetProperty("reqId", out var idEl))
                        {
                            var reqId = idEl.GetString() ?? "";
                            if (_chromePendingTcs.TryRemove(reqId, out var tcs))
                                tcs.TrySetResult(root);
                        }
                    }
                    catch { }
                };
                wv.CoreWebView2.NavigationCompleted += (_, _) => navTcs.TrySetResult(true);

                worker.Form = hf;
                worker.WebView = wv;
                wv.Source = new Uri("https://mht.local.bridge/");
                return true;
            }).ConfigureAwait(false);

            await Task.WhenAny(navTcs.Task, Task.Delay(8000)).ConfigureAwait(false);
            worker.Ready = true;
            return worker;
        }
        finally
        {
            worker.InitLock.Release();
            _wvEnvLock.Release();
        }
    }

    private async Task<(int Status, bool Ok, string FinalUrl, Dictionary<string, string> Headers, string? Body, string? BodyBase64)> SendViaChromeHttpAsync(
        string url, string methodStr, List<(string Name, string Value)> reqHeaders, string? extraCookie, bool hasExplicitCookie,
        byte[]? rawBodyBytes, string? rawBodyStr, string contentType, string respType, int timeoutSec, string? proxyUrl)
    {
        var worker = await GetReadyChromeWorkerAsync(proxyUrl).ConfigureAwait(false);
        var wv = worker.WebView ?? throw new InvalidOperationException("ChromeHttpWorker not ready");
        var reqId = Guid.NewGuid().ToString("N");
        var finalHeaders = new List<(string Name, string Value)>();
        foreach (var (name, val) in reqHeaders)
        {
            if (name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)) continue;
            if (name.Equals("Cookie", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty(extraCookie))
                finalHeaders.Add((name, $"{val}; {extraCookie}"));
            else
                finalHeaders.Add((name, val));
        }
        if (rawBodyBytes != null || rawBodyStr != null)
            finalHeaders.Add(("Content-Type", contentType));
        if (!finalHeaders.Any(h => h.Name.Equals("Accept-Language", StringComparison.OrdinalIgnoreCase)))
            finalHeaders.Add(("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8"));
        if (!finalHeaders.Any(h => h.Name.Equals("Accept", StringComparison.OrdinalIgnoreCase)))
            finalHeaders.Add(("Accept", "*/*"));
        if (!hasExplicitCookie && !string.IsNullOrEmpty(extraCookie))
            finalHeaders.Add(("Cookie", extraCookie));

        string? bodyB64 = null;
        if (rawBodyBytes != null) bodyB64 = Convert.ToBase64String(rawBodyBytes);
        else if (rawBodyStr != null) bodyB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(rawBodyStr));

        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _chromePendingHeaders[reqId] = finalHeaders;
        _chromePendingTcs[reqId] = tcs;

        try
        {
            var jsPayload = JsonSerializer.Serialize(new { reqId, url, method = methodStr.ToUpperInvariant(), bodyB64 });
            var js = $@"
(async () => {{
  const cfg = {jsPayload};
  try {{
    const opts = {{ method: cfg.method, headers: {{ 'X-Mht-Req-Id': cfg.reqId }}, credentials: 'include' }};
    if (cfg.bodyB64) {{
      const bin = atob(cfg.bodyB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      opts.body = bytes;
    }}
    const resp = await fetch(cfg.url, opts);
    const buf = await resp.arrayBuffer();
    const arr = new Uint8Array(buf);
    let b64 = '';
    const chunk = 0x8000;
    for (let i = 0; i < arr.length; i += chunk) {{
      b64 += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
    }}
    const hdrs = {{}};
    resp.headers.forEach((v, k) => {{ hdrs[k] = v; }});
    window.chrome.webview.postMessage(JSON.stringify({{
      reqId: cfg.reqId,
      status: resp.status,
      ok: resp.ok,
      url: resp.url || cfg.url,
      headers: hdrs,
      bodyBase64: btoa(b64)
    }}));
  }} catch (e) {{
    window.chrome.webview.postMessage(JSON.stringify({{ reqId: cfg.reqId, error: String(e && e.message || e || 'fetch error') }}));
  }}
}})();";

            await OnUiAsync(() => wv.CoreWebView2.ExecuteScriptAsync(js)).ConfigureAwait(false);
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSec));
            using var reg = cts.Token.Register(() => tcs.TrySetCanceled());
            var resEl = await tcs.Task.ConfigureAwait(false);

            if (resEl.TryGetProperty("error", out var errEl))
                throw new HttpRequestException(errEl.GetString() ?? "Chrome fetch failed");

            int status = resEl.TryGetProperty("status", out var stEl) ? stEl.GetInt32() : 0;
            bool ok = resEl.TryGetProperty("ok", out var okEl) && okEl.GetBoolean();
            string finalUrl = resEl.TryGetProperty("url", out var uEl) ? (uEl.GetString() ?? url) : url;
            var outHeaders = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (resEl.TryGetProperty("headers", out var hEl) && hEl.ValueKind == JsonValueKind.Object)
            {
                foreach (var prop in hEl.EnumerateObject())
                    outHeaders[prop.Name] = prop.Value.GetString() ?? "";
            }
            string resB64 = resEl.TryGetProperty("bodyBase64", out var bEl) ? (bEl.GetString() ?? "") : "";
            byte[] raw = string.IsNullOrEmpty(resB64) ? Array.Empty<byte>() : Convert.FromBase64String(resB64);

            var host = Uri.TryCreate(finalUrl, UriKind.Absolute, out var fu) ? fu.Host : "";
            if (!string.IsNullOrEmpty(host))
            {
                try
                {
                    var cookieStr = await OnUiAsync(async () =>
                    {
                        var list = await wv.CoreWebView2.CookieManager.GetCookiesAsync(finalUrl);
                        return string.Join("; ", list.Select(c => $"{c.Name}={c.Value}"));
                    }).ConfigureAwait(false);
                    if (!string.IsNullOrWhiteSpace(cookieStr))
                    {
                        var prev = _cfCookies.TryGetValue(host, out var pck) ? pck : null;
                        _cfCookies[host] = MergeCookies(prev, new[] { cookieStr });
                        SaveSpaceCookies();
                    }
                }
                catch { }
            }

            string? bodyText = respType == "base64" ? null : Encoding.UTF8.GetString(raw);
            string? bodyBase64 = respType == "base64" ? resB64 : null;
            return (status, ok, finalUrl, outHeaders, bodyText, bodyBase64);
        }
        finally
        {
            _chromePendingHeaders.TryRemove(reqId, out _);
            _chromePendingTcs.TryRemove(reqId, out _);
        }
    }

    // --- Binary host implementation ---
    private object BinaryFromBase64(JsonElement p)
    {
        var b64 = p.GetProperty("base64").GetString() ?? "";
        var bytes = Convert.FromBase64String(b64);
        var id = Guid.NewGuid().ToString("N");
        _binaryBuffers[id] = bytes;
        return new { handle = id, size = bytes.Length };
    }

    private object BinaryToBase64(JsonElement p)
    {
        var id = p.GetProperty("handle").GetString() ?? "";
        var bytes = _binaryBuffers.GetValueOrDefault(id) ?? Array.Empty<byte>();
        return Convert.ToBase64String(bytes);
    }

    private int BinarySize(JsonElement p)
    {
        var id = p.GetProperty("handle").GetString() ?? "";
        return _binaryBuffers.TryGetValue(id, out var b) ? b.Length : 0;
    }

    private string BinaryRead(JsonElement p)
    {
        var id = p.GetProperty("handle").GetString() ?? "";
        var offset = p.TryGetProperty("offset", out var o) ? o.GetInt32() : 0;
        var length = p.TryGetProperty("length", out var l) ? l.GetInt32() : -1;
        if (!_binaryBuffers.TryGetValue(id, out var b)) return "";
        if (offset < 0 || offset >= b.Length) return "";
        var count = length < 0 ? b.Length - offset : Math.Min(length, b.Length - offset);
        return Convert.ToBase64String(b, offset, count);
    }

    private int BinaryWrite(JsonElement p)
    {
        var id = p.GetProperty("handle").GetString() ?? "";
        var offset = p.TryGetProperty("offset", out var o) ? o.GetInt32() : 0;
        var data = Convert.FromBase64String(p.GetProperty("base64").GetString() ?? "");
        if (!_binaryBuffers.TryGetValue(id, out var b)) return 0;
        var needed = offset + data.Length;
        if (needed > b.Length)
        {
            Array.Resize(ref b, needed);
            _binaryBuffers[id] = b;
        }
        Buffer.BlockCopy(data, 0, b, offset, data.Length);
        return data.Length;
    }

    private int BinaryPatch(JsonElement p) => BinaryWrite(p);

    private object BinaryConcat(JsonElement p)
    {
        var handles = p.GetProperty("handles").EnumerateArray().Select(x => x.GetString() ?? "").ToList();
        var total = handles.Sum(h => _binaryBuffers.TryGetValue(h, out var b) ? b.Length : 0);
        var result = new byte[total];
        int pos = 0;
        foreach (var h in handles)
        {
            if (_binaryBuffers.TryGetValue(h, out var b))
            {
                Buffer.BlockCopy(b, 0, result, pos, b.Length);
                pos += b.Length;
            }
        }
        var id = Guid.NewGuid().ToString("N");
        _binaryBuffers[id] = result;
        return new { handle = id, size = result.Length };
    }

    private bool BinaryFree(JsonElement p)
    {
        var id = p.GetProperty("handle").GetString() ?? "";
        return _binaryBuffers.TryRemove(id, out _);
    }

    // --- Crypto ---
    private static string CryptoHash(JsonElement p)
    {
        var alg = (p.GetProperty("alg").GetString() ?? "sha256").ToLowerInvariant();
        var input = p.TryGetProperty("base64", out var b64) && b64.ValueKind == JsonValueKind.String
            ? Convert.FromBase64String(b64.GetString() ?? "")
            : Encoding.UTF8.GetBytes(p.GetProperty("text").GetString() ?? "");

        byte[] hash = alg switch
        {
            "md5" => MD5.HashData(input),
            "sha1" => SHA1.HashData(input),
            "sha512" => SHA512.HashData(input),
            _ => SHA256.HashData(input)
        };
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private static string CryptoHmac(JsonElement p)
    {
        var alg = (p.TryGetProperty("alg", out var a) ? a.GetString() ?? "sha256" : "sha256").ToLowerInvariant();
        var key = Encoding.UTF8.GetBytes(p.GetProperty("key").GetString() ?? "");
        var data = Encoding.UTF8.GetBytes(p.GetProperty("text").GetString() ?? "");
        byte[] hash = alg switch
        {
            "sha1" => HMACSHA1.HashData(key, data),
            "sha512" => HMACSHA512.HashData(key, data),
            _ => HMACSHA256.HashData(key, data)
        };
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private static string CryptoAes(JsonElement p)
    {
        var mode = (p.TryGetProperty("mode", out var m) ? m.GetString() ?? "decrypt" : "decrypt").ToLowerInvariant();
        var key = Encoding.UTF8.GetBytes(p.GetProperty("key").GetString() ?? "");
        var iv = p.TryGetProperty("iv", out var ivEl) ? Encoding.UTF8.GetBytes(ivEl.GetString() ?? "") : new byte[16];
        using var aes = Aes.Create();
        aes.Key = key.Length is 16 or 24 or 32 ? key : SHA256.HashData(key)[..16];
        aes.IV = iv.Length == 16 ? iv : new byte[16];
        aes.Mode = CipherMode.CBC;
        aes.Padding = PaddingMode.PKCS7;

        if (mode == "encrypt")
        {
            var plain = Encoding.UTF8.GetBytes(p.GetProperty("text").GetString() ?? "");
            using var enc = aes.CreateEncryptor();
            return Convert.ToBase64String(enc.TransformFinalBlock(plain, 0, plain.Length));
        }
        else
        {
            var cipher = Convert.FromBase64String(p.GetProperty("text").GetString() ?? "");
            using var dec = aes.CreateDecryptor();
            return Encoding.UTF8.GetString(dec.TransformFinalBlock(cipher, 0, cipher.Length));
        }
    }

    // --- Storage ---
    private string? StorageGet(JsonElement p)
    {
        var key = p.GetProperty("key").GetString() ?? "";
        var space = p.TryGetProperty("space", out var s) ? s.GetString() : null;
        return _paths.ReadKey(key, space);
    }

    private bool StorageSet(JsonElement p)
    {
        var key = p.GetProperty("key").GetString() ?? "";
        var value = p.GetProperty("value").GetString() ?? "null";
        var space = p.TryGetProperty("space", out var s) ? s.GetString() : null;
        _paths.WriteKey(key, value, space);
        return true;
    }

    private bool StorageRemove(JsonElement p)
    {
        var key = p.GetProperty("key").GetString() ?? "";
        var space = p.TryGetProperty("space", out var s) ? s.GetString() : null;
        _paths.RemoveKey(key, space);
        return true;
    }

    private object StorageSwitchSpace(JsonElement p)
    {
        var space = p.GetProperty("space").GetString() ?? "primary";
        _paths.SwitchSpace(space);
        LoadSpaceCookies();
        return new
        {
            space = _paths.ActiveSpace,
            dataDir = _paths.GetSpaceDir(),
            downloadDir = _paths.GetDownloadsDir()
        };
    }

    private string SiteCookiesPath => Path.Combine(_paths.GetSpaceDir(), "site_cookies.json");

    private void LoadSpaceCookies()
    {
        _cfCookies.Clear();
        try
        {
            if (File.Exists(SiteCookiesPath))
            {
                var map = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(SiteCookiesPath, Encoding.UTF8));
                if (map != null)
                {
                    foreach (var kv in map)
                    {
                        if (!string.IsNullOrWhiteSpace(kv.Key) && !string.IsNullOrWhiteSpace(kv.Value))
                            _cfCookies[kv.Key] = kv.Value;
                    }
                }
            }
        }
        catch { }
    }

    private void SaveSpaceCookies()
    {
        try
        {
            var snap = _cfCookies.ToDictionary(k => k.Key, v => v.Value);
            File.WriteAllText(SiteCookiesPath, JsonSerializer.Serialize(snap), Encoding.UTF8);
        }
        catch { }
    }

    private async Task<object> HandleInteractiveLoginAsync(JsonElement p)
    {
        var url = p.TryGetProperty("url", out var uEl) ? (uEl.GetString() ?? "") : "";
        var title = p.TryGetProperty("title", out var tEl) ? (tEl.GetString() ?? "账号登录") : "账号登录";
        var mode = p.TryGetProperty("mode", out var mEl) && mEl.ValueKind == JsonValueKind.String ? (mEl.GetString() ?? "") : "";
        var isReader = string.Equals(mode, "reader", StringComparison.OrdinalIgnoreCase);
        var proxyUrl = p.TryGetProperty("proxyUrl", out var pEl) && pEl.ValueKind == JsonValueKind.String ? pEl.GetString() : null;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            return new { ok = false, message = "无效的登录网址" };
        }

        var doneTcs = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
        await OnUiAsync(async () =>
        {
            var darkBg = Color.FromArgb(14, 16, 21);
            var win = new Form
            {
                Text = isReader ? $"{title} · 阅读原帖" : $"{title} · 登录同步 Cookie",
                Width = 1040,
                Height = 740,
                BackColor = darkBg,
                StartPosition = FormStartPosition.CenterParent
            };
            var bar = new Panel
            {
                Dock = DockStyle.Top,
                Height = 48,
                BackColor = Color.FromArgb(22, 26, 36),
                Padding = new Padding(14, 8, 14, 8),
                Visible = !isReader
            };
            var tip = new Label
            {
                Text = "请在下方网页完成登录（支持账号密码、扫码或人机验证），完成后点击右侧按钮同步状态",
                ForeColor = Color.FromArgb(195, 204, 224),
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleLeft,
                Font = new Font("Microsoft YaHei UI", 9.5f)
            };
            var syncBtn = new Button
            {
                Text = "完成登录并同步 Cookie",
                Dock = DockStyle.Right,
                Width = 186,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(167, 139, 250),
                ForeColor = Color.FromArgb(26, 16, 51),
                Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            syncBtn.FlatAppearance.BorderSize = 0;
            bar.Controls.Add(tip);
            bar.Controls.Add(syncBtn);

            var wv = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = darkBg };
            win.Controls.Add(wv);
            win.Controls.Add(bar);

            bool completed = false;
            int lastSyncedCount = 0;
            string lastSyncedCookie = "";
            string lastSyncedHost = uri.Host;
            syncBtn.Click += async (_, _) =>
            {
                try
                {
                    if (wv.CoreWebView2 == null) return;
                    var curUrl = wv.CoreWebView2.Source ?? url;
                    var curUri = Uri.TryCreate(curUrl, UriKind.Absolute, out var cu) ? cu : uri;
                    var list = await wv.CoreWebView2.CookieManager.GetCookiesAsync(curUrl);
                    var cookieStr = string.Join("; ", list.Select(c => $"{c.Name}={c.Value}"));
                    var host = curUri.Host;
                    if (!string.IsNullOrWhiteSpace(cookieStr) && !string.IsNullOrEmpty(host))
                    {
                        _cfCookies[host] = cookieStr;
                        if (!string.Equals(uri.Host, host, StringComparison.OrdinalIgnoreCase))
                            _cfCookies[uri.Host] = cookieStr;
                        SaveSpaceCookies();
                    }
                    completed = true;
                    doneTcs.TrySetResult(new
                    {
                        ok = true,
                        url = curUrl,
                        host,
                        cookieCount = list.Count,
                        cookieHeader = cookieStr
                    });
                    win.Close();
                }
                catch (Exception ex)
                {
                    doneTcs.TrySetResult(new { ok = false, message = ex.Message });
                    win.Close();
                }
            };

            win.FormClosed += (_, _) =>
            {
                if (!completed)
                {
                    if (lastSyncedCount > 0)
                        doneTcs.TrySetResult(new { ok = true, url, host = lastSyncedHost, cookieCount = lastSyncedCount, cookieHeader = lastSyncedCookie });
                    else
                        doneTcs.TrySetResult(new { ok = false, cancelled = true });
                }
            };

            ShowModalBrowserWindow(win);
            try
            {
                var loginDir = Path.Combine(_paths.WebViewUserData, "login_sessions");
                Directory.CreateDirectory(loginDir);
                var args = string.IsNullOrWhiteSpace(proxyUrl)
                    ? "--disk-cache-size=33554432 --media-cache-size=16777216"
                    : $"--proxy-server={proxyUrl} --disk-cache-size=33554432 --media-cache-size=16777216";
                var env = await CoreWebView2Environment.CreateAsync(null, loginDir, new CoreWebView2EnvironmentOptions(args));
                await wv.EnsureCoreWebView2Async(env);
                ConfigurePopupWebView(wv.CoreWebView2);
                wv.CoreWebView2.NavigationCompleted += async (_, _) =>
                {
                    try
                    {
                        if (win.IsDisposed || wv.CoreWebView2 == null) return;
                        var curUrl = wv.CoreWebView2.Source ?? url;
                        var curUri = Uri.TryCreate(curUrl, UriKind.Absolute, out var cu) ? cu : uri;
                        var list = await wv.CoreWebView2.CookieManager.GetCookiesAsync(curUrl);
                        var cookieStr = string.Join("; ", list.Select(c => $"{c.Name}={c.Value}"));
                        if (!string.IsNullOrWhiteSpace(cookieStr) && !string.IsNullOrEmpty(curUri.Host))
                        {
                            _cfCookies[curUri.Host] = cookieStr;
                            if (!string.Equals(uri.Host, curUri.Host, StringComparison.OrdinalIgnoreCase))
                                _cfCookies[uri.Host] = cookieStr;
                            SaveSpaceCookies();
                            lastSyncedCount = list.Count;
                            lastSyncedCookie = cookieStr;
                            lastSyncedHost = curUri.Host;
                        }
                    }
                    catch { }
                };
                if (!win.IsDisposed)
                    wv.Source = uri;
            }
            catch (Exception ex)
            {
                if (!completed)
                {
                    completed = true;
                    doneTcs.TrySetResult(new { ok = false, message = ex.Message });
                    if (!win.IsDisposed) win.Close();
                }
            }
            return true;
        }).ConfigureAwait(false);

        return await doneTcs.Task.ConfigureAwait(false);
    }

    private object StorageSetDownloadDir(JsonElement p)
    {
        var dir = p.GetProperty("dir").GetString() ?? "";
        _paths.SetDownloadsDir(dir);
        return new { downloadDir = _paths.GetDownloadsDir() };
    }

    private string StorageExportBackup()
    {
        var dir = _paths.GetSpaceDir();
        var obj = new JsonObject { ["space"] = _paths.ActiveSpace, ["exportedAt"] = DateTimeOffset.UtcNow.ToString("O") };
        var files = new JsonObject();
        foreach (var f in Directory.GetFiles(dir, "*.json"))
        {
            files[Path.GetFileName(f)] = File.ReadAllText(f, Encoding.UTF8);
        }
        obj["files"] = files;
        return obj.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
    }

    private bool StorageImportBackup(JsonElement p)
    {
        var json = p.GetProperty("json").GetString() ?? "{}";
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("files", out var files)) return false;
        var dir = _paths.GetSpaceDir();
        foreach (var prop in files.EnumerateObject())
        {
            var target = Path.Combine(dir, Path.GetFileName(prop.Name));
            File.WriteAllText(target, prop.Value.GetString() ?? "{}", Encoding.UTF8);
        }
        return true;
    }

    // --- Dialogs ---
    private static object? DialogOpenFile(JsonElement p)
    {
        using var dlg = new OpenFileDialog
        {
            Filter = p.TryGetProperty("filter", out var f) ? f.GetString() ?? "All Files|*.*" : "All Files|*.*",
            Multiselect = p.TryGetProperty("multi", out var m) && m.GetBoolean()
        };
        if (dlg.ShowDialog() != DialogResult.OK) return null;
        var results = dlg.FileNames.Select(path =>
        {
            var rawBytes = File.ReadAllBytes(path);
            bool isMhtBin = rawBytes.Length >= 4 && rawBytes[0] == 0x4D && rawBytes[1] == 0x48 && rawBytes[2] == 0x54 && rawBytes[3] == 0x33;
            return new
            {
                path,
                name = Path.GetFileName(path),
                content = isMhtBin ? "MHTJS3." + Convert.ToBase64String(rawBytes) : Encoding.UTF8.GetString(rawBytes)
            };
        }).ToList();
        return results;
    }

    private static string? DialogSelectFolder()
    {
        using var dlg = new FolderBrowserDialog();
        return dlg.ShowDialog() == DialogResult.OK ? dlg.SelectedPath : null;
    }

    private static bool DialogSaveFile(JsonElement p)
    {
        var name = p.TryGetProperty("fileName", out var n) ? n.GetString() ?? "backup.json" : "backup.json";
        var content = p.GetProperty("content").GetString() ?? "";
        using var dlg = new SaveFileDialog { FileName = name, Filter = "JSON Files|*.json|All Files|*.*" };
        if (dlg.ShowDialog() != DialogResult.OK) return false;
        File.WriteAllText(dlg.FileName, content, Encoding.UTF8);
        return true;
    }

    // --- Downloads ---
    private static void ApplyDownloadHeaders(HttpRequestMessage req, Dictionary<string, string>? headers)
    {
        bool hasUa = false;
        if (headers != null)
        {
            foreach (var kv in headers)
            {
                if (string.IsNullOrWhiteSpace(kv.Key) || string.IsNullOrWhiteSpace(kv.Value)) continue;
                if (kv.Key.Equals("User-Agent", StringComparison.OrdinalIgnoreCase)) hasUa = true;
                req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
            }
        }
        if (!hasUa)
        {
            req.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
        }
    }

    private object StartDownload(JsonElement p)
    {
        var id = Guid.NewGuid().ToString("N")[..12];
        var title = p.GetProperty("title").GetString() ?? "video";
        var seriesTitle = p.TryGetProperty("seriesTitle", out var st) ? st.GetString() ?? "" : "";
        var episodeTitle = p.TryGetProperty("episodeTitle", out var et) ? et.GetString() ?? "" : "";
        var url = p.TryGetProperty("url", out var uEl) ? uEl.GetString() ?? "" : "";
        var manifest = p.TryGetProperty("manifest", out var mfEl) ? mfEl.GetString() : null;
        var baseUrl = p.TryGetProperty("baseUrl", out var buEl) ? buEl.GetString() : null;
        var poster = p.TryGetProperty("poster", out var po) ? po.GetString() ?? "" : "";

        var dlDir = _paths.GetDownloadsDir();
        Directory.CreateDirectory(dlDir);
        var safeTitle = string.Concat(title.Split(Path.GetInvalidFileNameChars())).Trim().TrimEnd('.');
        if (string.IsNullOrWhiteSpace(safeTitle)) safeTitle = "video";
        if (safeTitle.Length > 90) safeTitle = safeTitle[..90].TrimEnd();

        var isM3u8 = !string.IsNullOrWhiteSpace(manifest) || url.Contains(".m3u8", StringComparison.OrdinalIgnoreCase);
        var ext = isM3u8 ? ".ts" : (url.Contains(".mp3", StringComparison.OrdinalIgnoreCase) ? ".mp3" : ".mp4");
        var filePath = Path.Combine(dlDir, $"{safeTitle}_{id[..6]}{ext}");

        Dictionary<string, string>? headers = null;
        if (p.TryGetProperty("headers", out var hdrEl) && hdrEl.ValueKind == JsonValueKind.Object)
        {
            headers = new Dictionary<string, string>();
            foreach (var prop in hdrEl.EnumerateObject())
            {
                if (prop.Value.ValueKind == JsonValueKind.String)
                    headers[prop.Name] = prop.Value.GetString() ?? "";
            }
        }

        var entry = new DownloadEntry
        {
            Id = id,
            Title = title,
            SeriesTitle = seriesTitle,
            EpisodeTitle = episodeTitle,
            Url = url,
            Manifest = manifest,
            BaseUrl = baseUrl,
            FilePath = filePath,
            Poster = poster,
            Headers = headers,
            Status = "queued"
        };
        _downloads[id] = entry;
        EnqueueDownloadWorker(entry);
        return SerializeDownload(entry);
    }

    private void EnqueueDownloadWorker(DownloadEntry entry)
    {
        entry.Status = "queued";
        entry.Error = null;
        entry.SpeedBytesPerSec = 0;
        SendEvent("download.progress", SerializeDownload(entry));

        _ = Task.Run(async () =>
        {
            bool acquired = false;
            try
            {
                await _downloadQueueSem.WaitAsync(entry.Cts.Token).ConfigureAwait(false);
                acquired = true;

                entry.Status = "downloading";
                entry.SpeedBytesPerSec = 0;
                SendEvent("download.progress", SerializeDownload(entry));

                if (!string.IsNullOrWhiteSpace(entry.Manifest))
                {
                    await DownloadM3u8SegmentsAsync(entry, entry.Manifest, string.IsNullOrWhiteSpace(entry.BaseUrl) ? entry.Url : entry.BaseUrl!).ConfigureAwait(false);
                }
                else if (entry.Url.Contains(".m3u8", StringComparison.OrdinalIgnoreCase))
                {
                    await DownloadM3u8Async(entry).ConfigureAwait(false);
                }
                else
                {
                    using var req = new HttpRequestMessage(HttpMethod.Get, entry.Url);
                    ApplyDownloadHeaders(req, entry.Headers);
                    using var hdrCts = CancellationTokenSource.CreateLinkedTokenSource(entry.Cts.Token);
                    hdrCts.CancelAfter(TimeSpan.FromSeconds(25));
                    using var res = await _downloadHttp.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, hdrCts.Token).ConfigureAwait(false);
                    res.EnsureSuccessStatusCode();
                    var ct = res.Content.Headers.ContentType?.MediaType ?? "";
                    if (ct.Contains("mpegurl", StringComparison.OrdinalIgnoreCase))
                    {
                        var text = await res.Content.ReadAsStringAsync(entry.Cts.Token).ConfigureAwait(false);
                        await DownloadM3u8SegmentsAsync(entry, text, entry.Url).ConfigureAwait(false);
                    }
                    else
                    {
                        entry.TotalBytes = res.Content.Headers.ContentLength ?? 0;
                        entry.ReceivedBytes = 0;
                        await using var stream = await res.Content.ReadAsStreamAsync(entry.Cts.Token).ConfigureAwait(false);
                        await using var fs = new FileStream(entry.FilePath, FileMode.Create, FileAccess.Write, FileShare.Read);
                        var buf = new byte[65536];
                        int read;
                        var sw = Stopwatch.StartNew();
                        long lastNotifyMs = 0;
                        long lastBytes = 0;
                        while ((read = await stream.ReadAsync(buf, entry.Cts.Token).ConfigureAwait(false)) > 0)
                        {
                            await fs.WriteAsync(buf.AsMemory(0, read), entry.Cts.Token).ConfigureAwait(false);
                            entry.ReceivedBytes += read;
                            var elapsedMs = sw.ElapsedMilliseconds;
                            if (elapsedMs - lastNotifyMs >= 350)
                            {
                                var dtMs = Math.Max(1, elapsedMs - lastNotifyMs);
                                entry.SpeedBytesPerSec = (entry.ReceivedBytes - lastBytes) * 1000 / dtMs;
                                lastBytes = entry.ReceivedBytes;
                                lastNotifyMs = elapsedMs;
                                SendEvent("download.progress", SerializeDownload(entry));
                            }
                        }
                    }
                }

                entry.SpeedBytesPerSec = 0;
                if (entry.TotalBytes <= 0) entry.TotalBytes = entry.ReceivedBytes;
                entry.Status = "completed";
                SendEvent("download.progress", SerializeDownload(entry));
            }
            catch (OperationCanceledException)
            {
                entry.SpeedBytesPerSec = 0;
                if (entry.Status != "paused")
                    entry.Status = "cancelled";
                SendEvent("download.progress", SerializeDownload(entry));
            }
            catch (Exception ex)
            {
                entry.SpeedBytesPerSec = 0;
                entry.Status = "failed";
                entry.Error = ex.Message;
                SendEvent("download.progress", SerializeDownload(entry));
            }
            finally
            {
                entry.SpeedBytesPerSec = 0;
                if (acquired) _downloadQueueSem.Release();
            }
        });
    }

    private async Task<string> DownloadTextWithHeadersAsync(string url, Dictionary<string, string>? headers, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        ApplyDownloadHeaders(req, headers);
        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        reqCts.CancelAfter(TimeSpan.FromSeconds(25));
        using var res = await _downloadHttp.SendAsync(req, reqCts.Token).ConfigureAwait(false);
        res.EnsureSuccessStatusCode();
        return await res.Content.ReadAsStringAsync(reqCts.Token).ConfigureAwait(false);
    }

    private async Task<byte[]> DownloadBytesWithHeadersAsync(string url, Dictionary<string, string>? headers, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        ApplyDownloadHeaders(req, headers);
        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        reqCts.CancelAfter(TimeSpan.FromSeconds(25));
        using var res = await _downloadHttp.SendAsync(req, reqCts.Token).ConfigureAwait(false);
        res.EnsureSuccessStatusCode();
        return await res.Content.ReadAsByteArrayAsync(reqCts.Token).ConfigureAwait(false);
    }

    private async Task DownloadM3u8Async(DownloadEntry entry)
    {
        var manifest = await DownloadTextWithHeadersAsync(entry.Url, entry.Headers, entry.Cts.Token).ConfigureAwait(false);
        await DownloadM3u8SegmentsAsync(entry, manifest, entry.Url).ConfigureAwait(false);
    }

    private async Task DownloadM3u8SegmentsAsync(DownloadEntry entry, string manifest, string baseUrl)
    {
        var baseUri = new Uri(baseUrl);
        var lines = manifest.Replace("\r\n", "\n").Split('\n').Select(l => l.Trim()).Where(l => !string.IsNullOrEmpty(l)).ToList();

        // If master playlist, pick highest-bandwidth variant or first variant stream
        var variant = lines.FirstOrDefault(l => !l.StartsWith("#") && l.Contains(".m3u8", StringComparison.OrdinalIgnoreCase));
        if (variant != null && Uri.TryCreate(baseUri, variant, out var subUri))
        {
            baseUri = subUri;
            var subText = await DownloadTextWithHeadersAsync(subUri.ToString(), entry.Headers, entry.Cts.Token).ConfigureAwait(false);
            lines = subText.Replace("\r\n", "\n").Split('\n').Select(l => l.Trim()).Where(l => !string.IsNullOrEmpty(l)).ToList();
        }

        var segUrls = lines.Where(l => !l.StartsWith("#")).Select(l => Uri.TryCreate(baseUri, l, out var u) ? u.ToString() : l).ToList();
        if (segUrls.Count == 0)
            throw new InvalidOperationException("M3U8 分片列表为空");

        long mediaSeq = 0;
        var seqLine = lines.FirstOrDefault(l => l.StartsWith("#EXT-X-MEDIA-SEQUENCE:", StringComparison.OrdinalIgnoreCase));
        if (seqLine != null)
        {
            _ = long.TryParse(seqLine["#EXT-X-MEDIA-SEQUENCE:".Length..].Trim(), out mediaSeq);
        }

        byte[]? aesKey = null;
        byte[]? aesIv = null;
        var keyLine = lines.FirstOrDefault(l => l.StartsWith("#EXT-X-KEY:", StringComparison.OrdinalIgnoreCase) && l.Contains("AES-128", StringComparison.OrdinalIgnoreCase));
        if (keyLine != null)
        {
            var uriIdx = keyLine.IndexOf("URI=\"", StringComparison.OrdinalIgnoreCase);
            if (uriIdx >= 0)
            {
                var uriEnd = keyLine.IndexOf('"', uriIdx + 5);
                if (uriEnd > uriIdx + 5 && Uri.TryCreate(baseUri, keyLine[(uriIdx + 5)..uriEnd], out var keyUri))
                {
                    aesKey = await DownloadBytesWithHeadersAsync(keyUri.ToString(), entry.Headers, entry.Cts.Token).ConfigureAwait(false);
                }
            }
            var ivIdx = keyLine.IndexOf("IV=0x", StringComparison.OrdinalIgnoreCase);
            if (ivIdx >= 0 && keyLine.Length >= ivIdx + 37)
            {
                try { aesIv = Convert.FromHexString(keyLine.Substring(ivIdx + 5, 32)); } catch { }
            }
        }

        entry.TotalSegments = segUrls.Count;
        entry.DoneSegments = 0;
        entry.ReceivedBytes = 0;
        entry.TotalBytes = 0;
        SendEvent("download.progress", SerializeDownload(entry));

        async Task<byte[]> FetchAndDecryptSegmentAsync(int segIdx)
        {
            byte[] raw;
            try
            {
                raw = await DownloadBytesWithHeadersAsync(segUrls[segIdx], entry.Headers, entry.Cts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) { throw; }
            catch
            {
                await Task.Delay(400, entry.Cts.Token).ConfigureAwait(false);
                raw = await DownloadBytesWithHeadersAsync(segUrls[segIdx], entry.Headers, entry.Cts.Token).ConfigureAwait(false);
            }

            if (aesKey != null && aesKey.Length == 16)
            {
                byte[] iv;
                if (aesIv != null && aesIv.Length == 16)
                {
                    iv = aesIv;
                }
                else
                {
                    iv = new byte[16];
                    var seqBytes = BitConverter.GetBytes(mediaSeq + segIdx);
                    if (BitConverter.IsLittleEndian) Array.Reverse(seqBytes);
                    Buffer.BlockCopy(seqBytes, 0, iv, 8, 8);
                }
                using var aes = Aes.Create();
                aes.Key = aesKey;
                aes.IV = iv;
                aes.Mode = CipherMode.CBC;
                aes.Padding = PaddingMode.PKCS7;
                using var dec = aes.CreateDecryptor();
                raw = dec.TransformFinalBlock(raw, 0, raw.Length);
            }
            return raw;
        }

        await using var fs = new FileStream(entry.FilePath, FileMode.Create, FileAccess.Write, FileShare.Read);
        const int MaxConcurrency = 6;
        var window = new Queue<Task<byte[]>>(MaxConcurrency);
        int nextStart = 0;
        int initialCount = Math.Min(MaxConcurrency, segUrls.Count);
        for (int k = 0; k < initialCount; k++)
        {
            window.Enqueue(FetchAndDecryptSegmentAsync(nextStart++));
        }

        var sw = Stopwatch.StartNew();
        long lastNotifyMs = 0;
        long lastBytes = 0;

        for (int i = 0; i < segUrls.Count; i++)
        {
            entry.Cts.Token.ThrowIfCancellationRequested();
            var segTask = window.Dequeue();
            if (nextStart < segUrls.Count)
            {
                window.Enqueue(FetchAndDecryptSegmentAsync(nextStart++));
            }
            var bytes = await segTask.ConfigureAwait(false);
            await fs.WriteAsync(bytes, entry.Cts.Token).ConfigureAwait(false);
            entry.ReceivedBytes += bytes.Length;
            entry.DoneSegments = i + 1;

            var elapsedMs = sw.ElapsedMilliseconds;
            if (elapsedMs - lastNotifyMs >= 350 || i == segUrls.Count - 1)
            {
                var dtMs = Math.Max(1, elapsedMs - lastNotifyMs);
                entry.SpeedBytesPerSec = (entry.ReceivedBytes - lastBytes) * 1000 / dtMs;
                lastBytes = entry.ReceivedBytes;
                lastNotifyMs = elapsedMs;
                SendEvent("download.progress", SerializeDownload(entry));
            }
        }
        entry.TotalBytes = entry.ReceivedBytes;
        entry.SpeedBytesPerSec = 0;
    }

    private bool PauseDownload(JsonElement p)
    {
        var id = p.GetProperty("id").GetString() ?? "";
        if (_downloads.TryGetValue(id, out var e))
        {
            e.Status = "paused";
            e.SpeedBytesPerSec = 0;
            e.Cts.Cancel();
            SendEvent("download.progress", SerializeDownload(e));
            return true;
        }
        return false;
    }

    private object? ResumeDownload(JsonElement p)
    {
        var id = p.GetProperty("id").GetString() ?? "";
        if (!_downloads.TryGetValue(id, out var old)) return null;
        if (old.Status is "downloading" or "queued") return SerializeDownload(old);
        old.Cts = new CancellationTokenSource();
        old.ReceivedBytes = 0;
        old.DoneSegments = 0;
        old.TotalSegments = 0;
        EnqueueDownloadWorker(old);
        return SerializeDownload(old);
    }

    private int ClearCompletedDownloads()
    {
        var doneIds = _downloads.Values.Where(d => d.Status == "completed").Select(d => d.Id).ToList();
        foreach (var id in doneIds) _downloads.TryRemove(id, out _);
        return doneIds.Count;
    }

    private int ScanLocalDownloads()
    {
        var dir = _paths.GetDownloadsDir();
        if (!Directory.Exists(dir)) return 0;
        int added = 0;
        var existing = new HashSet<string>(_downloads.Values.Select(d => d.FilePath), StringComparer.OrdinalIgnoreCase);
        foreach (var f in Directory.GetFiles(dir))
        {
            if (existing.Contains(f)) continue;
            var ext = Path.GetExtension(f).ToLowerInvariant();
            if (ext is not (".mp4" or ".ts" or ".mkv" or ".mp3" or ".m4a")) continue;
            var fi = new FileInfo(f);
            var id = Guid.NewGuid().ToString("N")[..12];
            var rawName = Path.GetFileNameWithoutExtension(f);
            var cleanName = System.Text.RegularExpressions.Regex.Replace(rawName, "_[0-9a-fA-F]{6}$", "");
            var sepIdx = cleanName.LastIndexOf('_');
            var seriesTitle = sepIdx > 0 ? cleanName[..sepIdx] : "";
            var epTitle = sepIdx > 0 ? cleanName[(sepIdx + 1)..] : cleanName;
            _downloads[id] = new DownloadEntry
            {
                Id = id,
                Title = cleanName,
                SeriesTitle = seriesTitle,
                EpisodeTitle = epTitle,
                Url = "",
                FilePath = f,
                Status = "completed",
                ReceivedBytes = fi.Length,
                TotalBytes = fi.Length
            };
            added++;
        }
        return added;
    }

    private async Task<bool> MpvPlayAsync(JsonElement p)
    {
        if (!_mpv.IsAvailable) return false;
        var url = p.GetProperty("url").GetString() ?? "";
        var hwdec = !p.TryGetProperty("hwdec", out var hw) || hw.GetBoolean();
        var isLive = p.TryGetProperty("isLive", out var lv) && lv.GetBoolean();
        double startSec = p.TryGetProperty("startSec", out var ss) ? ss.GetDouble() : 0;
        var voMode = p.TryGetProperty("voMode", out var vm) ? (vm.GetString() ?? "auto") : "auto";
        var preferDedicated = !p.TryGetProperty("preferDedicatedGpu", out var pd) || pd.GetBoolean();
        var decryptionKey = p.TryGetProperty("decryptionKey", out var dk) ? dk.GetString() : null;
        var audioUrl = p.TryGetProperty("audioUrl", out var au) ? au.GetString() : null;
        Dictionary<string, string>? hdrs = null;
        if (p.TryGetProperty("headers", out var hEl) && hEl.ValueKind == JsonValueKind.Object)
        {
            hdrs = new Dictionary<string, string>();
            foreach (var prop in hEl.EnumerateObject())
                if (prop.Value.ValueKind == JsonValueKind.String) hdrs[prop.Name] = prop.Value.GetString() ?? "";
        }

        var hwnd = OnUi(() =>
        {
            if (_mpvPanel.Dock != DockStyle.Fill)
                _mpvPanel.Dock = DockStyle.Fill;
            _mpvPanel.Visible = true;
            _mpvPanel.BringToFront();
            _webView.DefaultBackgroundColor = Color.Transparent;
            return _mpvPanel.Handle;
        });

        var played = await Task.Run(() => _mpv.Play(hwnd, url, hdrs, hwdec, startSec, isLive, voMode, preferDedicated, decryptionKey, audioUrl)).ConfigureAwait(false);
        return OnUi(() =>
        {
            try
            {
                EnsureMpvOverlay();
                SyncMpvOverlay();
            }
            catch { }
            return played;
        });
    }

    private void EnsureMpvOverlay()
    {
        if (_mpvOverlay != null) return;
        _mpvOverlay = new MpvOverlayWindow(_form, (action, value) =>
        {
            if (action == "winMin")
            {
                OnUi(() => { _form.WindowState = FormWindowState.Minimized; return true; });
                return;
            }
            if (action == "winClose")
            {
                OnUi(() => { _form.Close(); return true; });
                return;
            }
            if (action == "winMax")
            {
                OnUi(() =>
                {
                    if (_form is MainForm mf)
                    {
                        bool maximized = mf.ToggleMaximizeOrRestore();
                        _mpvOverlay?.SetMiniPipMode(mf.IsMiniPip);
                        SyncMpvOverlay();
                        _mpvOverlay?.EnsureOnTopAndWake();
                        _form.BeginInvoke(() =>
                        {
                            SyncMpvOverlay();
                            _mpvOverlay?.EnsureOnTopAndWake();
                        });
                        SendEvent("window.stateChanged", new
                        {
                            maximized,
                            fullscreen = mf.IsFullscreen,
                            topMost = mf.IsMiniPip
                        });
                    }
                    else
                    {
                        _form.WindowState = _form.WindowState == FormWindowState.Maximized
                            ? FormWindowState.Normal
                            : FormWindowState.Maximized;
                        SyncMpvOverlay();
                        _mpvOverlay?.EnsureOnTopAndWake();
                    }
                    return true;
                });
                return;
            }
            if (action == "exitPip")
            {
                OnUi(() =>
                {
                    (_form as MainForm)?.SetMiniPip(false);
                    _mpvOverlay?.SetMiniPipMode(false);
                    SyncMpvOverlay();
                    SendEvent("window.stateChanged", new
                    {
                        maximized = _form.WindowState == FormWindowState.Maximized,
                        fullscreen = (_form as MainForm)?.IsFullscreen ?? false,
                        topMost = false
                    });
                    return true;
                });
                return;
            }
            if (action == "escape" && _form is MainForm mfPip && mfPip.IsMiniPip)
            {
                OnUi(() =>
                {
                    mfPip.SetMiniPip(false);
                    _mpvOverlay?.SetMiniPipMode(false);
                    SyncMpvOverlay();
                    SendEvent("window.stateChanged", new
                    {
                        maximized = _form.WindowState == FormWindowState.Maximized,
                        fullscreen = mfPip.IsFullscreen,
                        topMost = false
                    });
                    return true;
                });
                return;
            }
            if (action == "seekDelta" && value is double deltaSec)
            {
                _ = Task.Run(() => _mpv.SeekRelative(deltaSec));
                SendEvent("mpv.action", new { action = "seekDeltaSynced", value = deltaSec });
                return;
            }
            if (action == "seekExact" && value is double targetSec)
            {
                _ = Task.Run(() => _mpv.Seek(targetSec, true));
                SendEvent("mpv.action", new { action = "seekSynced", value = targetSec });
                return;
            }
            SendEvent("mpv.action", new { action, value });
        });
    }

    internal IntPtr GetOverlayHandleForSync()
    {
        if (_mpvOverlay == null || !_mpvPanel.Visible || !_mpvOverlay.IsVisible) return IntPtr.Zero;
        return _mpvOverlay.GetHwnd();
    }

    internal void MarkOverlaySyncedBounds(Rectangle r) => _mpvOverlay?.MarkSyncedRect(r);

    internal void BeginFullscreenOverlayTransition() => _mpvOverlay?.BeginFullscreenTransition();

    internal void EndFullscreenOverlayTransition() => _mpvOverlay?.EndFullscreenTransition();

    internal void SyncMpvOverlay()
    {
        if (_mpvOverlay == null) return;
        if (_form is MainForm mf && mf.InFullscreenTransition) return;
        bool show = _mpvPanel.Visible && _form.Visible && _form.WindowState != FormWindowState.Minimized;
        var isPip = (_form as MainForm)?.IsMiniPip ?? false;
        _mpvOverlay.SetMiniPipMode(isPip);
        _mpvOverlay.SyncToTarget(_mpvPanel, show);
    }

    private static object GetGpuInfoJson()
    {
        var g = GpuDetector.Detect();
        return new
        {
            gpus = g.Gpus,
            hasNvidiaRtx = g.HasNvidiaRtx,
            nvidiaAdapterName = g.NvidiaAdapterName,
            hasDedicatedGpu = g.HasDedicatedGpu,
            summary = g.Summary
        };
    }

    private bool MpvSetVideoLayout(JsonElement p)
    {
        var fillMode = p.TryGetProperty("fillMode", out var fm) ? (fm.GetString() ?? "fit") : "fit";
        var aspectOverride = p.TryGetProperty("aspectOverride", out var ao) ? (ao.GetString() ?? "auto") : "auto";
        var zoom = p.TryGetProperty("zoom", out var zm) ? zm.GetDouble() : 0.0;
        _mpv.SetVideoLayout(fillMode, aspectOverride, zoom);
        return true;
    }

    private bool MpvSetVideoEq(JsonElement p)
    {
        int br = p.TryGetProperty("brightness", out var bEl) ? bEl.GetInt32() : 0;
        int ct = p.TryGetProperty("contrast", out var cEl) ? cEl.GetInt32() : 0;
        int st = p.TryGetProperty("saturation", out var sEl) ? sEl.GetInt32() : 0;
        _mpv.SetVideoEq(br, ct, st);
        return true;
    }

    private bool MpvSetBounds(JsonElement p)
    {
        if (!((_form as MainForm)?.IsDrawerExpanded ?? false) && _mpvPanel.Dock != DockStyle.Fill)
            _mpvPanel.Dock = DockStyle.Fill;
        if (_mpvPanel.Visible)
        {
            _mpvPanel.BringToFront();
            SyncMpvOverlay();
        }
        return true;
    }

    private bool MpvSetEnhance(JsonElement p)
    {
        var preset = p.TryGetProperty("preset", out var pr) ? (pr.GetString() ?? "raw") : "raw";
        var deband = p.TryGetProperty("deband", out var db) && db.GetBoolean();
        var rtxHdr = p.TryGetProperty("rtxHdr", out var rh) && rh.GetBoolean();
        var interpolation = p.TryGetProperty("interpolation", out var ip) && ip.GetBoolean();
        _mpv.ApplyEnhance(preset, deband, rtxHdr, interpolation);
        return true;
    }

    private bool MpvSetAudioEnhance(JsonElement p)
    {
        var mode = p.TryGetProperty("mode", out var m) ? (m.GetString() ?? "off") : "off";
        var boost = p.TryGetProperty("boost", out var b) ? b.GetInt32() : 100;
        var vol = p.TryGetProperty("volume", out var v) ? v.GetDouble() : 1.0;
        _mpv.ApplyAudioEnhance(mode, boost, vol);
        return true;
    }

    private string? PickLosslessScalingExe()
    {
        using var dlg = new OpenFileDialog
        {
            Title = "选择 LosslessScaling.exe",
            Filter = "LosslessScaling.exe|LosslessScaling.exe|可执行文件 (*.exe)|*.exe",
            CheckFileExists = true
        };
        return dlg.ShowDialog(_form) == DialogResult.OK ? dlg.FileName : null;
    }

    private bool MpvStopLosslessScaling()
    {
        LosslessScalingService.StopIfActive(_form);
        return true;
    }

    private bool MpvSetVisible(JsonElement p)
    {
        bool vis = !p.TryGetProperty("visible", out var vp) || vp.GetBoolean();
        (_form as MainForm)?.SetMpvPlaybackActive(vis);
        _mpvPanel.Visible = vis;
        if (vis) _mpvPanel.BringToFront();
        else _mpvPanel.SendToBack();
        SyncMpvOverlay();
        if (vis && _mpvOverlay != null && _mpvOverlay.IsVisible)
            _mpvOverlay.Focus();
        return true;
    }

    private bool MpvPauseOffUi(JsonElement payload)
    {
        _mpv.SetPause(payload.TryGetProperty("paused", out var pv) && pv.GetBoolean());
        return true;
    }

    private bool MpvSeekOffUi(JsonElement payload)
    {
        bool exact = payload.TryGetProperty("exact", out var ex) && ex.GetBoolean();
        _mpv.Seek(payload.GetProperty("seconds").GetDouble(), exact);
        return true;
    }

    private bool MpvSetPropOffUi(JsonElement payload)
    {
        _mpv.SetProp(payload.GetProperty("name").GetString() ?? "", payload.GetProperty("value").GetString() ?? "");
        return true;
    }

    private bool MpvSetTrackOffUi(JsonElement payload)
    {
        _mpv.SetTrack(payload.GetProperty("type").GetString() ?? "", payload.GetProperty("id").GetString() ?? "");
        return true;
    }

    private bool MpvStopOffUi()
    {
        var gen = _mpv.PlayGeneration;
        OnUi(() => MpvHideAfterStop());
        _ = Task.Run(() =>
        {
            try { _mpv.Stop(gen); } catch { }
        });
        return true;
    }

    private bool MpvHideAfterStop()
    {
        LosslessScalingService.StopIfActive(_form);
        if (!_form.IsDisposed && _form.Visible) _form.Activate();
        if (_form is MainForm mf)
        {
            mf.SetDrawerExpanded(false);
            mf.SetMiniPip(false);
            mf.SetMpvPlaybackActive(false);
        }
        _mpvPanel.Visible = false;
        _mpvPanel.SendToBack();
        _webView.DefaultBackgroundColor = Color.FromArgb(14, 16, 21);
        _mpvOverlay?.ResetSessionUi();
        SyncMpvOverlay();
        if (!_form.IsDisposed && _form.Visible) _form.Activate();
        return true;
    }

    private bool MpvStop()
    {
        _mpv.Stop();
        return MpvHideAfterStop();
    }

    private static long DirSizeBytes(string path)
    {
        if (!Directory.Exists(path)) return 0;
        long total = 0;
        try
        {
            foreach (var f in Directory.GetFiles(path, "*", SearchOption.AllDirectories))
            {
                try { total += new FileInfo(f).Length; } catch { }
            }
        }
        catch { }
        return total;
    }

    private static long FileSizeByPattern(string dir, string pattern)
    {
        if (!Directory.Exists(dir)) return 0;
        long total = 0;
        try
        {
            foreach (var f in Directory.GetFiles(dir, pattern, SearchOption.TopDirectoryOnly))
            {
                try { total += new FileInfo(f).Length; } catch { }
            }
        }
        catch { }
        return total;
    }

    private object CacheGetUsage()
    {
        var webDefault = Path.Combine(_paths.WebViewUserData, "EBWebView", "Default");
        long webMainBytes = DirSizeBytes(Path.Combine(webDefault, "Cache"))
            + DirSizeBytes(Path.Combine(webDefault, "Code Cache"));
        long webAuxBytes = DirSizeBytes(Path.Combine(_paths.WebViewUserData, "cf_solver"));
        var spaceDir = _paths.GetSpaceDir();
        long apiDiskBytes = FileSizeByPattern(spaceDir, "discover_cache*.json");
        long artworkBytes = FileSizeByPattern(spaceDir, "artwork_cache*.json");
        long totalBytes = webMainBytes + webAuxBytes + apiDiskBytes + artworkBytes;

        return new
        {
            usedMb = Math.Round((webMainBytes + webAuxBytes) / 1048576.0, 1),
            webMainMb = Math.Round(webMainBytes / 1048576.0, 1),
            webAuxMb = Math.Round(webAuxBytes / 1048576.0, 1),
            apiDiskKb = Math.Round(apiDiskBytes / 1024.0, 1),
            artworkKb = Math.Round(artworkBytes / 1024.0, 1),
            totalMb = Math.Round(totalBytes / 1048576.0, 2)
        };
    }

    private async Task<object> CacheClearAsync(JsonElement p)
    {
        var scope = p.ValueKind == JsonValueKind.Object && p.TryGetProperty("scope", out var sc)
            ? (sc.GetString() ?? "disk")
            : "disk";

        if (scope == "disk" || scope == "all")
        {
            var tcs = new TaskCompletionSource<bool>();
            try
            {
                _form.BeginInvoke(async () =>
                {
                    try
                    {
                        if (_webView.CoreWebView2?.Profile != null)
                        {
                            await _webView.CoreWebView2.Profile.ClearBrowsingDataAsync(
                                CoreWebView2BrowsingDataKinds.DiskCache | CoreWebView2BrowsingDataKinds.CacheStorage);
                        }
                    }
                    catch { }
                    finally { tcs.TrySetResult(true); }
                });
                await Task.WhenAny(tcs.Task, Task.Delay(5000)).ConfigureAwait(false);
            }
            catch { }

            var auxDir = Path.Combine(_paths.WebViewUserData, "cf_solver");
            if (Directory.Exists(auxDir))
            {
                try
                {
                    foreach (var f in Directory.GetFiles(auxDir, "*", SearchOption.AllDirectories))
                    {
                        try { File.Delete(f); } catch { }
                    }
                }
                catch { }
            }
        }

        if (scope == "api" || scope == "all")
        {
            var spaceDir = _paths.GetSpaceDir();
            if (Directory.Exists(spaceDir))
            {
                try
                {
                    foreach (var f in Directory.GetFiles(spaceDir, "discover_cache*.json", SearchOption.TopDirectoryOnly))
                    {
                        try { File.Delete(f); } catch { }
                    }
                }
                catch { }
            }
        }

        return CacheGetUsage();
    }

    private string DecryptScript(JsonElement p)
    {
        var raw = (p.GetProperty("text").GetString() ?? "").Trim();
        if (!raw.StartsWith("MHTJS3.", StringComparison.Ordinal)) return raw;
        var payload = Convert.FromBase64String(raw[7..]);
        return MhtCryptoEngine.DecryptV3(payload);
    }

    private bool RemoveDownload(JsonElement p)
    {
        var id = p.GetProperty("id").GetString() ?? "";
        if (_downloads.TryRemove(id, out var e))
        {
            e.Cts.Cancel();
            try { if (File.Exists(e.FilePath)) File.Delete(e.FilePath); } catch { }
            return true;
        }
        return false;
    }

    private object ListDownloads() => _downloads.Values.OrderByDescending(d => d.CreatedAtMs).Select(SerializeDownload).ToList();

    private bool CancelDownload(JsonElement p)
    {
        var id = p.GetProperty("id").GetString() ?? "";
        if (_downloads.TryGetValue(id, out var e)) { e.Cts.Cancel(); return true; }
        return false;
    }

    private bool OpenDownloadFolder()
    {
        Process.Start(new ProcessStartInfo { FileName = _paths.GetDownloadsDir(), UseShellExecute = true });
        return true;
    }

    private object SerializeDownload(DownloadEntry e) => new
    {
        id = e.Id,
        title = e.Title,
        seriesTitle = e.SeriesTitle,
        episodeTitle = e.EpisodeTitle,
        url = e.Url,
        filePath = e.FilePath,
        localUrl = $"{_proxy.BaseUrl}/localfile?path={Uri.EscapeDataString(e.FilePath)}",
        poster = e.Poster,
        status = e.Status,
        receivedBytes = e.ReceivedBytes,
        totalBytes = e.TotalBytes,
        speedBytesPerSec = e.SpeedBytesPerSec,
        doneSegments = e.DoneSegments,
        totalSegments = e.TotalSegments,
        createdAtMs = e.CreatedAtMs,
        error = e.Error
    };

    // --- BrowserSession + web-media-observer.js ---
    private string OpenBrowserSession(JsonElement p)
    {
        var url = p.TryGetProperty("url", out var uProp) ? (uProp.GetString() ?? "") : "";
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            return "";
        }

        var title = p.TryGetProperty("title", out var t) ? t.GetString() ?? "莓好时光" : "莓好时光";
        var sessionId = Guid.NewGuid().ToString("N")[..10];
        var darkBg = System.Drawing.Color.FromArgb(13, 15, 20);

        var win = new Form
        {
            Text = title,
            Width = 1100,
            Height = 720,
            BackColor = darkBg,
            StartPosition = FormStartPosition.CenterParent
        };
        var wv = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = darkBg
        };
        win.Controls.Add(wv);
        _browserSessions[sessionId] = win;
        win.FormClosed += (_, _) => _browserSessions.TryRemove(sessionId, out _);

        _ = InitSessionWebViewAsync(win, wv, url, sessionId);
        ShowModalBrowserWindow(win);
        return sessionId;
    }

    private async Task InitSessionWebViewAsync(Form win, WebView2 wv, string url, string sessionId)
    {
        try
        {
            var sessionUserData = Path.Combine(_paths.WebViewUserData, "sessions");
            Directory.CreateDirectory(sessionUserData);
            var env = await CoreWebView2Environment.CreateAsync(null, sessionUserData);
            await wv.EnsureCoreWebView2Async(env);
            ConfigurePopupWebView(wv.CoreWebView2);
            if (win.IsDisposed) return;

            var observerPath = Path.Combine(_paths.WwwRoot, "assets", "runtime", "web-media-observer.js");
            if (File.Exists(observerPath))
            {
                var script = await File.ReadAllTextAsync(observerPath, Encoding.UTF8);
                script = script.Replace("__MH_CHANNEL__", "mhSession").Replace("__MH_TOKEN__", sessionId);
                await wv.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(script);
            }
            wv.CoreWebView2.WebMessageReceived += (_, args) =>
            {
                SendEvent("browserSession.media", new { sessionId, payload = args.TryGetWebMessageAsString() });
            };
            wv.Source = new Uri(url);
        }
        catch
        {
            _browserSessions.TryRemove(sessionId, out _);
            if (!win.IsDisposed)
            {
                try { win.Close(); } catch { }
            }
        }
    }

    private bool CloseBrowserSession(JsonElement p)
    {
        var id = p.GetProperty("sessionId").GetString() ?? "";
        if (_browserSessions.TryRemove(id, out var win))
        {
            win.Close();
            return true;
        }
        return false;
    }

    private static bool OpenExternal(JsonElement p)
    {
        var url = p.GetProperty("url").GetString() ?? "";
        if (Uri.TryCreate(url, UriKind.Absolute, out _))
            Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
        return true;
    }

    private static string GetCurrentAppVersion()
    {
        var v = typeof(MainForm).Assembly.GetName().Version;
        return v == null ? "1.0.0" : $"{v.Major}.{v.Minor}.{Math.Max(0, v.Build)}";
    }

    private static bool IsNewerVersion(string latestStr, string currentStr)
    {
        static Version NormalizeVer(string s)
        {
            var clean = s.Trim().TrimStart('v', 'V').Split('-', '+')[0];
            if (Version.TryParse(clean, out var parsed))
            {
                return new Version(parsed.Major, Math.Max(0, parsed.Minor), Math.Max(0, parsed.Build), Math.Max(0, parsed.Revision));
            }
            return new Version(0, 0, 0, 0);
        }
        return NormalizeVer(latestStr) > NormalizeVer(currentStr);
    }

    private HttpClient CreateUpdaterHttpClient(string? proxyUrl, TimeSpan timeout)
    {
        var handler = new HttpClientHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            AllowAutoRedirect = true,
            ServerCertificateCustomValidationCallback = (_, _, _, _) => true
        };
        if (!string.IsNullOrWhiteSpace(proxyUrl))
        {
            handler.Proxy = new WebProxy(proxyUrl);
            handler.UseProxy = true;
        }
        var client = new HttpClient(handler) { Timeout = timeout };
        client.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", "MeiHaoTime-Updater/1.0");
        client.DefaultRequestHeaders.TryAddWithoutValidation("Accept", "application/vnd.github+json");
        return client;
    }

    private async Task<HttpResponseMessage> SendWithProxyFallbackAsync(string url, string? explicitProxy, TimeSpan timeout, HttpCompletionOption completionOption)
    {
        if (!string.IsNullOrWhiteSpace(explicitProxy))
        {
            using var client = CreateUpdaterHttpClient(explicitProxy, timeout);
            return await client.GetAsync(url, completionOption).ConfigureAwait(false);
        }
        try
        {
            using var directClient = CreateUpdaterHttpClient(null, timeout);
            return await directClient.GetAsync(url, completionOption).ConfigureAwait(false);
        }
        catch
        {
            var detected = await DetectLocalProxyAsync().ConfigureAwait(false);
            if (string.IsNullOrWhiteSpace(detected)) throw;
            using var proxyClient = CreateUpdaterHttpClient(detected, timeout);
            return await proxyClient.GetAsync(url, completionOption).ConfigureAwait(false);
        }
    }

    private async Task<object> CheckAppUpdateAsync(JsonElement payload)
    {
        string currentVersion = GetCurrentAppVersion();
        string? explicitProxy = payload.ValueKind == JsonValueKind.Object &&
                                payload.TryGetProperty("proxyUrl", out var prEl) &&
                                prEl.ValueKind == JsonValueKind.String
            ? prEl.GetString()
            : null;

        const string releaseApiUrl = "https://api.github.com/repos/xymei144/MeiHaoTime/releases/latest";
        try
        {
            using var resp = await SendWithProxyFallbackAsync(releaseApiUrl, explicitProxy, TimeSpan.FromSeconds(15), HttpCompletionOption.ResponseContentRead).ConfigureAwait(false);
            if (resp.StatusCode == HttpStatusCode.NotFound)
            {
                return new
                {
                    ok = true,
                    hasUpdate = false,
                    noRelease = true,
                    currentVersion,
                    latestVersion = currentVersion,
                    message = "暂无已发布的更新版本"
                };
            }
            if (!resp.IsSuccessStatusCode)
            {
                return new
                {
                    ok = false,
                    hasUpdate = false,
                    currentVersion,
                    error = $"GitHub 返回状态 {(int)resp.StatusCode}"
                };
            }

            var jsonText = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
            using var doc = JsonDocument.Parse(jsonText);
            var root = doc.RootElement;

            var tagName = root.TryGetProperty("tag_name", out var tagEl) ? (tagEl.GetString() ?? "") : "";
            var latestVersion = tagName.Trim().TrimStart('v', 'V');
            if (string.IsNullOrWhiteSpace(latestVersion))
                latestVersion = currentVersion;

            var releaseName = root.TryGetProperty("name", out var nmEl) ? (nmEl.GetString() ?? tagName) : tagName;
            var notes = root.TryGetProperty("body", out var bdEl) ? (bdEl.GetString() ?? "") : "";
            var htmlUrl = root.TryGetProperty("html_url", out var huEl) ? (huEl.GetString() ?? "") : "";
            var publishedAt = root.TryGetProperty("published_at", out var paEl) ? (paEl.GetString() ?? "") : "";

            string downloadUrl = "";
            string assetName = "";
            long assetSize = 0;

            if (root.TryGetProperty("assets", out var assetsEl) && assetsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var asset in assetsEl.EnumerateArray())
                {
                    var name = asset.TryGetProperty("name", out var anEl) ? (anEl.GetString() ?? "") : "";
                    var dl = asset.TryGetProperty("browser_download_url", out var dlEl) ? (dlEl.GetString() ?? "") : "";
                    var sz = asset.TryGetProperty("size", out var szEl) && szEl.TryGetInt64(out var sVal) ? sVal : 0;
                    if (name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(dl))
                    {
                        downloadUrl = dl;
                        assetName = name;
                        assetSize = sz;
                        break;
                    }
                }
            }

            bool hasUpdate = IsNewerVersion(latestVersion, currentVersion);
            bool readyToInstall = false;
            try
            {
                var readyPath = Path.Combine(_paths.DataRoot, "_update", "ready.json");
                if (hasUpdate && File.Exists(readyPath))
                {
                    using var rDoc = JsonDocument.Parse(await File.ReadAllTextAsync(readyPath).ConfigureAwait(false));
                    var rVer = rDoc.RootElement.TryGetProperty("version", out var rv) ? (rv.GetString() ?? "") : "";
                    var rDir = rDoc.RootElement.TryGetProperty("sourceDir", out var rd) ? (rd.GetString() ?? "") : "";
                    if (!string.IsNullOrWhiteSpace(rVer) &&
                        string.Equals(rVer.TrimStart('v', 'V'), latestVersion.TrimStart('v', 'V'), StringComparison.OrdinalIgnoreCase) &&
                        !string.IsNullOrWhiteSpace(rDir) &&
                        File.Exists(Path.Combine(rDir, "MeiHaoTime.exe")))
                    {
                        _stagedUpdateDir = rDir;
                        _stagedUpdateVersion = latestVersion;
                        readyToInstall = true;
                    }
                }
            }
            catch { }

            return new
            {
                ok = true,
                hasUpdate,
                readyToInstall,
                noRelease = false,
                currentVersion,
                latestVersion,
                releaseName,
                notes,
                downloadUrl,
                assetName,
                assetSize,
                htmlUrl,
                publishedAt
            };
        }
        catch (Exception ex)
        {
            return new
            {
                ok = false,
                hasUpdate = false,
                currentVersion,
                error = ex.Message
            };
        }
    }

    private async Task<object> DownloadAppUpdateAsync(JsonElement payload)
    {
        var downloadUrl = payload.ValueKind == JsonValueKind.Object &&
                          payload.TryGetProperty("downloadUrl", out var dlEl) &&
                          dlEl.ValueKind == JsonValueKind.String
            ? (dlEl.GetString() ?? "")
            : "";
        var targetVersion = payload.ValueKind == JsonValueKind.Object &&
                            payload.TryGetProperty("version", out var verEl) &&
                            verEl.ValueKind == JsonValueKind.String
            ? (verEl.GetString() ?? "")
            : "";
        var explicitProxy = payload.ValueKind == JsonValueKind.Object &&
                            payload.TryGetProperty("proxyUrl", out var prEl) &&
                            prEl.ValueKind == JsonValueKind.String
            ? prEl.GetString()
            : null;

        if (!Uri.TryCreate(downloadUrl, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps)
            throw new ArgumentException("无效的更新包下载地址");

        try { _updateCts?.Cancel(); } catch { }
        _updateCts?.Dispose();
        var cts = new CancellationTokenSource();
        _updateCts = cts;
        var ct = cts.Token;

        var updateDir = Path.Combine(_paths.DataRoot, "_update");
        if (Directory.Exists(updateDir))
        {
            try { Directory.Delete(updateDir, true); } catch { }
        }
        Directory.CreateDirectory(updateDir);

        var zipPath = Path.Combine(updateDir, "update.zip");
        var extractDir = Path.Combine(updateDir, "extracted");
        Directory.CreateDirectory(extractDir);

        _stagedUpdateDir = null;
        _stagedUpdateVersion = null;
        SendEvent("app.updateProgress", new { stage = "downloading", percent = 0, received = 0L, total = 0L });

        try
        {
            using (var resp = await SendWithProxyFallbackAsync(downloadUrl, explicitProxy, TimeSpan.FromMinutes(10), HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false))
            {
                if (!resp.IsSuccessStatusCode)
                    throw new InvalidOperationException($"下载更新包失败（HTTP {(int)resp.StatusCode}）");

                var total = resp.Content.Headers.ContentLength ?? 0L;
                await using var srcStream = await resp.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
                await using var dstStream = new FileStream(zipPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, true);

                var buffer = new byte[81920];
                long received = 0;
                int lastPercent = -1;
                var lastPush = DateTime.UtcNow;

                while (true)
                {
                    int read = await srcStream.ReadAsync(buffer, 0, buffer.Length, ct).ConfigureAwait(false);
                    if (read <= 0) break;
                    await dstStream.WriteAsync(buffer, 0, read, ct).ConfigureAwait(false);
                    received += read;

                    int pct = total > 0 ? (int)Math.Clamp(received * 100L / total, 0, 99) : 0;
                    var now = DateTime.UtcNow;
                    if (pct - lastPercent >= 2 || (now - lastPush).TotalMilliseconds >= 150)
                    {
                        lastPercent = pct;
                        lastPush = now;
                        SendEvent("app.updateProgress", new { stage = "downloading", percent = pct, received, total });
                    }
                }
            }

            ct.ThrowIfCancellationRequested();
            SendEvent("app.updateProgress", new { stage = "extracting", percent = 100 });
            System.IO.Compression.ZipFile.ExtractToDirectory(zipPath, extractDir, true);

            string sourceDir = extractDir;
            if (!File.Exists(Path.Combine(sourceDir, "MeiHaoTime.exe")))
            {
                var subDirs = Directory.GetDirectories(extractDir);
                if (subDirs.Length == 1 && File.Exists(Path.Combine(subDirs[0], "MeiHaoTime.exe")))
                {
                    sourceDir = subDirs[0];
                }
            }

            if (!File.Exists(Path.Combine(sourceDir, "MeiHaoTime.exe")))
                throw new InvalidOperationException("更新包中未找到主程序 MeiHaoTime.exe");

            _stagedUpdateDir = sourceDir;
            _stagedUpdateVersion = targetVersion;

            var readyJson = JsonSerializer.Serialize(new { version = targetVersion, sourceDir, readyAt = DateTimeOffset.UtcNow.ToUnixTimeSeconds() });
            await File.WriteAllTextAsync(Path.Combine(updateDir, "ready.json"), readyJson, Encoding.UTF8).ConfigureAwait(false);

            SendEvent("app.updateProgress", new { stage = "ready", percent = 100, version = targetVersion });
            return new { ok = true, ready = true, version = targetVersion };
        }
        catch (OperationCanceledException)
        {
            _stagedUpdateDir = null;
            _stagedUpdateVersion = null;
            try { if (Directory.Exists(updateDir)) Directory.Delete(updateDir, true); } catch { }
            SendEvent("app.updateProgress", new { stage = "cancelled", percent = 0 });
            return new { ok = false, cancelled = true };
        }
    }

    private object CancelAppUpdate()
    {
        try { _updateCts?.Cancel(); } catch { }
        return new { ok = true };
    }

    private async Task<object> InstallStagedUpdateAsync()
    {
        var updateDir = Path.Combine(_paths.DataRoot, "_update");
        var sourceDir = _stagedUpdateDir;
        if (string.IsNullOrWhiteSpace(sourceDir) || !File.Exists(Path.Combine(sourceDir, "MeiHaoTime.exe")))
        {
            var readyPath = Path.Combine(updateDir, "ready.json");
            if (File.Exists(readyPath))
            {
                using var rDoc = JsonDocument.Parse(await File.ReadAllTextAsync(readyPath).ConfigureAwait(false));
                sourceDir = rDoc.RootElement.TryGetProperty("sourceDir", out var rd) ? rd.GetString() : null;
            }
        }

        if (string.IsNullOrWhiteSpace(sourceDir) || !File.Exists(Path.Combine(sourceDir, "MeiHaoTime.exe")))
            throw new InvalidOperationException("未找到已就绪的更新文件，请重新下载更新包");

        var appDir = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var scriptPath = Path.Combine(updateDir, "apply-update.ps1");
        var pid = Environment.ProcessId;

        var sb = new StringBuilder();
        sb.AppendLine("$ErrorActionPreference = 'Stop'");
        sb.AppendLine($"$targetPid = {pid}");
        sb.AppendLine("$waitCount = 0");
        sb.AppendLine("while ((Get-Process -Id $targetPid -ErrorAction SilentlyContinue) -and $waitCount -lt 40) {");
        sb.AppendLine("  Start-Sleep -Milliseconds 250");
        sb.AppendLine("  $waitCount++");
        sb.AppendLine("}");
        sb.AppendLine("if (Get-Process -Id $targetPid -ErrorAction SilentlyContinue) { Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue }");
        sb.AppendLine("Get-Process -Name 'sing-box' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue");
        sb.AppendLine($"$src = '{sourceDir.Replace("'", "''")}'");
        sb.AppendLine($"$dst = '{appDir.Replace("'", "''")}'");
        sb.AppendLine("$nestedWww = Join-Path $dst 'wwwroot\\wwwroot'");
        sb.AppendLine("if (Test-Path -LiteralPath $nestedWww) { Remove-Item -LiteralPath $nestedWww -Recurse -Force -ErrorAction SilentlyContinue }");
        sb.AppendLine("& robocopy $src $dst /E /XD data /R:12 /W:1 /NFL /NDL /NJH /NJS | Out-Null");
        sb.AppendLine("if ($LASTEXITCODE -ge 8) {");
        sb.AppendLine("  Get-ChildItem -LiteralPath $src -Force | Where-Object { $_.Name -ne 'data' } | ForEach-Object {");
        sb.AppendLine("    $destPath = Join-Path $dst $_.Name");
        sb.AppendLine("    if ($_.PSIsContainer) {");
        sb.AppendLine("      if (Test-Path -LiteralPath $destPath) { Remove-Item -LiteralPath $destPath -Recurse -Force -ErrorAction SilentlyContinue }");
        sb.AppendLine("      Copy-Item -LiteralPath $_.FullName -Destination $destPath -Recurse -Force");
        sb.AppendLine("    } else {");
        sb.AppendLine("      Copy-Item -LiteralPath $_.FullName -Destination $destPath -Force");
        sb.AppendLine("    }");
        sb.AppendLine("  }");
        sb.AppendLine("}");
        sb.AppendLine("$exe = Join-Path $dst 'MeiHaoTime.exe'");
        sb.AppendLine("Start-Process -FilePath $exe -WorkingDirectory $dst");
        sb.AppendLine("Start-Sleep -Seconds 1");
        sb.AppendLine($"Remove-Item -LiteralPath '{updateDir.Replace("'", "''")}' -Recurse -Force -ErrorAction SilentlyContinue");

        await File.WriteAllTextAsync(scriptPath, sb.ToString(), new UTF8Encoding(true)).ConfigureAwait(false);

        SendEvent("app.updateProgress", new { stage = "restarting", percent = 100 });
        _proxyCore.Stop();

        var shellExe = File.Exists(@"C:\Program Files\PowerShell\7\pwsh.exe")
            ? @"C:\Program Files\PowerShell\7\pwsh.exe"
            : "powershell.exe";
        var psi = new ProcessStartInfo
        {
            FileName = shellExe,
            Arguments = $"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"{scriptPath}\"",
            UseShellExecute = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        if (!_paths.IsPortable)
            psi.Verb = "runas";
        Process.Start(psi);

        _ = Task.Run(async () =>
        {
            await Task.Delay(350).ConfigureAwait(false);
            if (!_form.IsDisposed)
                _form.BeginInvoke(() => { try { (_form as MainForm)?.ForceExit(); } catch { } });
        });

        return new { ok = true };
    }

    private async Task<object> HandleWebCinemaOpenAsync(JsonElement p)
    {
        var rawUrl = p.TryGetProperty("url", out var uEl) ? (uEl.GetString() ?? "").Trim() : "";
        if (string.IsNullOrWhiteSpace(rawUrl))
            throw new ArgumentException("url required");
        if (!rawUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
            !rawUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            rawUrl = "https://" + rawUrl;

        var title = p.TryGetProperty("title", out var tEl) ? (tEl.GetString() ?? "").Trim() : "";
        var autoTakeover = p.TryGetProperty("autoTakeover", out var atEl) && atEl.ValueKind == JsonValueKind.True;
        var proxyUrl = _proxyCore.ActiveProxyUrl ?? await DetectLocalProxyAsync().ConfigureAwait(false);

        return await OnUi(() => OpenWebCinemaWindowAsync(rawUrl, title, autoTakeover, proxyUrl)).ConfigureAwait(false);
    }

    private async Task<object> OpenWebCinemaWindowAsync(string url, string initialTitle, bool autoTakeover, string? proxyUrl)
    {
        var darkBg = Color.FromArgb(16, 18, 24);
        var barBg = Color.FromArgb(24, 27, 35);
        var win = new Form
        {
            Text = string.IsNullOrWhiteSpace(initialTitle) ? "网页观影 · 莓好时光" : $"{initialTitle} · 网页观影",
            Size = new Size(1280, 820),
            StartPosition = FormStartPosition.CenterParent,
            BackColor = darkBg,
            ForeColor = Color.White,
            MinimumSize = new Size(920, 600)
        };
        try { win.Icon = _form.Icon; } catch { }

        var bar = new Panel { Dock = DockStyle.Top, Height = 46, BackColor = barBg, Padding = new Padding(8, 6, 8, 6) };
        Button MakeBtn(string text, int width, Color? bg = null) => new()
        {
            Text = text,
            Width = width,
            Height = 32,
            FlatStyle = FlatStyle.Flat,
            BackColor = bg ?? Color.FromArgb(38, 42, 54),
            ForeColor = Color.White,
            Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular),
            Cursor = Cursors.Hand,
            Margin = new Padding(0, 0, 6, 0)
        };
        var backBtn = MakeBtn("←", 34);
        var fwdBtn = MakeBtn("→", 34);
        var reloadBtn = MakeBtn("↻", 34);
        var playBtn = MakeBtn("▶ 等待嗅探视频...", 170, Color.FromArgb(50, 55, 68));
        playBtn.Enabled = false;
        playBtn.Dock = DockStyle.Right;
        var favBtn = MakeBtn("★ 收藏", 76);
        favBtn.Dock = DockStyle.Right;
        var addrBox = new TextBox
        {
            Text = url,
            Dock = DockStyle.Fill,
            BackColor = Color.FromArgb(14, 16, 22),
            ForeColor = Color.White,
            BorderStyle = BorderStyle.FixedSingle,
            Font = new Font("Microsoft YaHei UI", 9.5f)
        };

        var leftFlow = new FlowLayoutPanel { Dock = DockStyle.Left, Width = 122, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, BackColor = barBg };
        leftFlow.Controls.Add(backBtn);
        leftFlow.Controls.Add(fwdBtn);
        leftFlow.Controls.Add(reloadBtn);

        bar.Controls.Add(addrBox);
        bar.Controls.Add(leftFlow);
        bar.Controls.Add(favBtn);
        bar.Controls.Add(playBtn);

        var wv = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = darkBg };
        win.Controls.Add(wv);
        win.Controls.Add(bar);

        string? detectedUrl = null;
        string detectedFormat = "HLS";
        string detectedPageUrl = url;
        bool takenOverForPage = false;

        async Task TriggerNativePlayAsync()
        {
            if (string.IsNullOrWhiteSpace(detectedUrl) || wv.IsDisposed || wv.CoreWebView2 == null) return;
            var curUrl = wv.CoreWebView2.Source ?? detectedPageUrl;
            var pageTitle = wv.CoreWebView2.DocumentTitle ?? initialTitle;
            var cookieList = await wv.CoreWebView2.CookieManager.GetCookiesAsync(curUrl);
            var cookieStr = string.Join("; ", cookieList.Select(c => $"{c.Name}={c.Value}"));
            var headers = new Dictionary<string, string>
            {
                ["Referer"] = curUrl,
                ["User-Agent"] = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            };
            if (!string.IsNullOrWhiteSpace(cookieStr)) headers["Cookie"] = cookieStr;

            SendEvent("webCinema.playInNative", new
            {
                url = detectedUrl,
                pageUrl = curUrl,
                title = string.IsNullOrWhiteSpace(pageTitle) ? "网页视频" : pageTitle,
                format = detectedFormat,
                headers
            });
            if (_form is MainForm mf && !_form.IsDisposed)
                _form.BeginInvoke(() => mf.BringToFrontFromTray());
        }

        playBtn.Click += async (_, _) => await TriggerNativePlayAsync();
        favBtn.Click += (_, _) =>
        {
            if (wv.CoreWebView2 == null) return;
            SendEvent("webCinema.bookmark", new
            {
                url = wv.CoreWebView2.Source ?? addrBox.Text.Trim(),
                title = string.IsNullOrWhiteSpace(wv.CoreWebView2.DocumentTitle) ? addrBox.Text.Trim() : wv.CoreWebView2.DocumentTitle
            });
        };
        backBtn.Click += (_, _) => { if (wv.CoreWebView2?.CanGoBack == true) wv.CoreWebView2.GoBack(); };
        fwdBtn.Click += (_, _) => { if (wv.CoreWebView2?.CanGoForward == true) wv.CoreWebView2.GoForward(); };
        reloadBtn.Click += (_, _) => { try { wv.CoreWebView2?.Reload(); } catch { } };
        addrBox.KeyDown += (_, e) =>
        {
            if (e.KeyCode != Keys.Enter || wv.CoreWebView2 == null) return;
            e.SuppressKeyPress = true;
            var target = addrBox.Text.Trim();
            if (!target.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !target.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                target = "https://" + target;
            try { wv.CoreWebView2.Navigate(target); } catch { }
        };

        win.Show(_form);

        try
        {
            var wcDir = Path.Combine(_paths.WebViewUserData, "web_cinema");
            Directory.CreateDirectory(wcDir);
            var args = string.IsNullOrWhiteSpace(proxyUrl)
                ? "--disk-cache-size=67108864 --media-cache-size=33554432"
                : $"--proxy-server={proxyUrl} --disk-cache-size=67108864 --media-cache-size=33554432";
            var env = await CoreWebView2Environment.CreateAsync(null, wcDir, new CoreWebView2EnvironmentOptions(args));
            await wv.EnsureCoreWebView2Async(env);
            ConfigurePopupWebView(wv.CoreWebView2);

            wv.CoreWebView2.NavigationStarting += (_, e) =>
            {
                detectedUrl = null;
                takenOverForPage = false;
                detectedPageUrl = e.Uri;
                if (!win.IsDisposed)
                {
                    win.BeginInvoke(() =>
                    {
                        addrBox.Text = e.Uri;
                        playBtn.Enabled = false;
                        playBtn.BackColor = Color.FromArgb(50, 55, 68);
                        playBtn.Text = "▶ 等待嗅探视频...";
                    });
                }
            };
            wv.CoreWebView2.DocumentTitleChanged += (_, _) =>
            {
                if (!win.IsDisposed && wv.CoreWebView2 != null)
                {
                    var t = wv.CoreWebView2.DocumentTitle;
                    if (!string.IsNullOrWhiteSpace(t))
                        win.BeginInvoke(() => win.Text = $"{t} · 网页观影");
                }
            };
            wv.CoreWebView2.WebResourceResponseReceived += (_, e) =>
            {
                try
                {
                    var rUrl = e.Request.Uri ?? "";
                    if (string.IsNullOrWhiteSpace(rUrl) || rUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return;
                    var lower = rUrl.ToLowerInvariant();
                    if (lower.Contains(".ts?") || lower.EndsWith(".ts") || lower.Contains("favicon")) return;

                    var ct = "";
                    try { ct = e.Response.Headers.GetHeader("Content-Type").ToLowerInvariant(); } catch { }

                    string? fmt = null;
                    if (lower.Contains(".m3u8") || ct.Contains("mpegurl")) fmt = "HLS";
                    else if (lower.Contains(".mp4") || ct.Contains("video/mp4")) fmt = "MP4";
                    else if (lower.Contains(".flv") || ct.Contains("video/x-flv")) fmt = "FLV";

                    if (fmt == null || e.Response.StatusCode >= 400) return;

                    detectedUrl = rUrl;
                    detectedFormat = fmt;
                    if (!win.IsDisposed)
                    {
                        win.BeginInvoke(async () =>
                        {
                            playBtn.Enabled = true;
                            playBtn.BackColor = Color.FromArgb(10, 132, 255);
                            playBtn.Text = $"▶ 原生播放 ({fmt})";
                            if (autoTakeover && !takenOverForPage)
                            {
                                takenOverForPage = true;
                                await TriggerNativePlayAsync();
                                win.WindowState = FormWindowState.Minimized;
                            }
                        });
                    }
                }
                catch { }
            };

            wv.CoreWebView2.Navigate(url);
        }
        catch { }

        return new { ok = true };
    }

    private async Task<object> HandleProxyTestTcpAsync(JsonElement p)
    {
        var list = new List<(string Id, string Server, int Port)>();
        if (p.ValueKind == JsonValueKind.Object && p.TryGetProperty("nodes", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray())
            {
                var id = item.TryGetProperty("id", out var idEl) ? idEl.GetString() ?? "" : "";
                var server = item.TryGetProperty("server", out var sEl) ? sEl.GetString() ?? "" : "";
                var port = item.TryGetProperty("port", out var pEl) && pEl.TryGetInt32(out var pv) ? pv : 0;
                if (!string.IsNullOrWhiteSpace(id))
                    list.Add((id, server, port));
            }
        }
        return await _proxyCore.TestNodesTcpAsync(list).ConfigureAwait(false);
    }

    public void Dispose()
    {
        LosslessScalingService.StopIfActive(_form);
        Application.RemoveMessageFilter(_keyFilter);
        if (_mpvOverlay != null)
        {
            try { _mpvOverlay.Close(); } catch { }
            _mpvOverlay = null;
        }
        foreach (var d in _downloads.Values) d.Cts.Cancel();
        foreach (var w in _browserSessions.Values)
        {
            try { w.Close(); } catch { }
        }
        foreach (var cw in _chromeWorkers.Values)
        {
            try { cw.Dispose(); } catch { }
        }
        _http.Dispose();
        _downloadHttp.Dispose();
    }
}
