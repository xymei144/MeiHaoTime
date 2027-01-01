using System.Drawing;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MeiHaoTime;

public sealed class MainForm : Form
{
    private readonly StoragePaths _paths;
    private readonly ProxyCoreManager _proxyCore;
    private readonly LocalMediaProxy _proxy;
    private readonly MpvHost _mpv;
    private readonly Panel _mpvPanel;
    private readonly WebView2 _webView;
    private readonly HostBridge _bridge;
    private bool _lastMaximized;
    private FormWindowState _preFsWindowState = FormWindowState.Normal;
    private Rectangle _preFsBounds;
    private Rectangle _lastNormalBounds;
    private bool _drawerExpanded;
    private FormWindowState _prePipWindowState = FormWindowState.Normal;
    private Rectangle _prePipBounds;
    private Size _prePipMinSize;
    private NotifyIcon? _trayIcon;
    private bool _forceExit;
    private FormWindowState _preTrayWindowState = FormWindowState.Normal;
    private WebView2? _webSourceView;
    private CoreWebView2Environment? _webSourceEnv;
    private string? _webSourceProxy;
    private int _webBlockedAds;
    private string _webLastSniffed = "";
    private int _webSessionGen = 0;
    private bool _webShouldBeVisible = false;

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    public bool IsFullscreen { get; private set; }
    public bool IsMiniPip { get; private set; }
    public bool IsDrawerExpanded => _drawerExpanded;
    internal bool InFullscreenTransition { get; private set; }

