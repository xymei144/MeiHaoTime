using System.Drawing;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MeiHaoTime;

public sealed class MainForm : Form
{
    private readonly StoragePaths _paths;
    private readonly LocalMediaProxy _proxy;
    private readonly MpvHost _mpv;
    private readonly Panel _mpvPanel;
    private readonly WebView2 _webView;
    private readonly HostBridge _bridge;
    private bool _lastMaximized;
    private FormWindowState _preFsWindowState = FormWindowState.Normal;
    private Rectangle _preFsBounds;
    private int _preFsStyle;

    public bool IsFullscreen { get; private set; }

    private const int GWL_STYLE = -16;
    private const int WS_CAPTION = 0x00C00000;
    private const int WS_THICKFRAME = 0x00040000;
    private static readonly IntPtr HWND_TOP = IntPtr.Zero;
    private const uint SWP_FRAMECHANGED = 0x0020;
    private const uint SWP_NOOWNERZORDER = 0x0200;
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
    private static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll")]
    private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    private string WindowStateFile => Path.Combine(_paths.DataRoot, "window.json");

    public MainForm()
    {
        _paths = new StoragePaths();
        _proxy = new LocalMediaProxy(_paths);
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
        };

        ApplyInitialBounds();
        _lastMaximized = WindowState == FormWindowState.Maximized;

        _mpvPanel = new Panel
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

        _bridge = new HostBridge(this, _webView, _paths, _proxy, _mpv, _mpvPanel);

        Load += async (_, _) => await InitWebViewAsync();
        FormClosing += (_, _) => SaveWindowBounds();
        FormClosed += (_, _) =>
        {
            _bridge.Dispose();
            _mpv.Dispose();
            _proxy.Dispose();
        };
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

    public bool ToggleFullscreen() => SetFullscreen(!IsFullscreen);

    public bool SetFullscreen(bool enable)
    {
        if (enable == IsFullscreen) return IsFullscreen;

        if (enable)
        {
            _preFsWindowState = WindowState;
            _preFsBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            _preFsStyle = GetWindowLong(Handle, GWL_STYLE);

            IsFullscreen = true;
            if (WindowState == FormWindowState.Maximized)
                WindowState = FormWindowState.Normal;

            try
            {
                int corner = DWMWCP_DONOTROUND;
                DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));
            }
            catch { }

            if (_preFsStyle != 0)
                SetWindowLong(Handle, GWL_STYLE, _preFsStyle & ~(WS_CAPTION | WS_THICKFRAME));

            var sb = Screen.FromHandle(Handle).Bounds;
            SetWindowPos(Handle, HWND_TOP, sb.Left, sb.Top, sb.Width, sb.Height, SWP_FRAMECHANGED | SWP_NOOWNERZORDER | SWP_SHOWWINDOW);
            _bridge?.SendEvent("window.stateChanged", new { maximized = false, fullscreen = true });
        }
        else
        {
            IsFullscreen = false;
            if (_preFsStyle != 0)
                SetWindowLong(Handle, GWL_STYLE, _preFsStyle);

            try
            {
                int corner = DWMWCP_ROUND;
                DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));
            }
            catch { }

            if (_preFsWindowState == FormWindowState.Maximized)
            {
                SetWindowPos(Handle, HWND_TOP, _preFsBounds.Left, _preFsBounds.Top, _preFsBounds.Width, _preFsBounds.Height, SWP_FRAMECHANGED | SWP_NOOWNERZORDER);
                WindowState = FormWindowState.Maximized;
            }
            else
            {
                SetWindowPos(Handle, HWND_TOP, _preFsBounds.Left, _preFsBounds.Top, _preFsBounds.Width, _preFsBounds.Height, SWP_FRAMECHANGED | SWP_NOOWNERZORDER | SWP_SHOWWINDOW);
            }

            _bridge?.SendEvent("window.stateChanged", new { maximized = WindowState == FormWindowState.Maximized, fullscreen = false });
        }

        return IsFullscreen;
    }

    private void SaveWindowBounds()
    {
        try
        {
            var b = IsFullscreen
                ? _preFsBounds
                : (WindowState == FormWindowState.Normal ? Bounds : RestoreBounds);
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

    private async Task InitWebViewAsync()
    {
        var opts = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
        var env = await CoreWebView2Environment.CreateAsync(null, _paths.WebViewUserData, opts);
        await _webView.EnsureCoreWebView2Async(env);

        var settings = _webView.CoreWebView2.Settings;
        settings.IsStatusBarEnabled = false;
        settings.AreDefaultContextMenusEnabled = true;
        settings.IsZoomControlEnabled = false;
        settings.IsNonClientRegionSupportEnabled = true;

        _webView.CoreWebView2.WebMessageReceived += _bridge.OnWebMessageReceived;
        _webView.CoreWebView2.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
        };

        _webView.Source = new Uri($"{_proxy.BaseUrl}/index.html");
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
        base.WndProc(ref m);
    }
}
