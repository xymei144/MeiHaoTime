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
    private readonly MpvHost _mpv;
    private readonly Panel _mpvPanel;
    private readonly HttpClient _http;
    private MpvOverlayWindow? _mpvOverlay;
    private readonly MpvKeyMessageFilter _keyFilter;
    private readonly ConcurrentDictionary<string, byte[]> _binaryBuffers = new();
    private readonly ConcurrentDictionary<string, DownloadEntry> _downloads = new();
    private readonly ConcurrentDictionary<string, Form> _browserSessions = new();
    private readonly ConcurrentDictionary<string, bool> _proxyDomains = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, string> _cfCookies = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, Task<string?>> _cfInflight = new(StringComparer.OrdinalIgnoreCase);
    private string? _detectedProxy;
    private DateTime _proxyCheckedAt = DateTime.MinValue;
    private CancellationTokenSource? _updateCts;
    private string? _stagedUpdateDir;
    private string? _stagedUpdateVersion;

    private sealed class DownloadEntry
    {
        public string Id { get; init; } = "";
        public string Title { get; init; } = "";
        public string Url { get; init; } = "";
        public string FilePath { get; init; } = "";
        public string Poster { get; init; } = "";
        public Dictionary<string, string>? Headers { get; init; }
        public string Status { get; set; } = "downloading";
        public long ReceivedBytes { get; set; }
        public long TotalBytes { get; set; }
        public string? Error { get; set; }
        public CancellationTokenSource Cts { get; set; } = new();
    }

    private const int WM_NCLBUTTONDOWN = 0x00A1;

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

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

    public HostBridge(Form form, WebView2 webView, StoragePaths paths, LocalMediaProxy proxy, MpvHost mpv, Panel mpvPanel)
    {
        _form = form;
        _webView = webView;
        _paths = paths;
        _proxy = proxy;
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
        _form.Move += (_, _) => SyncMpvOverlay();
        _form.SizeChanged += (_, _) => SyncMpvOverlay();
        _form.VisibleChanged += (_, _) => SyncMpvOverlay();
        _mpvPanel.LocationChanged += (_, _) => SyncMpvOverlay();
        _mpvPanel.SizeChanged += (_, _) => SyncMpvOverlay();
        _mpvPanel.VisibleChanged += (_, _) => SyncMpvOverlay();
        _keyFilter = new MpvKeyMessageFilter(this);
        Application.AddMessageFilter(_keyFilter);
    }

    private sealed class MpvKeyMessageFilter(HostBridge owner) : IMessageFilter
    {
        public bool PreFilterMessage(ref Message m)
        {
            if (m.Msg != 0x0100 && m.Msg != 0x0101) return false;
            if (!owner._mpvPanel.Visible || owner._mpvOverlay == null || !owner._mpvOverlay.IsVisible)
                return false;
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
                if (_form is MainForm mf && mf.IsFullscreen)
                {
                    mf.SetFullscreen(false);
                    SyncMpvOverlay();
                }
                _form.WindowState = _form.WindowState == FormWindowState.Maximized
                    ? FormWindowState.Normal
                    : FormWindowState.Maximized;
                return _form.WindowState == FormWindowState.Maximized;
            }),
            "window.close" => OnUi(() => { _form.Close(); return true; }),
            "window.startResize" => OnUi(() => StartWindowResize(payload.TryGetProperty("dir", out var dEl) ? (dEl.GetString() ?? "") : "")),
            "window.fullscreen" => OnUi(() => ToggleFullscreen(payload)),
            "window.setTopMost" => OnUi(() => { _form.TopMost = payload.TryGetProperty("topMost", out var tm) && tm.GetBoolean(); return _form.TopMost; }),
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
            "mpv.updateSwitchSources" => OnUi(() => { _mpvOverlay?.UpdateSwitchSources(payload); return true; }),
            "mpv.osd" => OnUi(() => { _mpvOverlay?.ShowOsd(payload.TryGetProperty("text", out var t) ? (t.GetString() ?? "") : ""); return true; }),
            "mpv.stop" => MpvStopOffUi(),

            // Cache management
            "cache.getUsage" => CacheGetUsage(),
            "cache.clear" => CacheClear(),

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
            "browserSession.open" => OnUi(() => OpenBrowserSession(payload)),
            "browserSession.close" => OnUi(() => CloseBrowserSession(payload)),

            // System & Updater
            "system.openExternal" => OpenExternal(payload),
            "system.openExternalPlayer" => OpenExternal(payload),
            "app.checkUpdate" => await CheckAppUpdateAsync(payload).ConfigureAwait(false),
            "app.downloadUpdate" => await DownloadAppUpdateAsync(payload).ConfigureAwait(false),
            "app.cancelUpdate" => CancelAppUpdate(),
            "app.installUpdate" => await InstallStagedUpdateAsync().ConfigureAwait(false),
            "app.applyUpdate" => await DownloadAppUpdateAsync(payload).ConfigureAwait(false),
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
        SyncMpvOverlay();
        return result;
    }

    private T OnUi<T>(Func<T> fn)
    {
        if (!_form.InvokeRequired) return fn();
        return (T)_form.Invoke(fn)!;
    }

    private async Task<object> HandleBrowserRunAsync(JsonElement p)
    {
        var url = p.TryGetProperty("url", out var uEl) ? (uEl.GetString() ?? "") : "";
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException("WBX_BROWSER:" + JsonSerializer.Serialize(new { code = "INVALID_RESPONSE", message = "无效的网页地址" }));
        }

        var host = uri.Host;
        var timeoutMs = p.TryGetProperty("timeoutMs", out var tEl) && tEl.TryGetInt32(out var tm) ? Math.Clamp(tm, 5000, 45000) : 25000;
        var customUa = p.TryGetProperty("userAgent", out var uaEl) && uaEl.ValueKind == JsonValueKind.String ? uaEl.GetString() : null;
        var successExpr = p.TryGetProperty("success", out var sEl) && sEl.TryGetProperty("expression", out var seEl) ? seEl.GetString() : null;
        var failureExpr = p.TryGetProperty("failure", out var fEl) && fEl.TryGetProperty("expression", out var feEl) ? feEl.GetString() : null;
        var extractExpr = p.TryGetProperty("result", out var rEl) && rEl.TryGetProperty("expression", out var reEl) ? reEl.GetString()
            : (p.TryGetProperty("extract", out var eEl) && eEl.TryGetProperty("expression", out var eeEl) ? eeEl.GetString() : null);

        string? proxyUrl = !string.IsNullOrEmpty(host) && _proxyDomains.ContainsKey(host)
            ? await DetectLocalProxyAsync().ConfigureAwait(false)
            : null;

        Form? hiddenForm = null;
        try
        {
            WebView2? wv = null;
            bool navDone = false;
            var initTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

            await OnUiAsync(async () =>
            {
                hiddenForm = new Form
                {
                    ShowInTaskbar = false,
                    Opacity = 0,
                    FormBorderStyle = FormBorderStyle.None,
                    StartPosition = FormStartPosition.Manual,
                    Location = new Point(-32000, -32000),
                    Size = new Size(1024, 720)
                };
                wv = new WebView2 { Dock = DockStyle.Fill };
                hiddenForm.Controls.Add(wv);
                hiddenForm.Show();

                var solverDir = Path.Combine(_paths.WebViewUserData, "cf_solver");
                Directory.CreateDirectory(solverDir);
                CoreWebView2EnvironmentOptions? opts = string.IsNullOrWhiteSpace(proxyUrl)
                    ? null
                    : new CoreWebView2EnvironmentOptions($"--proxy-server={proxyUrl}");
                var env = await CoreWebView2Environment.CreateAsync(null, solverDir, opts);
                await wv.EnsureCoreWebView2Async(env);
                if (!string.IsNullOrWhiteSpace(customUa))
                    wv.CoreWebView2.Settings.UserAgent = customUa;
                wv.CoreWebView2.NavigationCompleted += (_, _) => { navDone = true; };
                wv.Source = uri;
                initTcs.TrySetResult(true);
                return true;
            }).ConfigureAwait(false);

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
                if (navDone && !string.IsNullOrWhiteSpace(failureExpr))
                {
                    var failRaw = await OnUiAsync(() => wv.CoreWebView2.ExecuteScriptAsync($"(() => ({failureExpr}))()")).ConfigureAwait(false);
                    bool isFail = failRaw == "true" || (failRaw.StartsWith("\"") && failRaw.Length > 2 && failRaw != "\"null\"" && failRaw != "\"undefined\"");
                    if (isFail)
                        throw new InvalidOperationException("WBX_BROWSER:" + JsonSerializer.Serialize(new { code = "BROWSER_REJECTED", message = "网页验证未通过" }));
                }

                bool ok = string.IsNullOrWhiteSpace(successExpr)
                    ? navDone
                    : (await OnUiAsync(() => wv.CoreWebView2.ExecuteScriptAsync($"Boolean((() => ({successExpr}))())")).ConfigureAwait(false)) == "true";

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
                        _cfCookies[host] = snapshot.cookieStr;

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

                await Task.Delay(400).ConfigureAwait(false);
            }

            throw new TimeoutException("WBX_BROWSER:" + JsonSerializer.Serialize(new { code = "TIMEOUT", message = "网页验证超时" }));
        }
        finally
        {
            if (hiddenForm != null && !hiddenForm.IsDisposed)
            {
                try { _form.BeginInvoke(() => { try { hiddenForm.Close(); hiddenForm.Dispose(); } catch { } }); } catch { }
            }
        }
    }

    private async Task<string?> DetectLocalProxyAsync()
    {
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

            await OnUiAsync(async () =>
            {
                hiddenForm = new Form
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

                var solverDir = Path.Combine(_paths.WebViewUserData, "cf_solver");
                Directory.CreateDirectory(solverDir);
                CoreWebView2EnvironmentOptions? opts = string.IsNullOrWhiteSpace(proxyUrl)
                    ? null
                    : new CoreWebView2EnvironmentOptions($"--proxy-server={proxyUrl}");
                var env = await CoreWebView2Environment.CreateAsync(null, solverDir, opts);
                await wv.EnsureCoreWebView2Async(env);
                wv.CoreWebView2.NavigationCompleted += (_, _) => { navDone = true; };
                wv.Source = new Uri(url);
                tcs.TrySetResult(true);
                return true;
            }).ConfigureAwait(false);

            await tcs.Task.ConfigureAwait(false);

            string? cookieHeader = null;
            for (int i = 0; i < 20; i++)
            {
                await Task.Delay(500).ConfigureAwait(false);
                if (hiddenForm == null || hiddenForm.IsDisposed || wv == null) break;

                var check = await OnUiAsync(async () =>
                {
                    if (wv?.CoreWebView2 == null) return (done: false, cookies: (string?)null, html: (string?)null);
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
                        return (done: !challenging && (htmlStr.Length > 200 || !string.IsNullOrWhiteSpace(joined)), cookies: joined, html: htmlStr);
                    }
                    return (done: false, cookies: (string?)null, html: (string?)null);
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

            foreach (var (name, val) in reqHeaders)
            {
                if (name.Equals("Cookie", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty(extraCookie))
                    req.Headers.TryAddWithoutValidation(name, $"{val}; {extraCookie}");
                else
                    req.Headers.TryAddWithoutValidation(name, val);
            }
            if (!reqHeaders.Any(h => h.Name.Equals("User-Agent", StringComparison.OrdinalIgnoreCase)))
                req.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
            if (!reqHeaders.Any(h => h.Name.Equals("Accept-Language", StringComparison.OrdinalIgnoreCase)))
                req.Headers.TryAddWithoutValidation("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
            if (!reqHeaders.Any(h => h.Name.Equals("Accept", StringComparison.OrdinalIgnoreCase)))
                req.Headers.TryAddWithoutValidation("Accept", "*/*");
            if (!hasExplicitCookie && !string.IsNullOrEmpty(extraCookie))
                req.Headers.TryAddWithoutValidation("Cookie", extraCookie);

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
        string? usedProxy = !string.IsNullOrWhiteSpace(explicitProxy)
            ? explicitProxy
            : (!string.IsNullOrEmpty(host) && _proxyDomains.ContainsKey(host) ? await DetectLocalProxyAsync().ConfigureAwait(false) : null);

        (int Status, bool Ok, string FinalUrl, Dictionary<string, string> Headers, string? Body, string? BodyBase64) result;
        try
        {
            result = await SendOnceAsync(usedProxy, cachedCookie).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is HttpRequestException || ex is TaskCanceledException)
        {
            if (string.IsNullOrWhiteSpace(explicitProxy) && string.IsNullOrWhiteSpace(usedProxy))
            {
                var detected = await DetectLocalProxyAsync().ConfigureAwait(false);
                if (!string.IsNullOrWhiteSpace(detected))
                {
                    usedProxy = detected;
                    result = await SendOnceAsync(usedProxy, cachedCookie).ConfigureAwait(false);
                    if (!string.IsNullOrEmpty(host)) _proxyDomains[host] = true;
                }
                else
                {
                    throw;
                }
            }
            else
            {
                throw;
            }
        }

        if (methodStr.Equals("GET", StringComparison.OrdinalIgnoreCase) && LooksLikeAntiBot(result.Status, result.Headers, result.Body))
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
        return new
        {
            space = _paths.ActiveSpace,
            dataDir = _paths.GetSpaceDir(),
            downloadDir = _paths.GetDownloadsDir()
        };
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
        var results = dlg.FileNames.Select(path => new
        {
            path,
            name = Path.GetFileName(path),
            content = File.ReadAllText(path, Encoding.UTF8)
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
    private object StartDownload(JsonElement p)
    {
        var id = Guid.NewGuid().ToString("N")[..12];
        var title = p.GetProperty("title").GetString() ?? "video";
        var url = p.GetProperty("url").GetString() ?? "";
        var poster = p.TryGetProperty("poster", out var po) ? po.GetString() ?? "" : "";
        var safeTitle = string.Concat(title.Split(Path.GetInvalidFileNameChars()));
        var isM3u8 = url.Contains(".m3u8", StringComparison.OrdinalIgnoreCase);
        var ext = isM3u8 ? ".ts" : (url.Contains(".mp3", StringComparison.OrdinalIgnoreCase) ? ".mp3" : ".mp4");
        var filePath = Path.Combine(_paths.GetDownloadsDir(), $"{safeTitle}_{id[..6]}{ext}");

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

        var entry = new DownloadEntry { Id = id, Title = title, Url = url, FilePath = filePath, Poster = poster, Headers = headers };
        _downloads[id] = entry;

        _ = Task.Run(async () =>
        {
            try
            {
                if (isM3u8)
                {
                    await DownloadM3u8Async(entry).ConfigureAwait(false);
                }
                else
                {
                    using var req = new HttpRequestMessage(HttpMethod.Get, url);
                    if (entry.Headers != null)
                        foreach (var kv in entry.Headers) req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
                    using var res = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, entry.Cts.Token).ConfigureAwait(false);
                    res.EnsureSuccessStatusCode();
                    var ct = res.Content.Headers.ContentType?.MediaType ?? "";
                    if (ct.Contains("mpegurl", StringComparison.OrdinalIgnoreCase))
                    {
                        var text = await res.Content.ReadAsStringAsync(entry.Cts.Token).ConfigureAwait(false);
                        await DownloadM3u8SegmentsAsync(entry, text, url).ConfigureAwait(false);
                    }
                    else
                    {
                        entry.TotalBytes = res.Content.Headers.ContentLength ?? 0;
                        await using var stream = await res.Content.ReadAsStreamAsync(entry.Cts.Token).ConfigureAwait(false);
                        await using var fs = new FileStream(filePath, FileMode.Create, FileAccess.Write, FileShare.Read);
                        var buf = new byte[65536];
                        int read;
                        long lastNotify = 0;
                        while ((read = await stream.ReadAsync(buf, entry.Cts.Token).ConfigureAwait(false)) > 0)
                        {
                            await fs.WriteAsync(buf.AsMemory(0, read), entry.Cts.Token).ConfigureAwait(false);
                            entry.ReceivedBytes += read;
                            if (entry.ReceivedBytes - lastNotify > 262144)
                            {
                                lastNotify = entry.ReceivedBytes;
                                SendEvent("download.progress", SerializeDownload(entry));
                            }
                        }
                    }
                }
                entry.Status = "completed";
                SendEvent("download.progress", SerializeDownload(entry));
            }
            catch (OperationCanceledException)
            {
                entry.Status = "cancelled";
                SendEvent("download.progress", SerializeDownload(entry));
            }
            catch (Exception ex)
            {
                entry.Status = "failed";
                entry.Error = ex.Message;
                SendEvent("download.progress", SerializeDownload(entry));
            }
        });

        return SerializeDownload(entry);
    }

    private async Task<string> DownloadTextWithHeadersAsync(string url, Dictionary<string, string>? headers, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        if (headers != null)
            foreach (var kv in headers) req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
        using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
        res.EnsureSuccessStatusCode();
        return await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
    }

    private async Task<byte[]> DownloadBytesWithHeadersAsync(string url, Dictionary<string, string>? headers, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        if (headers != null)
            foreach (var kv in headers) req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
        using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
        res.EnsureSuccessStatusCode();
        return await res.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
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

        // If master playlist, pick first variant stream
        var variant = lines.FirstOrDefault(l => !l.StartsWith("#") && l.Contains(".m3u8", StringComparison.OrdinalIgnoreCase));
        if (variant != null && Uri.TryCreate(baseUri, variant, out var subUri))
        {
            baseUri = subUri;
            var subText = await DownloadTextWithHeadersAsync(subUri.ToString(), entry.Headers, entry.Cts.Token).ConfigureAwait(false);
            lines = subText.Replace("\r\n", "\n").Split('\n').Select(l => l.Trim()).Where(l => !string.IsNullOrEmpty(l)).ToList();
        }

        var segUrls = lines.Where(l => !l.StartsWith("#")).Select(l => Uri.TryCreate(baseUri, l, out var u) ? u.ToString() : l).ToList();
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

        await using var fs = new FileStream(entry.FilePath, FileMode.Create, FileAccess.Write, FileShare.Read);
        for (int i = 0; i < segUrls.Count; i++)
        {
            entry.Cts.Token.ThrowIfCancellationRequested();
            var bytes = await DownloadBytesWithHeadersAsync(segUrls[i], entry.Headers, entry.Cts.Token).ConfigureAwait(false);
            if (aesKey != null && aesKey.Length == 16)
            {
                using var aes = Aes.Create();
                aes.Key = aesKey;
                aes.IV = aesIv ?? new byte[16];
                aes.Mode = CipherMode.CBC;
                aes.Padding = PaddingMode.PKCS7;
                using var dec = aes.CreateDecryptor();
                bytes = dec.TransformFinalBlock(bytes, 0, bytes.Length);
            }
            await fs.WriteAsync(bytes, entry.Cts.Token).ConfigureAwait(false);
            entry.ReceivedBytes += bytes.Length;
            if (i % 5 == 0 || i == segUrls.Count - 1)
                SendEvent("download.progress", SerializeDownload(entry));
        }
        entry.TotalBytes = entry.ReceivedBytes;
    }

    private bool PauseDownload(JsonElement p)
    {
        var id = p.GetProperty("id").GetString() ?? "";
        if (_downloads.TryGetValue(id, out var e))
        {
            e.Cts.Cancel();
            e.Status = "paused";
            SendEvent("download.progress", SerializeDownload(e));
            return true;
        }
        return false;
    }

    private object? ResumeDownload(JsonElement p)
    {
        var id = p.GetProperty("id").GetString() ?? "";
        if (!_downloads.TryGetValue(id, out var old)) return null;
        old.Cts = new CancellationTokenSource();
        old.Status = "downloading";
        old.Error = null;
        _ = Task.Run(async () =>
        {
            try
            {
                if (old.Url.Contains(".m3u8", StringComparison.OrdinalIgnoreCase))
                    await DownloadM3u8Async(old).ConfigureAwait(false);
                else
                {
                    var bytes = await DownloadBytesWithHeadersAsync(old.Url, old.Headers, old.Cts.Token).ConfigureAwait(false);
                    await File.WriteAllBytesAsync(old.FilePath, bytes, old.Cts.Token).ConfigureAwait(false);
                    old.ReceivedBytes = bytes.Length;
                    old.TotalBytes = bytes.Length;
                }
                old.Status = "completed";
                SendEvent("download.progress", SerializeDownload(old));
            }
            catch (Exception ex)
            {
                old.Status = "failed";
                old.Error = ex.Message;
                SendEvent("download.progress", SerializeDownload(old));
            }
        });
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
            _downloads[id] = new DownloadEntry
            {
                Id = id,
                Title = Path.GetFileNameWithoutExtension(f),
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
        Dictionary<string, string>? hdrs = null;
        if (p.TryGetProperty("headers", out var hEl) && hEl.ValueKind == JsonValueKind.Object)
        {
            hdrs = new Dictionary<string, string>();
            foreach (var prop in hEl.EnumerateObject())
                if (prop.Value.ValueKind == JsonValueKind.String) hdrs[prop.Name] = prop.Value.GetString() ?? "";
        }

        var hwnd = OnUi(() =>
        {
            if (_mpvPanel.Dock != DockStyle.None || _mpvPanel.Width <= 0 || _mpvPanel.Height <= 0)
                _mpvPanel.Dock = DockStyle.Fill;
            _mpvPanel.Visible = true;
            _mpvPanel.BringToFront();
            _webView.DefaultBackgroundColor = Color.Transparent;
            return _mpvPanel.Handle;
        });

        var played = await Task.Run(() => _mpv.Play(hwnd, url, hdrs, hwdec, startSec, isLive)).ConfigureAwait(false);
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
        _mpvOverlay = new MpvOverlayWindow(_form, (action, value) => SendEvent("mpv.action", new { action, value }));
    }

    private void SyncMpvOverlay()
    {
        if (_mpvOverlay == null) return;
        bool show = _mpvPanel.Visible && _form.Visible && _form.WindowState != FormWindowState.Minimized;
        _mpvOverlay.SyncToTarget(_mpvPanel, show);
    }

    private bool MpvSetBounds(JsonElement p)
    {
        int x = p.TryGetProperty("x", out var xp) ? xp.GetInt32() : 0;
        int y = p.TryGetProperty("y", out var yp) ? yp.GetInt32() : 0;
        int w = p.TryGetProperty("width", out var wp) ? wp.GetInt32() : _webView.Width;
        int h = p.TryGetProperty("height", out var hp) ? hp.GetInt32() : _webView.Height;
        if (w <= 0 || h <= 0) return false;
        _mpvPanel.Dock = DockStyle.None;
        if (x <= 2 && y <= 2 && Math.Abs(w - _webView.Width) <= 4 && Math.Abs(h - _webView.Height) <= 4)
        {
            _mpvPanel.Bounds = _webView.Bounds;
        }
        else
        {
            _mpvPanel.SetBounds(_webView.Left + x, _webView.Top + y, w, h);
        }
        if (_mpvPanel.Visible) _mpvPanel.BringToFront();
        SyncMpvOverlay();
        return true;
    }

    private bool MpvSetVisible(JsonElement p)
    {
        bool vis = !p.TryGetProperty("visible", out var vp) || vp.GetBoolean();
        _mpvPanel.Visible = vis;
        if (vis) _mpvPanel.BringToFront();
        else _mpvPanel.SendToBack();
        SyncMpvOverlay();
        return true;
    }

    private bool MpvPauseOffUi(JsonElement payload)
    {
        _mpv.SetPause(payload.TryGetProperty("paused", out var pv) && pv.GetBoolean());
        return true;
    }

    private bool MpvSeekOffUi(JsonElement payload)
    {
        _mpv.Seek(payload.GetProperty("seconds").GetDouble());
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
        if (!_form.IsDisposed && _form.Visible) _form.Activate();
        _mpvPanel.Visible = false;
        _mpvPanel.SendToBack();
        _webView.DefaultBackgroundColor = Color.FromArgb(14, 16, 21);
        SyncMpvOverlay();
        if (!_form.IsDisposed && _form.Visible) _form.Activate();
        return true;
    }

    private bool MpvStop()
    {
        _mpv.Stop();
        return MpvHideAfterStop();
    }

    private object CacheGetUsage()
    {
        long totalBytes = 0;
        var cacheDir = Path.Combine(_paths.WebViewUserData, "EBWebView", "Default", "Cache");
        if (Directory.Exists(cacheDir))
        {
            foreach (var f in Directory.GetFiles(cacheDir, "*", SearchOption.AllDirectories))
            {
                try { totalBytes += new FileInfo(f).Length; } catch { }
            }
        }
        return new { usedMb = Math.Round(totalBytes / 1048576.0, 1) };
    }

    private bool CacheClear()
    {
        try
        {
            _webView.CoreWebView2?.Profile?.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache);
        }
        catch { }
        return true;
    }

    private string DecryptScript(JsonElement p)
    {
        var raw = (p.GetProperty("text").GetString() ?? "").Trim();
        if (!raw.StartsWith("WBXJS1.", StringComparison.Ordinal)) return raw;

        var keysPath = Path.Combine(_paths.WwwRoot, "assets", "runtime", "script-keys.json");
        if (!File.Exists(keysPath)) throw new FileNotFoundException("缺少 script-keys.json");
        var keyMap = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(keysPath)) ?? new();

        var payload = Base64UrlDecode(raw[7..]);
        if (payload.Length < 1 + 12 + 16) throw new FormatException("加密脚本格式无效");

        var keyIdByte = payload[0];
        var keyId = keyIdByte.ToString();
        if (!keyMap.TryGetValue(keyId, out var keyB64))
            throw new NotSupportedException($"当前版本不支持加密脚本的密钥编号: {keyId}");

        var keyBytes = Convert.FromBase64String(keyB64);
        var iv = payload[1..13];
        var cipher = payload[13..^16];
        var tag = payload[^16..];
        var aad = new byte[8];
        Encoding.ASCII.GetBytes("WBXJS1.").CopyTo(aad, 0);
        aad[7] = keyIdByte;

        var plain = new byte[cipher.Length];
        using var gcm = new AesGcm(keyBytes, 16);
        gcm.Decrypt(iv, cipher, tag, plain, aad);
        return Encoding.UTF8.GetString(plain);
    }

    private static byte[] Base64UrlDecode(string s)
    {
        var b64 = s.Replace('-', '+').Replace('_', '/');
        switch (b64.Length % 4)
        {
            case 2: b64 += "=="; break;
            case 3: b64 += "="; break;
        }
        return Convert.FromBase64String(b64);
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

    private object ListDownloads() => _downloads.Values.Select(SerializeDownload).ToList();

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
        url = e.Url,
        filePath = e.FilePath,
        localUrl = $"{_proxy.BaseUrl}/localfile?path={Uri.EscapeDataString(e.FilePath)}",
        poster = e.Poster,
        status = e.Status,
        receivedBytes = e.ReceivedBytes,
        totalBytes = e.TotalBytes,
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
        win.Show(_form);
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
        sb.AppendLine("while ((Get-Process -Id $targetPid -ErrorAction SilentlyContinue) -and $waitCount -lt 80) {");
        sb.AppendLine("  Start-Sleep -Milliseconds 250");
        sb.AppendLine("  $waitCount++");
        sb.AppendLine("}");
        sb.AppendLine($"$src = '{sourceDir.Replace("'", "''")}'");
        sb.AppendLine($"$dst = '{appDir.Replace("'", "''")}'");
        sb.AppendLine("Get-ChildItem -LiteralPath $src -Force | Where-Object { $_.Name -ne 'data' } | ForEach-Object {");
        sb.AppendLine("  $destPath = Join-Path $dst $_.Name");
        sb.AppendLine("  Copy-Item -LiteralPath $_.FullName -Destination $destPath -Recurse -Force");
        sb.AppendLine("}");
        sb.AppendLine("$exe = Join-Path $dst 'MeiHaoTime.exe'");
        sb.AppendLine("Start-Process -FilePath $exe -WorkingDirectory $dst");
        sb.AppendLine("Start-Sleep -Seconds 1");
        sb.AppendLine($"Remove-Item -LiteralPath '{updateDir.Replace("'", "''")}' -Recurse -Force -ErrorAction SilentlyContinue");

        await File.WriteAllTextAsync(scriptPath, sb.ToString(), new UTF8Encoding(true)).ConfigureAwait(false);

        SendEvent("app.updateProgress", new { stage = "restarting", percent = 100 });

        var shellExe = File.Exists(@"C:\Program Files\PowerShell\7\pwsh.exe")
            ? @"C:\Program Files\PowerShell\7\pwsh.exe"
            : "powershell.exe";
        Process.Start(new ProcessStartInfo
        {
            FileName = shellExe,
            Arguments = $"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"{scriptPath}\"",
            UseShellExecute = true,
            WindowStyle = ProcessWindowStyle.Hidden
        });

        _ = Task.Run(async () =>
        {
            await Task.Delay(350).ConfigureAwait(false);
            if (!_form.IsDisposed)
                _form.BeginInvoke(() => { try { _form.Close(); } catch { } });
        });

        return new { ok = true };
    }

    public void Dispose()
    {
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
        _http.Dispose();
    }
}