    private sealed class NoErasePanel : Panel
    {
        public NoErasePanel()
        {
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint, true);
        }
        protected override void OnPaintBackground(PaintEventArgs e) { }
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0014) { m.Result = (IntPtr)1; return; } // WM_ERASEBKGND
            base.WndProc(ref m);
        }
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.Style |= 0x02000000; // WS_CLIPCHILDREN
            return cp;
        }
    }

    private static readonly IntPtr HWND_TOP = IntPtr.Zero;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_FRAMECHANGED = 0x0020;
    private const uint SWP_NOCOPYBITS = 0x0100;
    private const uint SWP_NOOWNERZORDER = 0x0200;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_SHOWWINDOW = 0x0040;

    private const int WM_GETMINMAXINFO = 0x0024;
    private const int WM_NCCALCSIZE = 0x0083;
    private const int WM_NCHITTEST = 0x0084;
    private const int HTLEFT = 10;
    private const int HTRIGHT = 11;
    private const int HTTOP = 12;
    private const int HTTOPLEFT = 13;
    private const int HTTOPRIGHT = 14;
    private const int HTBOTTOM = 15;
    private const int HTBOTTOMLEFT = 16;
    private const int HTBOTTOMRIGHT = 17;

    private const int DWMWA_TRANSITIONS_FORCEDISABLED = 3;
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    private const int DWMWA_BORDER_COLOR = 34;
    private const int DWMWCP_DONOTROUND = 1;
    private const int DWMWCP_ROUND = 2;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MINMAXINFO
    {
        public POINT ptReserved;
        public POINT ptMaxSize;
        public POINT ptMaxPosition;
        public POINT ptMinTrackSize;
        public POINT ptMaxTrackSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NCCALCSIZE_PARAMS
    {
        public RECT rgrc0;
        public RECT rgrc1;
        public RECT rgrc2;
        public IntPtr lppos;
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    private static extern IntPtr BeginDeferWindowPos(int nNumWindows);

    [DllImport("user32.dll")]
    private static extern IntPtr DeferWindowPos(IntPtr hWinPosInfo, IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    private static extern bool EndDeferWindowPos(IntPtr hWinPosInfo);

    private string WindowStateFile => Path.Combine(_paths.DataRoot, "window.json");

    public MainForm()
    {
        _paths = new StoragePaths();
        _proxyCore = new ProxyCoreManager(_paths);
        _proxy = new LocalMediaProxy(_paths, _proxyCore);
        _proxy.Start();
        _mpv = new MpvHost();

        Text = "莓好时光";
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        BackColor = Color.FromArgb(14, 16, 21);
        FormBorderStyle = FormBorderStyle.Sizable;
        ControlBox = false;
        MinimumSize = new Size(760, 520);
        DoubleBuffered = true;
        Padding = Padding.Empty;
        Resize += (_, _) =>
        {
            bool isMax = WindowState == FormWindowState.Maximized;
            if (isMax != _lastMaximized)
            {
                _lastMaximized = isMax;
                _bridge?.SendEvent("window.stateChanged", new { maximized = isMax });
            }
            if (!IsFullscreen && !IsMiniPip && !InFullscreenTransition && WindowState == FormWindowState.Normal)
            {
                var wa = Screen.FromHandle(Handle).WorkingArea;
                if (Width >= MinimumSize.Width && Height >= MinimumSize.Height
                    && (Width < (int)(wa.Width * 0.96) || Height < (int)(wa.Height * 0.96)))
                {
                    _lastNormalBounds = Bounds;
                }
            }
        };

        ApplyInitialBounds();
        _lastMaximized = WindowState == FormWindowState.Maximized;
        if (WindowState == FormWindowState.Normal)
            _lastNormalBounds = Bounds;

        _mpvPanel = new NoErasePanel
        {
            Dock = DockStyle.Fill,
            BackColor = Color.Black,
            Visible = false
        };
        Controls.Add(_mpvPanel);

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(14, 16, 21)
        };
        Controls.Add(_webView);
        _webView.BringToFront();

        _bridge = new HostBridge(this, _webView, _paths, _proxy, _mpv, _mpvPanel, _proxyCore);
        InitTrayIcon();

        Load += async (_, _) => await InitWebViewAsync();
        FormClosing += (_, e) =>
        {
            SaveWindowBounds();
            if (!_forceExit && e.CloseReason == CloseReason.UserClosing && _bridge != null)
            {
                e.Cancel = true;
                _bridge.SendEvent("window.closeRequested", new { });
            }
        };
        FormClosed += (_, _) =>
        {
            if (_trayIcon != null)
            {
                _trayIcon.Visible = false;
                _trayIcon.Dispose();
                _trayIcon = null;
            }
            _bridge.Dispose();
            _mpv.Dispose();
            _proxy.Dispose();
            _proxyCore.Dispose();
        };
    }

    private void InitTrayIcon()
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add("显示主窗口", null, (_, _) => BringToFrontFromTray());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出莓好时光", null, (_, _) => ForceExit());

        _trayIcon = new NotifyIcon
        {
            Icon = Icon ?? SystemIcons.Application,
            Text = "莓好时光",
            ContextMenuStrip = menu,
            Visible = true
        };
        _trayIcon.DoubleClick += (_, _) => BringToFrontFromTray();
        _trayIcon.MouseClick += (_, e) =>
        {
            if (e.Button == MouseButtons.Left)
                BringToFrontFromTray();
        };
    }

    public void HideToTray()
    {
        if (WindowState != FormWindowState.Minimized)
            _preTrayWindowState = WindowState;
        Hide();
    }

    public void BringToFrontFromTray()
    {
        if (!Visible)
            Show();
        if (WindowState == FormWindowState.Minimized)
            WindowState = _preTrayWindowState == FormWindowState.Minimized ? FormWindowState.Normal : _preTrayWindowState;
        Activate();
        BringToFront();
        if (!IsMiniPip)
        {
            TopMost = true;
            TopMost = false;
        }
        SetForegroundWindow(Handle);
        PerformLayout();
        if (_webShouldBeVisible && _webSourceView != null)
            _webSourceView.Focus();
        else
            _webView.Focus();
    }

    public void ForceExit()
    {
        _forceExit = true;
        Close();
    }

    private (int defW, int defH, Rectangle wa) GetDefaultBounds(Screen? screen = null)
    {
        var wa = (screen ?? Screen.PrimaryScreen)?.WorkingArea ?? new Rectangle(0, 0, 1440, 900);
        int maxW = Math.Max(MinimumSize.Width, wa.Width - 40);
        int minW = Math.Min(1360, maxW);
        int maxH = Math.Max(MinimumSize.Height, wa.Height - 40);
        int minH = Math.Min(840, maxH);
        int defW = Math.Clamp((int)(wa.Width * 0.92), minW, maxW);
        int defH = Math.Clamp((int)(wa.Height * 0.92), minH, maxH);
        return (defW, defH, wa);
    }

    private void ApplyInitialBounds()
    {
        var (defW, defH, wa) = GetDefaultBounds();

        try
        {
            if (File.Exists(WindowStateFile))
            {
                var doc = JsonDocument.Parse(File.ReadAllText(WindowStateFile)).RootElement;
                int ver = doc.TryGetProperty("ver", out var verEl) ? verEl.GetInt32() : 0;
                if (ver >= 3)
                {
                    var mode = doc.TryGetProperty("mode", out var mEl) ? (mEl.GetString() ?? "auto") : "auto";
                    if (mode == "maximized")
                    {
                        Width = defW;
                        Height = defH;
                        StartPosition = FormStartPosition.CenterScreen;
                        WindowState = FormWindowState.Maximized;
                        return;
                    }
                    if (mode == "custom")
                    {
                        int cw = doc.TryGetProperty("customW", out var cwEl) ? cwEl.GetInt32() : defW;
                        int ch = doc.TryGetProperty("customH", out var chEl) ? chEl.GetInt32() : defH;
                        Width = Math.Clamp(cw, MinimumSize.Width, wa.Width);
                        Height = Math.Clamp(ch, MinimumSize.Height, wa.Height);
                        StartPosition = FormStartPosition.CenterScreen;
                        return;
                    }
                    if (mode == "remember")
                    {
                        int lw = doc.TryGetProperty("lastW", out var lwEl) ? lwEl.GetInt32() : defW;
                        int lh = doc.TryGetProperty("lastH", out var lhEl) ? lhEl.GetInt32() : defH;
                        Width = Math.Clamp(lw, MinimumSize.Width, wa.Width);
                        Height = Math.Clamp(lh, MinimumSize.Height, wa.Height);
                        StartPosition = FormStartPosition.CenterScreen;
                        return;
                    }
                }
            }
        }
        catch { }

        Width = defW;
        Height = defH;
        StartPosition = FormStartPosition.CenterScreen;
    }

    public object ApplyDefaultWindowSize(string mode, int customW, int customH, bool applyNow)
    {
        var screen = Screen.FromControl(this);
        var (defW, defH, wa) = GetDefaultBounds(screen);
        int clampedW = Math.Clamp(customW > 0 ? customW : defW, MinimumSize.Width, wa.Width);
        int clampedH = Math.Clamp(customH > 0 ? customH : defH, MinimumSize.Height, wa.Height);

        try
        {
            var cur = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            var json = JsonSerializer.Serialize(new
            {
                ver = 3,
                mode,
                customW = clampedW,
                customH = clampedH,
                lastW = cur.Width,
                lastH = cur.Height
            });
            File.WriteAllText(WindowStateFile, json);
        }
        catch { }

        if (applyNow)
        {
            if (mode == "maximized")
            {
                WindowState = FormWindowState.Maximized;
            }
            else
            {
                if (WindowState == FormWindowState.Maximized)
                    WindowState = FormWindowState.Normal;
                if (mode != "remember")
                {
                    int targetW = mode == "custom" ? clampedW : defW;
                    int targetH = mode == "custom" ? clampedH : defH;
                    int left = wa.Left + Math.Max(0, (wa.Width - targetW) / 2);
                    int top = wa.Top + Math.Max(0, (wa.Height - targetH) / 2);
                    Bounds = new Rectangle(left, top, targetW, targetH);
                }
            }
        }

        return new
        {
            mode,
            width = Width,
            height = Height,
            maximized = WindowState == FormWindowState.Maximized,
            screenWidth = wa.Width,
            screenHeight = wa.Height
        };
    }

    protected override void OnPaintBackground(PaintEventArgs e)
    {
        if (_mpvPanel != null && _mpvPanel.Visible) return;
        base.OnPaintBackground(e);
    }

    private void SetDwmTransitionsDisabled(bool disable)
    {
        try
        {
            int val = disable ? 1 : 0;
            DwmSetWindowAttribute(Handle, DWMWA_TRANSITIONS_FORCEDISABLED, ref val, sizeof(int));
        }
        catch { }
    }

    internal void SetMpvPlaybackActive(bool active)
    {
        BackColor = active ? Color.Black : Color.FromArgb(14, 16, 21);
    }

    public bool SetDrawerExpanded(bool open)
    {
        _drawerExpanded = false;
        if (_mpvPanel.Dock != DockStyle.Fill)
            _mpvPanel.Dock = DockStyle.Fill;
        return false;
    }

    public bool SetMiniPip(bool enable)
    {
        if (enable == IsMiniPip) return IsMiniPip;
        if (enable)
        {
            if (IsFullscreen) SetFullscreen(false);
            if (_drawerExpanded) SetDrawerExpanded(false);
            _prePipWindowState = WindowState;
            _prePipBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            _prePipMinSize = MinimumSize;
            IsMiniPip = true;
            MinimumSize = new Size(360, 202);
            if (WindowState != FormWindowState.Normal) WindowState = FormWindowState.Normal;
            TopMost = true;
            var wa = Screen.FromControl(this).WorkingArea;
            int pipW = Math.Min(540, Math.Max(360, wa.Width / 3));
            int pipH = (int)Math.Round(pipW * 9.0 / 16.0);
            int left = wa.Right - pipW - 20;
            int top = wa.Bottom - pipH - 20;
            SetWindowPos(Handle, HWND_TOP, left, top, pipW, pipH, SWP_NOOWNERZORDER | SWP_SHOWWINDOW);
        }
        else
        {
            IsMiniPip = false;
            TopMost = false;
            MinimumSize = _prePipMinSize;
            if (_prePipWindowState == FormWindowState.Maximized)
            {
                WindowState = FormWindowState.Maximized;
            }
            else
            {
                if (WindowState == FormWindowState.Maximized) WindowState = FormWindowState.Normal;
                if (_prePipBounds.Width >= MinimumSize.Width && _prePipBounds.Height >= MinimumSize.Height)
                    SetWindowPos(Handle, HWND_TOP, _prePipBounds.Left, _prePipBounds.Top, _prePipBounds.Width, _prePipBounds.Height, SWP_NOOWNERZORDER | SWP_SHOWWINDOW);
            }
        }
        return IsMiniPip;
    }

    private Rectangle GetCleanNormalBounds()
    {
        var screen = Screen.FromControl(this);
        var (defW, defH, wa) = GetDefaultBounds(screen);
        if (_lastNormalBounds.Width >= MinimumSize.Width && _lastNormalBounds.Height >= MinimumSize.Height
            && (_lastNormalBounds.Width < (int)(wa.Width * 0.96) || _lastNormalBounds.Height < (int)(wa.Height * 0.96)))
        {
            int x = Math.Clamp(_lastNormalBounds.X, wa.Left, Math.Max(wa.Left, wa.Right - _lastNormalBounds.Width));
            int y = Math.Clamp(_lastNormalBounds.Y, wa.Top, Math.Max(wa.Top, wa.Bottom - _lastNormalBounds.Height));
            return new Rectangle(x, y, _lastNormalBounds.Width, _lastNormalBounds.Height);
        }
        int left = wa.Left + Math.Max(0, (wa.Width - defW) / 2);
        int top = wa.Top + Math.Max(0, (wa.Height - defH) / 2);
        return new Rectangle(left, top, defW, defH);
    }

    public bool ToggleMaximizeOrRestore()
    {
        if (IsMiniPip)
        {
            SetMiniPip(false);
            return WindowState == FormWindowState.Maximized;
        }
        if (IsFullscreen)
        {
            SetFullscreen(false);
            if (WindowState == FormWindowState.Maximized)
                WindowState = FormWindowState.Normal;
            var clean = GetCleanNormalBounds();
            SetWindowPos(Handle, HWND_TOP, clean.Left, clean.Top, clean.Width, clean.Height, SWP_NOZORDER | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
            return false;
        }
        if (WindowState == FormWindowState.Maximized)
        {
            WindowState = FormWindowState.Normal;
            var clean = GetCleanNormalBounds();
            SetWindowPos(Handle, HWND_TOP, clean.Left, clean.Top, clean.Width, clean.Height, SWP_NOZORDER | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
            return false;
        }

        var wa = Screen.FromHandle(Handle).WorkingArea;
        if (Width >= MinimumSize.Width && Height >= MinimumSize.Height
            && (Width < (int)(wa.Width * 0.96) || Height < (int)(wa.Height * 0.96)))
        {
            _lastNormalBounds = Bounds;
        }
        try
        {
            int corner = DWMWCP_ROUND;
            DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));
        }
        catch { }
        WindowState = FormWindowState.Maximized;
        return true;
    }

    public bool ToggleFullscreen() => SetFullscreen(!IsFullscreen);

    public bool SetFullscreen(bool enable)
    {
        if (enable == IsFullscreen) return IsFullscreen;
        if (enable && _drawerExpanded) SetDrawerExpanded(false);
        if (enable && IsMiniPip) SetMiniPip(false);

        InFullscreenTransition = true;
        SetDwmTransitionsDisabled(true);
        SuspendLayout();
        _bridge?.BeginFullscreenOverlayTransition();
        try
        {
            var screen = Screen.FromHandle(Handle);
            if (enable)
            {
                _preFsWindowState = WindowState;
                _preFsBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                IsFullscreen = true;
                if (WindowState == FormWindowState.Maximized)
                    WindowState = FormWindowState.Normal;
                try
                {
                    int corner = DWMWCP_DONOTROUND;
                    DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));
                }
                catch { }

                var targetBounds = screen.Bounds;
                var ovHwnd = _bridge?.GetOverlayHandleForSync() ?? IntPtr.Zero;
                bool deferredOk = false;
                if (ovHwnd != IntPtr.Zero)
                {
                    var hdwp = BeginDeferWindowPos(2);
                    if (hdwp != IntPtr.Zero)
                    {
                        hdwp = DeferWindowPos(hdwp, Handle, HWND_TOP, targetBounds.Left, targetBounds.Top, targetBounds.Width, targetBounds.Height, SWP_NOOWNERZORDER | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
                        if (hdwp != IntPtr.Zero)
                            hdwp = DeferWindowPos(hdwp, ovHwnd, HWND_TOP, targetBounds.Left, targetBounds.Top, targetBounds.Width, targetBounds.Height, SWP_NOACTIVATE);
                        if (hdwp != IntPtr.Zero)
                            deferredOk = EndDeferWindowPos(hdwp);
                    }
                }
                if (!deferredOk)
                {
                    SetWindowPos(Handle, HWND_TOP, targetBounds.Left, targetBounds.Top, targetBounds.Width, targetBounds.Height, SWP_NOOWNERZORDER | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
                }
                else
                {
                    _bridge?.MarkOverlaySyncedBounds(targetBounds);
                }
            }
            else
            {
                IsFullscreen = false;
                try
                {
                    int corner = DWMWCP_ROUND;
                    DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));
                }
                catch { }

                if (_preFsWindowState == FormWindowState.Maximized)
                {
                    WindowState = FormWindowState.Maximized;
                }
                else
                {
                    var wa = screen.WorkingArea;
                    var targetBounds = (_preFsBounds.Width >= MinimumSize.Width && _preFsBounds.Height >= MinimumSize.Height
                        && (_preFsBounds.Width < (int)(wa.Width * 0.96) || _preFsBounds.Height < (int)(wa.Height * 0.96)))
                        ? _preFsBounds
                        : GetCleanNormalBounds();
                    var ovHwnd = _bridge?.GetOverlayHandleForSync() ?? IntPtr.Zero;
                    bool deferredOk = false;
                    if (ovHwnd != IntPtr.Zero)
                    {
                        var hdwp = BeginDeferWindowPos(2);
                        if (hdwp != IntPtr.Zero)
                        {
                            hdwp = DeferWindowPos(hdwp, Handle, HWND_TOP, targetBounds.Left, targetBounds.Top, targetBounds.Width, targetBounds.Height, SWP_NOOWNERZORDER | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
                            if (hdwp != IntPtr.Zero)
                                hdwp = DeferWindowPos(hdwp, ovHwnd, HWND_TOP, targetBounds.Left, targetBounds.Top, targetBounds.Width, targetBounds.Height, SWP_NOACTIVATE);
                            if (hdwp != IntPtr.Zero)
                                deferredOk = EndDeferWindowPos(hdwp);
                        }
                    }
                    if (!deferredOk)
                    {
                        SetWindowPos(Handle, HWND_TOP, targetBounds.Left, targetBounds.Top, targetBounds.Width, targetBounds.Height, SWP_NOOWNERZORDER | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
                    }
                    else
                    {
                        _bridge?.MarkOverlaySyncedBounds(targetBounds);
                    }
                }
            }
        }
        finally
        {
            ResumeLayout(true);
            InFullscreenTransition = false;
            _bridge?.SyncMpvOverlay();
            _bridge?.EndFullscreenOverlayTransition();
            SetDwmTransitionsDisabled(false);
            _bridge?.SendEvent("window.stateChanged", new
            {
                maximized = !IsFullscreen && WindowState == FormWindowState.Maximized,
                fullscreen = IsFullscreen,
                topMost = IsMiniPip
            });
        }
        return IsFullscreen;
    }

    private void SaveWindowBounds()
    {
        try
        {
            var b = IsFullscreen
                ? _preFsBounds
                : (IsMiniPip ? _prePipBounds : (WindowState == FormWindowState.Normal ? Bounds : RestoreBounds));
            string mode = "auto";
            int customW = b.Width;
            int customH = b.Height;
            if (File.Exists(WindowStateFile))
            {
                var doc = JsonDocument.Parse(File.ReadAllText(WindowStateFile)).RootElement;
                if (doc.TryGetProperty("ver", out var verEl) && verEl.GetInt32() >= 3)
                {
                    mode = doc.TryGetProperty("mode", out var mEl) ? (mEl.GetString() ?? "auto") : "auto";
                    customW = doc.TryGetProperty("customW", out var cwEl) ? cwEl.GetInt32() : b.Width;
                    customH = doc.TryGetProperty("customH", out var chEl) ? chEl.GetInt32() : b.Height;
                }
            }
            var json = JsonSerializer.Serialize(new
            {
                ver = 3,
                mode,
                customW,
                customH,
                lastW = b.Width,
                lastH = b.Height
            });
            File.WriteAllText(WindowStateFile, json);
        }
        catch { }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int dark = 1;
            DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int));
            int corner = DWMWCP_ROUND;
            DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));
            int borderColor = 0x00282320;
            DwmSetWindowAttribute(Handle, DWMWA_BORDER_COLOR, ref borderColor, sizeof(int));
        }
        catch { }
    }

    private int ReadImageCacheLimitMb()
    {
        try
        {
            var dir = _paths.GetSpaceDir("primary");
            if (Directory.Exists(dir))
            {
                foreach (var f in Directory.GetFiles(dir, "settings_*.json"))
                {
                    using var doc = JsonDocument.Parse(File.ReadAllText(f));
                    if (doc.RootElement.TryGetProperty("imageCacheMb", out var el) && el.TryGetInt32(out var mb))
                        return Math.Clamp(mb, 50, 500);
                }
            }
        }
        catch { }
        return 100;
    }

    private async Task InitWebViewAsync()
    {
        int cacheMb = ReadImageCacheLimitMb();
        long cacheBytes = (long)cacheMb * 1024L * 1024L;
        long mediaBytes = (long)Math.Min(32, Math.Max(16, cacheMb / 3)) * 1024L * 1024L;
        var opts = new CoreWebView2EnvironmentOptions(
            $"--autoplay-policy=no-user-gesture-required --disk-cache-size={cacheBytes} --media-cache-size={mediaBytes}");
        var env = await CoreWebView2Environment.CreateAsync(null, _paths.WebViewUserData, opts);
        await _webView.EnsureCoreWebView2Async(env);

        var settings = _webView.CoreWebView2.Settings;
        settings.IsStatusBarEnabled = false;
        settings.AreDefaultContextMenusEnabled = true;
        settings.IsZoomControlEnabled = false;
        settings.IsNonClientRegionSupportEnabled = true;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
#if !DEBUG
        settings.AreDevToolsEnabled = false;
#endif

        _webView.CoreWebView2.WebMessageReceived += _bridge.OnWebMessageReceived;
        _webView.CoreWebView2.ContextMenuRequested += (_, args) =>
        {
            var tgt = args.ContextMenuTarget;
            if (!tgt.IsEditable && !tgt.HasSelection)
            {
                args.Handled = true;
                return;
            }
            var allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "cut", "copy", "paste", "selectAll" };
            for (int i = args.MenuItems.Count - 1; i >= 0; i--)
            {
                if (!allowed.Contains(args.MenuItems[i].Name))
                    args.MenuItems.RemoveAt(i);
            }
        };
        _webView.CoreWebView2.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
        };

        var appVer = typeof(MainForm).Assembly.GetName().Version?.ToString(3) ?? "1.0.8";
        try
        {
            var verMarker = Path.Combine(_paths.DataRoot, "last_app_version.txt");
            var prevVer = File.Exists(verMarker) ? File.ReadAllText(verMarker).Trim() : "";
            if (!string.Equals(prevVer, appVer, StringComparison.Ordinal))
            {
                await _webView.CoreWebView2.Profile.ClearBrowsingDataAsync(
                    CoreWebView2BrowsingDataKinds.DiskCache | CoreWebView2BrowsingDataKinds.CacheStorage);
                File.WriteAllText(verMarker, appVer);
            }
        }
        catch { }

        _webView.Source = new Uri($"{_proxy.BaseUrl}/index.html?v={appVer}");
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero)
        {
            if (IsFullscreen)
            {
                m.Result = IntPtr.Zero;
                return;
            }
            if (IsZoomed(Handle))
            {
                var p = Marshal.PtrToStructure<NCCALCSIZE_PARAMS>(m.LParam);
                var wa = Screen.FromHandle(Handle).WorkingArea;
                // 仅当系统将最大化窗口外框推至工作区外（如 Aero Snap 溢出）时，才将客户区裁齐到工作区，
                // 避免与 WM_GETMINMAXINFO 叠加缩进导致四周出现 8px 黑边。
                if (p.rgrc0.Left < wa.Left) p.rgrc0.Left = wa.Left;
                if (p.rgrc0.Top < wa.Top) p.rgrc0.Top = wa.Top;
                if (p.rgrc0.Right > wa.Right) p.rgrc0.Right = wa.Right;
                if (p.rgrc0.Bottom > wa.Bottom) p.rgrc0.Bottom = wa.Bottom;
                Marshal.StructureToPtr(p, m.LParam, true);
            }
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == WM_GETMINMAXINFO)
        {
            var mmi = Marshal.PtrToStructure<MINMAXINFO>(m.LParam);
            var screen = Screen.FromHandle(Handle);
            var wa = screen.WorkingArea;
            var ma = screen.Bounds;
            if (IsFullscreen)
            {
                mmi.ptMaxPosition.X = 0;
                mmi.ptMaxPosition.Y = 0;
                mmi.ptMaxSize.X = ma.Width;
                mmi.ptMaxSize.Y = ma.Height;
            }
            else
            {
                mmi.ptMaxPosition.X = Math.Abs(wa.Left - ma.Left);
                mmi.ptMaxPosition.Y = Math.Abs(wa.Top - ma.Top);
                mmi.ptMaxSize.X = wa.Width;
                mmi.ptMaxSize.Y = wa.Height;
            }
            mmi.ptMinTrackSize.X = MinimumSize.Width;
            mmi.ptMinTrackSize.Y = MinimumSize.Height;
            Marshal.StructureToPtr(mmi, m.LParam, true);
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == WM_NCHITTEST && !IsFullscreen && WindowState == FormWindowState.Normal)
        {
            const int grip = 8;
            int sx = (short)(m.LParam.ToInt64() & 0xFFFF);
            int sy = (short)((m.LParam.ToInt64() >> 16) & 0xFFFF);
            var pt = PointToClient(new Point(sx, sy));
            bool left = pt.X <= grip;
            bool right = pt.X >= ClientSize.Width - grip;
            bool top = pt.Y <= grip;
            bool bottom = pt.Y >= ClientSize.Height - grip;
            if (top && left) { m.Result = (IntPtr)HTTOPLEFT; return; }
            if (top && right) { m.Result = (IntPtr)HTTOPRIGHT; return; }
            if (bottom && left) { m.Result = (IntPtr)HTBOTTOMLEFT; return; }
            if (bottom && right) { m.Result = (IntPtr)HTBOTTOMRIGHT; return; }
            if (left) { m.Result = (IntPtr)HTLEFT; return; }
            if (right) { m.Result = (IntPtr)HTRIGHT; return; }
            if (top) { m.Result = (IntPtr)HTTOP; return; }
            if (bottom) { m.Result = (IntPtr)HTBOTTOM; return; }
        }
        if (m.Msg == 0x020C) // WM_XBUTTONUP
        {
            int xbtn = (int)((m.WParam.ToInt64() >> 16) & 0xFFFF);
            if (xbtn == 1) _webView?.CoreWebView2?.ExecuteScriptAsync("window.__mhtNavBack?.()");
            else if (xbtn == 2) _webView?.CoreWebView2?.ExecuteScriptAsync("window.__mhtNavForward?.()");
            m.Result = (IntPtr)1;
            return;
        }
        if (m.Msg == 0x0319) // WM_APPCOMMAND
        {
            int cmd = (int)((m.LParam.ToInt64() >> 16) & 0xFFF);
            if (cmd == 1) // APPCOMMAND_BROWSER_BACKWARD
            {
                _webView?.CoreWebView2?.ExecuteScriptAsync("window.__mhtNavBack?.()");
                m.Result = (IntPtr)1;
                return;
            }
            if (cmd == 2) // APPCOMMAND_BROWSER_FORWARD
            {
                _webView?.CoreWebView2?.ExecuteScriptAsync("window.__mhtNavForward?.()");
                m.Result = (IntPtr)1;
                return;
            }
        }
        base.WndProc(ref m);
    }

    public async Task<object> AttachWebSourceAsync(string url, Rectangle bounds, string? proxyUrl, Action<string, object?> emitEvent)
    {
        if (InvokeRequired)
        {
            return await (Task<object>)Invoke(() => AttachWebSourceAsync(url, bounds, proxyUrl, emitEvent));
        }

        int myGen = ++_webSessionGen;
        _webShouldBeVisible = true;

        var normalizedProxy = string.Equals(proxyUrl, "__DIRECT__", StringComparison.OrdinalIgnoreCase) || string.IsNullOrWhiteSpace(proxyUrl)
            ? null
            : proxyUrl.Trim();

        if (_webSourceView != null && !string.Equals(_webSourceProxy, normalizedProxy, StringComparison.OrdinalIgnoreCase))
        {
            try { Controls.Remove(_webSourceView); _webSourceView.Dispose(); } catch { }
            _webSourceView = null;
            _webSourceEnv = null;
        }

        if (_webSourceView == null)
        {
            _webSourceProxy = normalizedProxy;
            _webBlockedAds = 0;
            _webLastSniffed = "";
            var profileFolder = string.IsNullOrWhiteSpace(normalizedProxy) ? "web_browser_direct" : "web_browser_proxy";
            var userDir = Path.Combine(_paths.WebViewUserData, profileFolder);
            Directory.CreateDirectory(userDir);
            const string args = "--autoplay-policy=no-user-gesture-required";
            var fullArgs = string.IsNullOrWhiteSpace(normalizedProxy) ? args : $"--proxy-server={normalizedProxy} {args}";
            var opts = new CoreWebView2EnvironmentOptions(fullArgs);
            _webSourceEnv = await CoreWebView2Environment.CreateAsync(null, userDir, opts);
            if (myGen != _webSessionGen || !_webShouldBeVisible)
                return new { ok = false, cancelled = true };

            var wv = new WebView2
            {
                Bounds = bounds,
                DefaultBackgroundColor = Color.FromArgb(12, 14, 20),
                Visible = false
            };
            Controls.Add(wv);
            await wv.EnsureCoreWebView2Async(_webSourceEnv);

            var core = wv.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;

            void EmitState(bool loading)
            {
                try
                {
                    if (!_webShouldBeVisible) return;
                    var src = core.Source ?? "";
                    if (string.IsNullOrWhiteSpace(src) || src.StartsWith("about:blank", StringComparison.OrdinalIgnoreCase)) return;
                    emitEvent("webView.state", new
                    {
                        url = src,
                        title = core.DocumentTitle ?? "",
                        canGoBack = core.CanGoBack,
                        canGoForward = core.CanGoForward,
                        loading,
                        blockedAds = _webBlockedAds
                    });
                }
                catch { }
            }

            core.NavigationStarting += (_, navArgs) =>
            {
                try
                {
                    var navUri = navArgs.Uri ?? "";
                    if (!string.IsNullOrWhiteSpace(navUri) && !navUri.StartsWith("about:blank", StringComparison.OrdinalIgnoreCase))
                    {
                        var curBase = (core.Source ?? "").Split('#')[0];
                        var nextBase = navUri.Split('#')[0];
                        if (!string.Equals(curBase, nextBase, StringComparison.OrdinalIgnoreCase))
                        {
                            _webLastSniffed = "";
                        }
                    }
                }
                catch { }
                EmitState(true);
            };
            core.NavigationCompleted += (_, _) => EmitState(false);
            core.SourceChanged += (_, _) => EmitState(false);
            core.DocumentTitleChanged += (_, _) => EmitState(false);
            core.ContainsFullScreenElementChanged += (_, _) =>
            {
                try { SetFullscreen(core.ContainsFullScreenElement); } catch { }
            };

            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                try
                {
                    var curHost = Uri.TryCreate(core.Source ?? "", UriKind.Absolute, out var cu) ? cu.Host : "";
                    var tgtHost = Uri.TryCreate(e.Uri ?? "", UriKind.Absolute, out var tu) ? tu.Host : "";
                    if (!string.IsNullOrEmpty(curHost) && string.Equals(curHost, tgtHost, StringComparison.OrdinalIgnoreCase))
                    {
                        core.Navigate(e.Uri);
                    }
                    else
                    {
                        _webBlockedAds++;
                        EmitState(false);
                    }
                }
                catch { }
            };

            core.WebResourceResponseReceived += (_, respArgs) =>
            {
                try
                {
                    var status = respArgs.Response.StatusCode;
                    if (status < 200 || status >= 300) return;

                    var rUrl = respArgs.Request.Uri ?? "";
                    if (string.IsNullOrWhiteSpace(rUrl) || rUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return;

                    var cleanUrl = rUrl.Split('?')[0].Split('#')[0].ToLowerInvariant();
                    if (System.Text.RegularExpressions.Regex.IsMatch(
                        cleanUrl,
                        @"\.(ts|m4s|aac|vtt|srt|key|js|css|png|jpe?g|webp|gif|svg|ico|woff2?|wasm|html?|json)$"))
                    {
                        return;
                    }

                    var ctype = respArgs.Response.Headers.Contains("Content-Type") ? respArgs.Response.Headers.GetHeader("Content-Type") : "";
                    if (ctype.Contains("mp2t", StringComparison.OrdinalIgnoreCase)) return;

                    long.TryParse(respArgs.Response.Headers.Contains("Content-Length") ? respArgs.Response.Headers.GetHeader("Content-Length") : "0", out var clen);

                    bool isManifest = ctype.Contains("mpegurl", StringComparison.OrdinalIgnoreCase)
                        || ctype.Contains("dash+xml", StringComparison.OrdinalIgnoreCase)
                        || cleanUrl.EndsWith(".m3u8")
                        || cleanUrl.EndsWith(".mpd")
                        || rUrl.Contains(".m3u8?", StringComparison.OrdinalIgnoreCase)
                        || rUrl.Contains(".mpd?", StringComparison.OrdinalIgnoreCase);

                    bool isDirectVideo = (ctype.StartsWith("video/", StringComparison.OrdinalIgnoreCase) && !ctype.Contains("mp2t", StringComparison.OrdinalIgnoreCase))
                        || cleanUrl.EndsWith(".mp4")
                        || cleanUrl.EndsWith(".flv")
                        || cleanUrl.EndsWith(".mkv")
                        || cleanUrl.EndsWith(".webm")
                        || (ctype.Contains("octet-stream", StringComparison.OrdinalIgnoreCase) && clen >= 2_000_000);

                    if (!isManifest && !isDirectVideo) return;

                    var prevClean = (_webLastSniffed ?? "").Split('?')[0].Split('#')[0].ToLowerInvariant();
                    bool prevIsManifest = prevClean.EndsWith(".m3u8") || prevClean.EndsWith(".mpd");
                    if (prevIsManifest && !isManifest) return;
                    if (string.Equals(_webLastSniffed, rUrl, StringComparison.OrdinalIgnoreCase)) return;

                    _webLastSniffed = rUrl;
                    var reqHdrs = respArgs.Request.Headers;
                    var hdrs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    var refVal = reqHdrs.Contains("Referer") ? reqHdrs.GetHeader("Referer") : (core.Source ?? url);
                    if (!string.IsNullOrWhiteSpace(refVal)) hdrs["Referer"] = refVal;
                    if (reqHdrs.Contains("User-Agent"))
                    {
                        var ua = reqHdrs.GetHeader("User-Agent");
                        if (!string.IsNullOrWhiteSpace(ua)) hdrs["User-Agent"] = ua;
                    }
                    if (reqHdrs.Contains("Origin"))
                    {
                        var origin = reqHdrs.GetHeader("Origin");
                        if (!string.IsNullOrWhiteSpace(origin)) hdrs["Origin"] = origin;
                    }
                    if (reqHdrs.Contains("Cookie"))
                    {
                        var cookie = reqHdrs.GetHeader("Cookie");
                        if (!string.IsNullOrWhiteSpace(cookie)) hdrs["Cookie"] = cookie;
                    }

                    emitEvent("webView.sniffed", new { url = rUrl, headers = hdrs, isManifest });
                }
                catch { }
            };

            _webSourceView = wv;
            if (myGen != _webSessionGen || !_webShouldBeVisible)
            {
                wv.Visible = false;
                wv.SendToBack();
                return new { ok = false, cancelled = true };
            }
            wv.Visible = true;
            wv.BringToFront();
        }
        else
        {
            if (myGen != _webSessionGen || !_webShouldBeVisible)
            {
                _webSourceView.Visible = false;
                _webSourceView.SendToBack();
                return new { ok = false, cancelled = true };
            }
            _webSourceView.Bounds = bounds;
            _webSourceView.Visible = true;
            _webSourceView.BringToFront();
        }

        if (!string.IsNullOrWhiteSpace(url) && Uri.TryCreate(url, UriKind.Absolute, out _))
        {
            var cur = _webSourceView.CoreWebView2?.Source ?? "";
            if (!string.Equals(cur, url, StringComparison.OrdinalIgnoreCase))
            {
                _webLastSniffed = "";
                _webSourceView.CoreWebView2?.Navigate(url);
            }
        }
        return new { ok = true };
    }

    public object ResizeWebSource(Rectangle bounds)
    {
        if (_webSourceView != null && _webShouldBeVisible)
        {
            _webSourceView.Bounds = bounds;
        }
        return new { ok = true };
    }

    public object HideWebSource(bool stopMedia = false)
    {
        _webSessionGen++;
        _webShouldBeVisible = false;
        if (_webSourceView != null)
        {
            _webSourceView.Visible = false;
            _webSourceView.SendToBack();
            if (stopMedia)
            {
                _webLastSniffed = "";
                try { _webSourceView.CoreWebView2?.Navigate("about:blank"); } catch { }
            }
        }
        return new { ok = true };
    }

    public object WebSourceGoBack()
    {
        if (_webSourceView?.CoreWebView2?.CanGoBack == true) _webSourceView.CoreWebView2.GoBack();
        return new { ok = true };
    }

    public object WebSourceGoForward()
    {
        if (_webSourceView?.CoreWebView2?.CanGoForward == true) _webSourceView.CoreWebView2.GoForward();
        return new { ok = true };
    }

    public object WebSourceReload()
    {
        _webSourceView?.CoreWebView2?.Reload();
        return new { ok = true };
    }
}
