using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Interop;
using System.Windows.Threading;
using Wpf = System.Windows;
using WpfControls = System.Windows.Controls;
using WpfEffects = System.Windows.Media.Effects;
using WpfInput = System.Windows.Input;
using WpfMedia = System.Windows.Media;
using WpfAnim = System.Windows.Media.Animation;
using WpfPrimitives = System.Windows.Controls.Primitives;
using WpfShapes = System.Windows.Shapes;

namespace MeiHaoTime;

public sealed class MpvOverlayWindow : Wpf.Window
{
    private const int WM_NCLBUTTONDOWN = 0x00A1;
    private const int HTCAPTION = 2;
    private static readonly IntPtr HWND_TOP = IntPtr.Zero;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOACTIVATE = 0x0010;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X, Y; }

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    // Lucide-style 24x24 / 16x16 SVG paths
    private const string SVG_BACK = "M15 18 L9 12 L15 6";
    private const string SVG_PREV = "M19 20 L9 12 L19 4 Z M5 5 H7 V19 H5 Z";
    private const string SVG_NEXT = "M5 4 L15 12 L5 20 Z M17 5 H19 V19 H17 Z";
    private const string SVG_PLAY = "M7 4 L20 12 L7 20 Z";
    private const string SVG_PAUSE = "M6 4 H10 V20 H6 Z M14 4 H18 V20 H14 Z";
    private const string SVG_VOL = "M11 5 L6 9 H2 V15 H6 L11 19 Z M15.5 8.5 A5 5 0 0 1 15.5 15.5 M18.5 5.5 A9 9 0 0 1 18.5 18.5";
    private const string SVG_MUTE = "M11 5 L6 9 H2 V15 H6 L11 19 Z M22 9 L16 15 M16 9 L22 15";
    private const string SVG_PIP = "M3 5 H21 V18 H3 Z M12 10 H19 V15 H12 Z";
    private const string SVG_LOCK = "M7 11 V7 A5 5 0 0 1 17 7 V11 M5 11 H19 V21 H5 Z";
    private const string SVG_UNLOCK = "M7 11 V7 A5 5 0 0 1 16.5 4.8 M5 11 H19 V21 H5 Z";
    private const string SVG_FULL = "M15 3 H21 V9 M9 21 H3 V15 M21 3 L14 10 M3 21 L10 14";
    private const string SVG_EXIT_FULL = "M8 3 V8 H3 M16 3 V8 H21 M8 21 V16 H3 M16 21 V16 H21";
    private const string SVG_MIN = "M4 12 H20";
    private const string SVG_MAX = "M5 5 H19 V19 H5 Z";
    private const string SVG_CLOSE = "M6 6 L18 18 M18 6 L6 18";

    private readonly IntPtr _ownerHandle;
    private readonly Action<string, object?> _onAction;

    private readonly WpfControls.Grid _root;
    private readonly WpfControls.Border _topHud;
    private readonly WpfControls.Border _bottomHud;
    private readonly WpfControls.TextBlock _titleText;
    private readonly WpfControls.Border _lineTag;
    private readonly WpfControls.TextBlock _lineText;
    private readonly WpfControls.TextBlock _clockText;
    private readonly WpfControls.Button _switchSrcBtn;
    private readonly WpfControls.Button _moreBtn;
    private readonly WpfControls.Button _restorePipBtn;
    private readonly WpfControls.Button _minBtn;
    private readonly WpfControls.Button _maxBtn;
    private readonly WpfControls.StackPanel _winBtnsPanel;

    private readonly WpfControls.Border _osdBorder;
    private readonly WpfControls.TextBlock _osdText;
    private readonly WpfControls.Border _boostBadge;
    private readonly WpfControls.TextBlock _boostText;
    private readonly WpfControls.Border _geekBorder;
    private readonly WpfControls.TextBlock _geekText;

    private readonly WpfControls.Border _nextCard;
    private readonly WpfControls.TextBlock _nextTitleText;
    private readonly WpfControls.Button _nextConfirmBtn;
    private readonly WpfControls.Button _nextCancelBtn;
    private readonly WpfControls.Border _skipIntroCard;
    private readonly WpfControls.TextBlock _skipIntroText;

    private readonly WpfControls.TextBlock _curTimeText;
    private readonly WpfControls.TextBlock _durTimeText;
    private readonly WpfControls.Grid _seekTrackGrid;
    private readonly WpfControls.Border _seekBufBar;
    private readonly WpfControls.Border _seekFillBar;
    private readonly WpfControls.Border _seekThumb;
    private readonly WpfControls.Border _hoverTip;
    private readonly WpfControls.TextBlock _hoverTipText;

    private readonly WpfControls.Button _prevBtn;
    private readonly WpfControls.Button _playPauseBtn;
    private readonly WpfControls.Button _nextBtn;
    private readonly WpfControls.Button _muteBtn;
    private readonly WpfControls.Grid _volTrackGrid;
    private readonly WpfControls.Border _volFillBar;
    private readonly WpfControls.Border _volThumb;
    private readonly WpfControls.Button _audioBtn;
    private readonly WpfControls.Button _liveBackBtn;
    private readonly WpfControls.Button _streamBtn;
    private readonly WpfControls.Button _speedBtn;
    private readonly WpfControls.Button _aspectBtn;
    private readonly WpfControls.Button _danmakuBtn;
    private readonly WpfControls.Button _engineBtn;
    private readonly WpfControls.Button _enhanceBtn;
    private readonly WpfControls.Button _drawerBtn;
    private readonly WpfControls.Button _unlockFloatBtn;
    private readonly WpfControls.Button _topMostBtn;
    private readonly WpfControls.Button _fullBtn;
    private readonly WpfMedia.TranslateTransform _topHudTrans = new();
    private readonly WpfMedia.TranslateTransform _bottomHudTrans = new();
    private readonly WpfMedia.ScaleTransform _bottomHudScale = new(1, 1);
    private readonly WpfMedia.TranslateTransform _drawerTrans = new();
    private readonly WpfMedia.ScaleTransform _drawerScale = new(1, 1);
    private readonly WpfMedia.ScaleTransform _osdScale = new(1, 1);
    private readonly WpfMedia.TranslateTransform _drawerContentTrans = new();
    private readonly WpfControls.Border _seekRailBg;
    private readonly WpfControls.Border _volRailBg;
    private readonly WpfMedia.ScaleTransform _seekThumbScale = new(1, 1);
    private readonly WpfMedia.ScaleTransform _volThumbScale = new(1, 1);
    private readonly WpfControls.TextBlock _volPctText;
    private readonly WpfControls.Border _topTitlePill;
    private readonly WpfControls.Border _winBtnsPill;
    private readonly List<(WpfControls.Button Btn, double AppleRadius, WpfMedia.Brush HoverBg)> _themedButtons = new();
    private readonly List<(WpfControls.Button Btn, bool IsClose)> _themedWinButtons = new();
    private readonly List<(WpfControls.Border Border, double AppleRadius, double NetflixRadius)> _themedBorders = new();

    private double ThemeRadius(double appleRadius, double netflixRadius = 6) => _cinemaTheme == "netflix" ? netflixRadius : appleRadius;

    private WpfControls.Button RegisterThemedBtn(WpfControls.Button btn, double appleRadius, WpfMedia.Brush hoverBg)
    {
        _themedButtons.Add((btn, appleRadius, hoverBg));
        return btn;
    }

    private WpfControls.Border RegisterThemedBorder(WpfControls.Border bd, double appleRadius, double netflixRadius = 6)
    {
        _themedBorders.Add((bd, appleRadius, netflixRadius));
        return bd;
    }

    private readonly WpfPrimitives.Popup _listPopup;
    private readonly WpfControls.StackPanel _listPanel;
    private readonly WpfPrimitives.Popup _morePopup;
    private readonly WpfControls.StackPanel _morePanel;
    private readonly WpfPrimitives.Popup _enhancePopup;
    private readonly WpfControls.StackPanel _enhancePanel;
    private readonly WpfPrimitives.Popup _aspectPopup;
    private readonly WpfControls.StackPanel _aspectPanel;
    private readonly WpfPrimitives.Popup _danmakuPopup;
    private readonly WpfControls.StackPanel _danmakuPanel;
    private readonly WpfPrimitives.Popup _audioPopup;
    private readonly WpfControls.StackPanel _audioPanel;
    private readonly WpfPrimitives.Popup _switchPopup;
    private readonly WpfControls.TextBlock _switchStatusText;
    private readonly WpfControls.StackPanel _switchListPanel;
    private readonly WpfControls.Border _drawerBorder;
    private readonly WpfControls.Button _drawerTabEpBtn;
    private readonly WpfControls.Button _drawerTabSrcBtn;
    private readonly WpfControls.TextBlock _drawerSubTitle;
    private readonly WpfControls.Button _drawerSubActionBtn;
    private readonly WpfControls.ScrollViewer _drawerScroll;
    private readonly WpfControls.StackPanel _drawerContent;
    private DateTime _lastMoreClosedAt = DateTime.MinValue;
    private DateTime _lastEnhanceClosedAt = DateTime.MinValue;
    private DateTime _lastAspectClosedAt = DateTime.MinValue;
    private DateTime _lastDanmakuClosedAt = DateTime.MinValue;
    private DateTime _lastAudioClosedAt = DateTime.MinValue;
    private DateTime _lastSwitchClosedAt = DateTime.MinValue;
    private DateTime _lastListClosedAt = DateTime.MinValue;
    private string _lastClosedListTag = "";

    private readonly WpfControls.Grid _miniBarGrid;
    private readonly WpfControls.Border _miniBufBar;
    private readonly WpfControls.Border _miniFillBar;

    private readonly DispatcherTimer _hudTimer;
    private readonly DispatcherTimer _osdTimer;
    private readonly DispatcherTimer _clockTimer;
    private readonly DispatcherTimer _clickTimer;
    private readonly DispatcherTimer _rightHoldTimer;
    private readonly DispatcherTimer _leftHoldTimer;
    private readonly DispatcherTimer _leftRepeatTimer;
    private readonly DispatcherTimer _cursorWatchTimer;
    private readonly DispatcherTimer _fsFadeTimer;
    private readonly DispatcherTimer _unlockTimer;
    private bool _screenLocked;
    private bool _isMiniPip;
    private bool _isLiveChannel;
    private bool _liveBehind;
    private Wpf.Point? _pipDragOrigin;
    private bool _drawerExpandedMode;
    private POINT _hiddenCursorPt;
    private System.Drawing.Rectangle _targetScreenBounds;
    private System.Drawing.Rectangle _lastSyncRect = System.Drawing.Rectangle.Empty;

    private bool _hudHidden;
    private bool _miniBarEnabled = true;
    private bool _isLive;
    private bool _isDraggingSeek;
    private bool _isDraggingVol;
    private bool _rightBoostActive;
    private bool _leftHoldActive;
    private int _leftAccumSec;
    private int _lastKeyMsg;
    private int _lastKeyVk;
    private long _lastKeyTick;
    private DateTime _seekLockUntilUtc = DateTime.MinValue;
    private double _currentVol01 = 1.0;
    private double _durationSec;
    private double _timePosSec;
    private double _bufferedEndSec;
    private string _defaultSpeedLabel = "1x";
    private string _aspectMode = "fit";
    private string _aspectOverride = "auto";
    private double _videoZoom;
    private int _videoBrightness;
    private int _videoContrast;
    private int _videoSaturation;
    private double _audioDelaySec;
    private string _audioEnhanceMode = "off";
    private int _audioBoost = 100;
    private double _subDelaySec;
    private bool _danmakuOn;
    private int _danmakuFontSize = 20;
    private int _danmakuOpacity = 85;
    private int _danmakuArea = 50;
    private double _danmakuSpeed = 1.0;
    private string _engineId = "mpv_hw";
    private string _enhancePreset = "raw";
    private bool _enhanceDeband;
    private bool _enhanceRtxHdr;
    private bool _enhanceInterpolation;
    private bool _hasNvidiaRtx;
    private bool _lsFound;
    private bool _lsActive;
    private bool _drawerOpen;
    private string _drawerTab = "episodes";
    private bool _drawerIsLive;
    private string _drawerSubActionName = "";
    private readonly HashSet<string> _expandedEpgDates = new();
    private bool _epgExpandedInited;
    private bool _epgAutoScrolled;
    private bool _channelCardMode = true;
    private string _lastDrawerJson = "";
    private readonly Dictionary<string, double> _drawerScrollOffsets = new();
    private string _lastRenderedDrawerTab = "";
    private bool _restoringDrawerScroll;
    private bool _geekOn;
    private int _skipIntroSec;
    private int _skipOutroSec;
    private int _danmakuOffsetSec;
    private int _danmakuCount;
    private string _openListTag = "";
    private string _cinemaTheme = "appletv";
    private bool _isPureTheme;
    private bool _drawerRightReserved;
    private string _appliedTheme = "";
    private bool _appliedPure;
    private double _appliedRightPad = -1;
    private int _mpvEpRangeIdx = -1;
    private int _mpvEpTotal;

    private List<(int Index, string Name, bool Selected)> _streams = new();
    private List<(string Id, string Label, bool Selected)> _audioTracks = new();
    private List<(string Id, string Label, bool Selected)> _subTracks = new();

    private readonly WpfMedia.SolidColorBrush AccentBrush = new(WpfMedia.Color.FromRgb(0xC4, 0xB5, 0xFD));
    private readonly WpfMedia.SolidColorBrush AccentTextBrush = new(WpfMedia.Color.FromRgb(0x1A, 0x10, 0x33));
    private readonly WpfControls.Canvas _danmakuCanvas;
    private readonly double[] _danmakuLaneFreeAt = new double[24];
    private static readonly WpfEffects.DropShadowEffect _dmShadow = CreateDanmakuShadow();
    private static WpfEffects.DropShadowEffect CreateDanmakuShadow()
    {
        var eff = new WpfEffects.DropShadowEffect
        {
            Color = WpfMedia.Colors.Black,
            ShadowDepth = 1.2,
            BlurRadius = 3.5,
            Opacity = 0.92
        };
        eff.Freeze();
        return eff;
    }
    private static readonly WpfMedia.SolidColorBrush PillBgBrush = new(WpfMedia.Color.FromArgb(30, 255, 255, 255));
    private static readonly WpfMedia.SolidColorBrush PillHoverBrush = new(WpfMedia.Color.FromArgb(46, 255, 255, 255));
    private static readonly WpfMedia.SolidColorBrush CardBgBrush = new(WpfMedia.Color.FromArgb(238, 17, 20, 28));
    private static readonly WpfMedia.SolidColorBrush SecBgBrush = new(WpfMedia.Color.FromArgb(16, 255, 255, 255));
    private static readonly WpfMedia.SolidColorBrush TextPrimaryBrush = new(WpfMedia.Color.FromRgb(0xF2, 0xF4, 0xF8));
    private static readonly WpfMedia.SolidColorBrush TextMutedBrush = new(WpfMedia.Color.FromArgb(175, 255, 255, 255));

    public MpvOverlayWindow(System.Windows.Forms.Form ownerForm, Action<string, object?> onAction)
    {
        _ownerHandle = ownerForm.Handle;
        _onAction = onAction;

        WindowStyle = Wpf.WindowStyle.None;
        AllowsTransparency = true;
        ShowInTaskbar = false;
        ResizeMode = Wpf.ResizeMode.NoResize;
        Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(1, 0, 0, 0));
        FontFamily = new WpfMedia.FontFamily("Microsoft YaHei UI, Segoe UI");
        WpfMedia.TextOptions.SetTextFormattingMode(this, WpfMedia.TextFormattingMode.Ideal);
        WpfMedia.TextOptions.SetTextRenderingMode(this, WpfMedia.TextRenderingMode.Grayscale);
        AllowDrop = true;
        DragOver += (_, e) =>
        {
            if (e.Data.GetDataPresent(Wpf.DataFormats.FileDrop))
            {
                var files = e.Data.GetData(Wpf.DataFormats.FileDrop) as string[];
                if (files != null && files.Any(f => IsSubFile(f)))
                {
                    e.Effects = Wpf.DragDropEffects.Copy;
                    e.Handled = true;
                    return;
                }
            }
            e.Effects = Wpf.DragDropEffects.None;
            e.Handled = true;
        };
        Drop += (_, e) =>
        {
            if (e.Data.GetDataPresent(Wpf.DataFormats.FileDrop))
            {
                var files = e.Data.GetData(Wpf.DataFormats.FileDrop) as string[];
                var sub = files?.FirstOrDefault(f => IsSubFile(f));
                if (!string.IsNullOrEmpty(sub)) _onAction("loadExternalSub", sub);
            }
        };
        Focusable = true;
        FocusVisualStyle = null;
        ApplyGlobalOverlayStyles();

        new WindowInteropHelper(this).Owner = _ownerHandle;

        _root = new WpfControls.Grid { ClipToBounds = true };
        WpfInput.KeyboardNavigation.SetDirectionalNavigation(_root, WpfInput.KeyboardNavigationMode.None);
        WpfInput.KeyboardNavigation.SetTabNavigation(_root, WpfInput.KeyboardNavigationMode.None);
        Content = _root;

        _danmakuCanvas = new WpfControls.Canvas
        {
            IsHitTestVisible = false,
            ClipToBounds = true,
            VerticalAlignment = Wpf.VerticalAlignment.Top,
            HorizontalAlignment = Wpf.HorizontalAlignment.Stretch,
            Background = WpfMedia.Brushes.Transparent
        };
        _root.Children.Add(_danmakuCanvas);

        // 1. Top HUD
        _topHud = new WpfControls.Border
        {
            VerticalAlignment = Wpf.VerticalAlignment.Top,
            Height = 62,
            Padding = new Wpf.Thickness(18, 10, 14, 12),
            RenderTransform = _topHudTrans,
            Background = new WpfMedia.LinearGradientBrush(
                WpfMedia.Color.FromArgb(185, 0, 0, 0),
                WpfMedia.Color.FromArgb(0, 0, 0, 0),
                90)
        };
        var topDock = new WpfControls.DockPanel { LastChildFill = true };

        var leftTop = new WpfControls.StackPanel
        {
            Orientation = WpfControls.Orientation.Horizontal,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };
        var backBtn = MakeSvgCircleBtn(SVG_BACK, 34, 16, false);
        backBtn.ToolTip = "返回";
        backBtn.Click += (_, _) => _onAction("back", null);
        AttachIconNudge(backBtn, -2.5);
        _titleText = new WpfControls.TextBlock
        {
            Foreground = TextPrimaryBrush,
            FontSize = 14.5,
            FontWeight = Wpf.FontWeights.SemiBold,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Margin = new Wpf.Thickness(0),
            TextTrimming = Wpf.TextTrimming.CharacterEllipsis,
            MaxWidth = 480
        };
        _lineText = new WpfControls.TextBlock
        {
            Foreground = TextPrimaryBrush,
            FontSize = 11.5,
            FontWeight = Wpf.FontWeights.SemiBold
        };
        _lineTag = new WpfControls.Border
        {
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(38, 255, 255, 255)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(48, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(11),
            Padding = new Wpf.Thickness(9, 3, 9, 3),
            Margin = new Wpf.Thickness(8, 0, 0, 0),
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Visibility = Wpf.Visibility.Collapsed,
            Child = _lineText
        };
        var titlePillInner = new WpfControls.StackPanel
        {
            Orientation = WpfControls.Orientation.Horizontal,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };
        titlePillInner.Children.Add(_titleText);
        titlePillInner.Children.Add(_lineTag);
        _topTitlePill = new WpfControls.Border
        {
            CornerRadius = new Wpf.CornerRadius(18),
            Padding = new Wpf.Thickness(14, 5, 14, 5),
            Margin = new Wpf.Thickness(10, 0, 0, 0),
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            BorderThickness = new Wpf.Thickness(1),
            Child = titlePillInner
        };
        leftTop.Children.Add(backBtn);
        leftTop.Children.Add(_topTitlePill);
        WpfControls.DockPanel.SetDock(leftTop, WpfControls.Dock.Left);
        topDock.Children.Add(leftTop);

        var rightTop = new WpfControls.StackPanel
        {
            Orientation = WpfControls.Orientation.Horizontal,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            HorizontalAlignment = Wpf.HorizontalAlignment.Right
        };
        _clockText = new WpfControls.TextBlock
        {
            Foreground = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(145, 255, 255, 255)),
            FontSize = 12.5,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Margin = new Wpf.Thickness(0, 0, 12, 0),
            Text = DateTime.Now.ToString("HH:mm")
        };
        _moreBtn = MakePillBtn("更多");
        _moreBtn.Click += (_, _) => ToggleMorePopup();
        _restorePipBtn = MakePillBtn("还原大窗");
        _restorePipBtn.Background = AccentBrush;
        _restorePipBtn.Foreground = AccentTextBrush;
        _restorePipBtn.FontWeight = Wpf.FontWeights.Bold;
        _restorePipBtn.Margin = new Wpf.Thickness(0, 0, 6, 0);
        _restorePipBtn.Visibility = Wpf.Visibility.Collapsed;
        _restorePipBtn.Click += (_, _) => _onAction("exitPip", null);

        _winBtnsPanel = new WpfControls.StackPanel
        {
            Orientation = WpfControls.Orientation.Horizontal,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };
        _minBtn = MakeSvgWinBtn(SVG_MIN);
        _minBtn.ToolTip = "最小化";
        _minBtn.Click += (_, _) => _onAction("winMin", null);
        _maxBtn = MakeSvgWinBtn(SVG_MAX);
        _maxBtn.ToolTip = "最大化";
        _maxBtn.Click += (_, _) => _onAction("winMax", null);
        var closeBtn = MakeSvgWinBtn(SVG_CLOSE, true);
        closeBtn.ToolTip = "关闭";
        closeBtn.Click += (_, _) => _onAction("winClose", null);
        _winBtnsPanel.Children.Add(_minBtn);
        _winBtnsPanel.Children.Add(_maxBtn);
        _winBtnsPanel.Children.Add(closeBtn);

        _winBtnsPill = new WpfControls.Border
        {
            Height = 34,
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(34, 255, 255, 255)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(48, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(17),
            Padding = new Wpf.Thickness(5, 2, 5, 2),
            Margin = new Wpf.Thickness(10, 0, 0, 0),
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Child = _winBtnsPanel
        };

        rightTop.Children.Add(_clockText);
        rightTop.Children.Add(_moreBtn);
        rightTop.Children.Add(_restorePipBtn);
        rightTop.Children.Add(_winBtnsPill);
        WpfControls.DockPanel.SetDock(rightTop, WpfControls.Dock.Right);
        topDock.Children.Add(rightTop);

        var dragSpacer = new WpfControls.Border { Background = WpfMedia.Brushes.Transparent };
        dragSpacer.MouseLeftButtonDown += (_, e) =>
        {
            if (e.ClickCount == 2) { _onAction("winMax", null); return; }
            ReleaseCapture();
            SendMessage(_ownerHandle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
        };
        topDock.Children.Add(dragSpacer);
        _topHud.Child = topDock;
        _root.Children.Add(_topHud);

        // 2. Top Subtle Toast OSD & Geek Overlay
        _osdText = new WpfControls.TextBlock
        {
            Foreground = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(218, 242, 244, 248)),
            FontSize = 12.5,
            FontWeight = Wpf.FontWeights.Normal
        };
        _osdBorder = RegisterThemedBorder(new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Center,
            VerticalAlignment = Wpf.VerticalAlignment.Top,
            Margin = new Wpf.Thickness(0, 22, 0, 0),
            RenderTransformOrigin = new Wpf.Point(0.5, 0.5),
            RenderTransform = _osdScale,
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(98, 10, 12, 18)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(26, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(15),
            Padding = new Wpf.Thickness(14, 6, 14, 6),
            Visibility = Wpf.Visibility.Collapsed,
            IsHitTestVisible = false,
            Child = _osdText
        }, 15, 6);
        _root.Children.Add(_osdBorder);

        _boostText = new WpfControls.TextBlock
        {
            Text = "⏩ 2.0x 倍速快进中",
            Foreground = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(224, 242, 244, 248)),
            FontSize = 12.5,
            FontWeight = Wpf.FontWeights.Normal
        };
        _boostBadge = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Center,
            VerticalAlignment = Wpf.VerticalAlignment.Top,
            Margin = new Wpf.Thickness(0, 22, 0, 0),
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(98, 10, 12, 18)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(28, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(15),
            Padding = new Wpf.Thickness(14, 6, 14, 6),
            Visibility = Wpf.Visibility.Collapsed,
            IsHitTestVisible = false,
            Child = _boostText
        };
        _root.Children.Add(_boostBadge);

        _geekText = new WpfControls.TextBlock
        {
            Foreground = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromRgb(0xD6, 0xDE, 0xEB)),
            FontSize = 12,
            LineHeight = 18
        };
        _geekBorder = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Top,
            Margin = new Wpf.Thickness(20, 68, 0, 0),
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(195, 10, 12, 16)),
            CornerRadius = new Wpf.CornerRadius(10),
            Padding = new Wpf.Thickness(14, 9, 14, 9),
            Visibility = Wpf.Visibility.Collapsed,
            IsHitTestVisible = false,
            Child = _geekText
        };
        _root.Children.Add(_geekBorder);

        // 3. Auto-next card
        var nextPanel = new WpfControls.StackPanel { Orientation = WpfControls.Orientation.Horizontal };
        _nextTitleText = new WpfControls.TextBlock
        {
            Foreground = TextPrimaryBrush,
            FontSize = 13,
            FontWeight = Wpf.FontWeights.SemiBold,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Margin = new Wpf.Thickness(0, 0, 12, 0)
        };
        _nextConfirmBtn = MakePillBtn("立即播放");
        _nextConfirmBtn.Background = AccentBrush;
        _nextConfirmBtn.Foreground = AccentTextBrush;
        _nextConfirmBtn.FontWeight = Wpf.FontWeights.Bold;
        _nextConfirmBtn.Margin = new Wpf.Thickness(0, 0, 6, 0);
        _nextConfirmBtn.Click += (_, _) => _onAction("nextConfirm", null);
        _nextCancelBtn = MakePillBtn("取消");
        _nextCancelBtn.Click += (_, _) => _onAction("nextCancel", null);
        nextPanel.Children.Add(_nextTitleText);
        nextPanel.Children.Add(_nextConfirmBtn);
        nextPanel.Children.Add(_nextCancelBtn);
        _nextCard = RegisterThemedBorder(new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Right,
            VerticalAlignment = Wpf.VerticalAlignment.Bottom,
            Margin = new Wpf.Thickness(0, 0, 22, 108),
            Background = CardBgBrush,
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(45, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(14),
            Padding = new Wpf.Thickness(14, 10, 12, 10),
            Visibility = Wpf.Visibility.Collapsed,
            Child = nextPanel
        }, 14, 6);
        _root.Children.Add(_nextCard);

        // 3b. Subtle bottom-right Skip Intro pill
        _skipIntroText = new WpfControls.TextBlock
        {
            Text = "跳过片头",
            Foreground = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(228, 242, 244, 248)),
            FontSize = 12,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };
        var skipIntroBtn = RegisterThemedBtn(AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = _skipIntroText,
            Height = 30,
            Padding = new Wpf.Thickness(14, 0, 14, 0),
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(115, 12, 14, 22)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(36, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(15), PillHoverBrush)
        }, 1.05), 15, PillHoverBrush);
        skipIntroBtn.Click += (_, _) => _onAction("skipIntroNow", null);
        _skipIntroCard = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Right,
            VerticalAlignment = Wpf.VerticalAlignment.Bottom,
            Margin = new Wpf.Thickness(0, 0, 22, 108),
            Visibility = Wpf.Visibility.Collapsed,
            Child = skipIntroBtn
        };
        _root.Children.Add(_skipIntroCard);

        _unlockFloatBtn = MakeSvgCircleBtn(SVG_UNLOCK, 40, 17, false,
            new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(110, 12, 14, 22)),
            TextPrimaryBrush);
        _unlockFloatBtn.HorizontalAlignment = Wpf.HorizontalAlignment.Left;
        _unlockFloatBtn.VerticalAlignment = Wpf.VerticalAlignment.Center;
        _unlockFloatBtn.Margin = new Wpf.Thickness(18, 0, 0, 0);
        _unlockFloatBtn.Opacity = 0.85;
        _unlockFloatBtn.Visibility = Wpf.Visibility.Visible;
        _unlockFloatBtn.ToolTip = "锁屏防误触 (L)";
        _unlockFloatBtn.Click += (_, _) => SetScreenLocked(!_screenLocked);
        _unlockFloatBtn.MouseLeave += (_, _) =>
        {
            if (_screenLocked)
            {
                _unlockTimer?.Stop();
                _unlockTimer?.Start();
            }
        };
        _root.Children.Add(_unlockFloatBtn);

        // 4. Bottom HUD
        var botTransforms = new WpfMedia.TransformGroup();
        botTransforms.Children.Add(_bottomHudScale);
        botTransforms.Children.Add(_bottomHudTrans);
        _bottomHud = new WpfControls.Border
        {
            VerticalAlignment = Wpf.VerticalAlignment.Bottom,
            RenderTransformOrigin = new Wpf.Point(0.5, 0.5),
            RenderTransform = botTransforms,
            Padding = new Wpf.Thickness(20, 22, 20, 14),
            Background = new WpfMedia.LinearGradientBrush(
                WpfMedia.Color.FromArgb(0, 0, 0, 0),
                WpfMedia.Color.FromArgb(204, 0, 0, 0),
                90)
        };
        var botStack = new WpfControls.StackPanel();

        var seekRow = new WpfControls.Grid { Margin = new Wpf.Thickness(0, 0, 0, 10) };
        seekRow.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = new Wpf.GridLength(52) });
        seekRow.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = new Wpf.GridLength(1, Wpf.GridUnitType.Star) });
        seekRow.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = new Wpf.GridLength(52) });

        _curTimeText = new WpfControls.TextBlock
        {
            Text = "00:00",
            Foreground = TextPrimaryBrush,
            FontSize = 12,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };
        _durTimeText = new WpfControls.TextBlock
        {
            Text = "00:00",
            Foreground = TextPrimaryBrush,
            FontSize = 12,
            HorizontalAlignment = Wpf.HorizontalAlignment.Right,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };

        _seekTrackGrid = new WpfControls.Grid
        {
            Height = 22,
            Margin = new Wpf.Thickness(10, 0, 10, 0),
            Background = WpfMedia.Brushes.Transparent,
            Cursor = WpfInput.Cursors.Hand
        };
        _seekRailBg = new WpfControls.Border
        {
            Height = 4,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            CornerRadius = new Wpf.CornerRadius(2),
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(60, 255, 255, 255))
        };
        _seekBufBar = new WpfControls.Border
        {
            Height = 4,
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            CornerRadius = new Wpf.CornerRadius(2),
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(145, 255, 255, 255)),
            Width = 0
        };
        _seekFillBar = new WpfControls.Border
        {
            Height = 4,
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            CornerRadius = new Wpf.CornerRadius(2),
            Background = AccentBrush,
            Width = 0
        };
        _seekThumb = new WpfControls.Border
        {
            Width = 12,
            Height = 12,
            CornerRadius = new Wpf.CornerRadius(6),
            Background = WpfMedia.Brushes.White,
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            RenderTransformOrigin = new Wpf.Point(0.5, 0.5),
            RenderTransform = _seekThumbScale,
            Visibility = Wpf.Visibility.Collapsed
        };
        _hoverTipText = new WpfControls.TextBlock
        {
            Foreground = WpfMedia.Brushes.White,
            FontSize = 11.5,
            FontWeight = Wpf.FontWeights.SemiBold
        };
        _hoverTip = new WpfControls.Border
        {
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(225, 18, 21, 28)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(40, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(6),
            Padding = new Wpf.Thickness(7, 3, 7, 3),
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Top,
            Margin = new Wpf.Thickness(0, -26, 0, 0),
            Visibility = Wpf.Visibility.Collapsed,
            IsHitTestVisible = false,
            Child = _hoverTipText
        };

        _seekTrackGrid.Children.Add(_seekRailBg);
        _seekTrackGrid.Children.Add(_seekBufBar);
        _seekTrackGrid.Children.Add(_seekFillBar);
        _seekTrackGrid.Children.Add(_seekThumb);
        _seekTrackGrid.Children.Add(_hoverTip);

        WpfControls.Grid.SetColumn(_curTimeText, 0);
        WpfControls.Grid.SetColumn(_seekTrackGrid, 1);
        WpfControls.Grid.SetColumn(_durTimeText, 2);
        seekRow.Children.Add(_curTimeText);
        seekRow.Children.Add(_seekTrackGrid);
        seekRow.Children.Add(_durTimeText);
        botStack.Children.Add(seekRow);

        var ctrlDock = new WpfControls.DockPanel { LastChildFill = false };
        var leftCtrls = new WpfControls.StackPanel
        {
            Orientation = WpfControls.Orientation.Horizontal,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };
        _prevBtn = MakeSvgCircleBtn(SVG_PREV, 34, 15, true);
        _prevBtn.ToolTip = "上一集";
        _prevBtn.Click += (_, _) => _onAction("prev", null);
        AttachIconNudge(_prevBtn, -2.5);

        _playPauseBtn = MakeSvgCircleBtn(SVG_PAUSE, 40, 17, true, AccentBrush, AccentTextBrush);
        _playPauseBtn.Margin = new Wpf.Thickness(8, 0, 8, 0);
        _playPauseBtn.ToolTip = "播放 / 暂停";
        _playPauseBtn.Click += (_, _) => _onAction("toggle", null);

        _nextBtn = MakeSvgCircleBtn(SVG_NEXT, 34, 15, true);
        _nextBtn.ToolTip = "下一集";
        _nextBtn.Click += (_, _) => _onAction("next", null);
        AttachIconNudge(_nextBtn, 2.5);

        _muteBtn = MakeSvgCircleBtn(SVG_VOL, 32, 16, false, WpfMedia.Brushes.Transparent, TextPrimaryBrush);
        _muteBtn.Margin = new Wpf.Thickness(10, 0, 4, 0);
        _muteBtn.ToolTip = "静音 / 恢复 (M)";
        _muteBtn.Click += (_, _) => _onAction("mute", null);

        _volTrackGrid = new WpfControls.Grid
        {
            Width = 78,
            Height = 22,
            Margin = new Wpf.Thickness(2, 0, 0, 0),
            Background = WpfMedia.Brushes.Transparent,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Cursor = WpfInput.Cursors.Hand
        };
        _volRailBg = new WpfControls.Border
        {
            Height = 4,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            CornerRadius = new Wpf.CornerRadius(2),
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(65, 255, 255, 255))
        };
        _volFillBar = new WpfControls.Border
        {
            Height = 4,
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            CornerRadius = new Wpf.CornerRadius(2),
            Background = AccentBrush,
            Width = 78
        };
        _volThumb = new WpfControls.Border
        {
            Width = 11,
            Height = 11,
            CornerRadius = new Wpf.CornerRadius(5.5),
            Background = WpfMedia.Brushes.White,
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            RenderTransformOrigin = new Wpf.Point(0.5, 0.5),
            RenderTransform = _volThumbScale,
            Margin = new Wpf.Thickness(67, 0, 0, 0)
        };
        _volTrackGrid.Children.Add(_volRailBg);
        _volTrackGrid.Children.Add(_volFillBar);
        _volTrackGrid.Children.Add(_volThumb);
        AttachVolumeHandlers();

        _volPctText = new WpfControls.TextBlock
        {
            Text = "100%",
            Foreground = TextMutedBrush,
            FontSize = 11.5,
            MinWidth = 34,
            Margin = new Wpf.Thickness(6, 0, 0, 0),
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };

        _audioBtn = MakePillBtn("音效");
        _audioBtn.Margin = new Wpf.Thickness(8, 0, 0, 0);
        _audioBtn.ToolTip = "声音增强 / 音量放大 / 音频延迟";
        _audioBtn.Click += (_, _) => ToggleAudioPopup();

        _liveBackBtn = MakePillBtn("● 直播中");
        _liveBackBtn.Margin = new Wpf.Thickness(8, 0, 0, 0);
        _liveBackBtn.Visibility = Wpf.Visibility.Collapsed;
        _liveBackBtn.Click += (_, _) => _onAction("backToLive", null);

        leftCtrls.Children.Add(_prevBtn);
        leftCtrls.Children.Add(_playPauseBtn);
        leftCtrls.Children.Add(_nextBtn);
        leftCtrls.Children.Add(_muteBtn);
        leftCtrls.Children.Add(_volTrackGrid);
        leftCtrls.Children.Add(_volPctText);
        leftCtrls.Children.Add(_audioBtn);
        leftCtrls.Children.Add(_liveBackBtn);
        WpfControls.DockPanel.SetDock(leftCtrls, WpfControls.Dock.Left);
        ctrlDock.Children.Add(leftCtrls);

        var rightCtrls = new WpfControls.StackPanel
        {
            Orientation = WpfControls.Orientation.Horizontal,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };
        _streamBtn = MakePillBtn("清晰度");
        _streamBtn.Visibility = Wpf.Visibility.Collapsed;
        _streamBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _streamBtn.Click += (_, _) => OpenListPopup("stream", _streamBtn);

        _speedBtn = MakePillBtn("1x");
        _speedBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _speedBtn.Click += (_, _) => OpenListPopup("speed", _speedBtn);

        _aspectBtn = MakePillBtn("画面");
        _aspectBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _aspectBtn.Click += (_, _) => ToggleAspectPopup();

        _danmakuBtn = MakePillBtn("弹幕");
        _danmakuBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _danmakuBtn.Click += (_, _) => ToggleDanmakuPopup();

        _engineBtn = MakePillBtn("MPV 硬解");
        _engineBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _engineBtn.Click += (_, _) => OpenListPopup("engine", _engineBtn);

        _enhanceBtn = MakePillBtn("画质");
        _enhanceBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _enhanceBtn.Click += (_, _) => ToggleEnhancePopup();

        _switchSrcBtn = MakePillBtn("换源");
        _switchSrcBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _switchSrcBtn.Visibility = Wpf.Visibility.Collapsed;
        _switchSrcBtn.Click += (_, _) => { CloseAllPopups(); _onAction("openSwitchDrawer", null); };

        _drawerBtn = MakePillBtn("选集 / 换源");
        _drawerBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _drawerBtn.Click += (_, _) => { CloseAllPopups(); _onAction("drawer", null); };

        _topMostBtn = MakeSvgCircleBtn(SVG_PIP, 32, 15, false);
        _topMostBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _topMostBtn.ToolTip = "迷你置顶小窗";
        _topMostBtn.Click += (_, _) => _onAction("topMost", null);

        _fullBtn = MakeSvgCircleBtn(SVG_FULL, 32, 15, false);
        _fullBtn.ToolTip = "全屏 (F)";
        _fullBtn.Click += (_, _) => _onAction("fullscreen", null);
        AttachIconScale(_fullBtn, 1.16);

        rightCtrls.Children.Add(_streamBtn);
        rightCtrls.Children.Add(_speedBtn);
        rightCtrls.Children.Add(_aspectBtn);
        rightCtrls.Children.Add(_danmakuBtn);
        rightCtrls.Children.Add(_engineBtn);
        rightCtrls.Children.Add(_enhanceBtn);
        rightCtrls.Children.Add(_switchSrcBtn);
        rightCtrls.Children.Add(_drawerBtn);
        rightCtrls.Children.Add(_topMostBtn);
        rightCtrls.Children.Add(_fullBtn);
        WpfControls.DockPanel.SetDock(rightCtrls, WpfControls.Dock.Right);
        ctrlDock.Children.Add(rightCtrls);

        botStack.Children.Add(ctrlDock);
        _bottomHud.Child = botStack;
        _root.Children.Add(_bottomHud);

        // Popups (scrollable upward list & top-right compact "More" dropdown)
        _listPanel = new WpfControls.StackPanel { MinWidth = 148 };
        var listScroll = new WpfControls.ScrollViewer
        {
            MaxHeight = 260,
            VerticalScrollBarVisibility = WpfControls.ScrollBarVisibility.Hidden,
            Focusable = false,
            Content = _listPanel
        };
        _listPopup = new WpfPrimitives.Popup
        {
            Placement = WpfPrimitives.PlacementMode.Top,
            VerticalOffset = -4,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = WrapPopupCard(listScroll, 12, 8)
        };
        _listPopup.Closed += (_, _) => { _lastClosedListTag = _openListTag; _lastListClosedAt = DateTime.UtcNow; _openListTag = ""; BumpHud(); };
        WirePopupSpringOpen(_listPopup, false);

        _morePanel = new WpfControls.StackPanel { Width = 304 };
        var moreScroll = new WpfControls.ScrollViewer
        {
            MaxHeight = 420,
            VerticalScrollBarVisibility = WpfControls.ScrollBarVisibility.Hidden,
            Focusable = false,
            Content = _morePanel
        };
        _morePopup = new WpfPrimitives.Popup
        {
            PlacementTarget = _moreBtn,
            Placement = WpfPrimitives.PlacementMode.Bottom,
            HorizontalOffset = -230,
            VerticalOffset = 4,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = WrapPopupCard(moreScroll, 14, 12)
        };
        _morePopup.Closed += (_, _) => { _lastMoreClosedAt = DateTime.UtcNow; BumpHud(); };
        WirePopupSpringOpen(_morePopup, true);

        _enhancePanel = new WpfControls.StackPanel { Width = 304 };
        var enhanceScroll = new WpfControls.ScrollViewer
        {
            MaxHeight = 440,
            VerticalScrollBarVisibility = WpfControls.ScrollBarVisibility.Hidden,
            Focusable = false,
            Content = _enhancePanel
        };
        _enhancePopup = new WpfPrimitives.Popup
        {
            PlacementTarget = _enhanceBtn,
            Placement = WpfPrimitives.PlacementMode.Top,
            VerticalOffset = -4,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = WrapPopupCard(enhanceScroll, 14, 14)
        };
        _enhancePopup.Closed += (_, _) => { _lastEnhanceClosedAt = DateTime.UtcNow; BumpHud(); };
        WirePopupSpringOpen(_enhancePopup, false);

        _aspectPanel = new WpfControls.StackPanel { Width = 280 };
        var aspectScroll = new WpfControls.ScrollViewer
        {
            MaxHeight = 400,
            VerticalScrollBarVisibility = WpfControls.ScrollBarVisibility.Hidden,
            Focusable = false,
            Content = _aspectPanel
        };
        _aspectPopup = new WpfPrimitives.Popup
        {
            PlacementTarget = _aspectBtn,
            Placement = WpfPrimitives.PlacementMode.Top,
            VerticalOffset = -4,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = WrapPopupCard(aspectScroll, 14, 14)
        };
        _aspectPopup.Closed += (_, _) => { _lastAspectClosedAt = DateTime.UtcNow; BumpHud(); };
        WirePopupSpringOpen(_aspectPopup, false);

        _danmakuPanel = new WpfControls.StackPanel { Width = 296 };
        var danmakuScroll = new WpfControls.ScrollViewer
        {
            MaxHeight = 420,
            VerticalScrollBarVisibility = WpfControls.ScrollBarVisibility.Hidden,
            Focusable = false,
            Content = _danmakuPanel
        };
        _danmakuPopup = new WpfPrimitives.Popup
        {
            PlacementTarget = _danmakuBtn,
            Placement = WpfPrimitives.PlacementMode.Top,
            VerticalOffset = -4,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = WrapPopupCard(danmakuScroll, 14, 14)
        };
        _danmakuPopup.Closed += (_, _) => { _lastDanmakuClosedAt = DateTime.UtcNow; BumpHud(); };
        WirePopupSpringOpen(_danmakuPopup, false);

        _audioPanel = new WpfControls.StackPanel { Width = 276 };
        var audioScroll = new WpfControls.ScrollViewer
        {
            MaxHeight = 380,
            VerticalScrollBarVisibility = WpfControls.ScrollBarVisibility.Hidden,
            Focusable = false,
            Content = _audioPanel
        };
        _audioPopup = new WpfPrimitives.Popup
        {
            PlacementTarget = _audioBtn,
            Placement = WpfPrimitives.PlacementMode.Top,
            VerticalOffset = -4,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = WrapPopupCard(audioScroll, 14, 14)
        };
        _audioPopup.Closed += (_, _) => { _lastAudioClosedAt = DateTime.UtcNow; BumpHud(); };
        WirePopupSpringOpen(_audioPopup, false);

        _switchStatusText = new WpfControls.TextBlock
        {
            Text = "正在搜索其他启用内容源...",
            Foreground = TextMutedBrush,
            FontSize = 12,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            TextTrimming = Wpf.TextTrimming.CharacterEllipsis
        };
        var switchRefreshBtn = RegisterThemedBtn(AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = new WpfControls.TextBlock
            {
                Text = "刷新",
                FontSize = 11.5,
                Foreground = TextPrimaryBrush
            },
            Background = SecBgBrush,
            BorderThickness = new Wpf.Thickness(0),
            Height = 24,
            Padding = new Wpf.Thickness(10, 0, 10, 0),
            Margin = new Wpf.Thickness(8, 0, 0, 0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(8), PillHoverBrush)
        }, 1.06), 8, PillHoverBrush);
        _switchListPanel = new WpfControls.StackPanel { Width = 304 };
        switchRefreshBtn.Click += (_, _) =>
        {
            _switchStatusText.Text = "正在重新搜索可用内容源...";
            _switchListPanel.Children.Clear();
            _onAction("refreshSwitchSource", null);
        };
        var switchHeader = new WpfControls.DockPanel
        {
            Margin = new Wpf.Thickness(4, 2, 4, 8),
            LastChildFill = true
        };
        WpfControls.DockPanel.SetDock(switchRefreshBtn, WpfControls.Dock.Right);
        switchHeader.Children.Add(switchRefreshBtn);
        switchHeader.Children.Add(_switchStatusText);

        var switchScroll = new WpfControls.ScrollViewer
        {
            MaxHeight = 360,
            VerticalScrollBarVisibility = WpfControls.ScrollBarVisibility.Hidden,
            Focusable = false,
            Content = _switchListPanel
        };
        var switchContainer = new WpfControls.StackPanel();
        switchContainer.Children.Add(switchHeader);
        switchContainer.Children.Add(switchScroll);
        _switchPopup = new WpfPrimitives.Popup
        {
            PlacementTarget = _switchSrcBtn,
            Placement = WpfPrimitives.PlacementMode.Bottom,
            HorizontalOffset = -235,
            VerticalOffset = 4,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = WrapPopupCard(switchContainer, 14, 10)
        };
        _switchPopup.Closed += (_, _) => { _lastSwitchClosedAt = DateTime.UtcNow; BumpHud(); };
        WirePopupSpringOpen(_switchPopup, true);

        // 5. Bottom 2px mini progress bar when HUD is hidden (inset to stay inside rounded window corners)
        _miniBarGrid = new WpfControls.Grid
        {
            Height = 2,
            Margin = new Wpf.Thickness(18, 0, 18, 2),
            VerticalAlignment = Wpf.VerticalAlignment.Bottom,
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(45, 255, 255, 255)),
            Visibility = Wpf.Visibility.Collapsed,
            IsHitTestVisible = false
        };
        _miniBufBar = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(135, 255, 255, 255)),
            CornerRadius = new Wpf.CornerRadius(1),
            Width = 0
        };
        _miniFillBar = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            Background = AccentBrush,
            CornerRadius = new Wpf.CornerRadius(1),
            Width = 0
        };
        _miniBarGrid.Children.Add(_miniBufBar);
        _miniBarGrid.Children.Add(_miniFillBar);
        _root.Children.Add(_miniBarGrid);

        // 6. Native WPF floating right drawer (zero swapchain resize / zero flicker)
        _drawerTabEpBtn = RegisterThemedBtn(AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = "选集",
            Height = 28,
            FontSize = 12.5,
            FontWeight = Wpf.FontWeights.SemiBold,
            Foreground = AccentTextBrush,
            Background = AccentBrush,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(14), PillHoverBrush)
        }, 1.04), 14, PillHoverBrush);
        _drawerTabEpBtn.Click += (_, _) => _onAction("drawerTab", _drawerIsLive ? "epg" : "episodes");

        _drawerTabSrcBtn = RegisterThemedBtn(AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = "换源",
            Height = 28,
            FontSize = 12.5,
            FontWeight = Wpf.FontWeights.SemiBold,
            Foreground = TextPrimaryBrush,
            Background = WpfMedia.Brushes.Transparent,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(14), PillHoverBrush)
        }, 1.04), 14, PillHoverBrush);
        _drawerTabSrcBtn.Click += (_, _) => _onAction("drawerTab", _drawerIsLive ? "channels" : "sources");

        var drawerTabsGrid = new WpfControls.Grid();
        drawerTabsGrid.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = new Wpf.GridLength(1, Wpf.GridUnitType.Star) });
        drawerTabsGrid.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = new Wpf.GridLength(1, Wpf.GridUnitType.Star) });
        WpfControls.Grid.SetColumn(_drawerTabEpBtn, 0);
        WpfControls.Grid.SetColumn(_drawerTabSrcBtn, 1);
        drawerTabsGrid.Children.Add(_drawerTabEpBtn);
        drawerTabsGrid.Children.Add(_drawerTabSrcBtn);
        var drawerTabsWrap = RegisterThemedBorder(new WpfControls.Border
        {
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(20, 255, 255, 255)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(26, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(17),
            Padding = new Wpf.Thickness(3),
            Margin = new Wpf.Thickness(0, 0, 10, 0),
            Child = drawerTabsGrid
        }, 17, 8);

        var drawerCloseIcon = MakeSvgIcon(SVG_CLOSE, 12, false, TextMutedBrush);
        drawerCloseIcon.RenderTransformOrigin = new Wpf.Point(0.5, 0.5);
        var drawerCloseRot = new WpfMedia.RotateTransform(0);
        drawerCloseIcon.RenderTransform = drawerCloseRot;
        var drawerCloseBtn = RegisterThemedBtn(AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = drawerCloseIcon,
            Width = 30,
            Height = 30,
            Background = SecBgBrush,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(15), PillHoverBrush),
            ToolTip = "收起侧栏"
        }, 1.10), 15, PillHoverBrush);
        drawerCloseBtn.MouseEnter += (_, _) => drawerCloseRot.BeginAnimation(WpfMedia.RotateTransform.AngleProperty, new WpfAnim.DoubleAnimation(90, TimeSpan.FromMilliseconds(220)) { EasingFunction = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut } });
        drawerCloseBtn.MouseLeave += (_, _) => drawerCloseRot.BeginAnimation(WpfMedia.RotateTransform.AngleProperty, new WpfAnim.DoubleAnimation(0, TimeSpan.FromMilliseconds(180)) { EasingFunction = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut } });
        drawerCloseBtn.Click += (_, _) =>
        {
            ForceCloseDrawer();
            _onAction("drawerClose", null);
        };

        var drawerHeadDock = new WpfControls.DockPanel { LastChildFill = true };
        WpfControls.DockPanel.SetDock(drawerCloseBtn, WpfControls.Dock.Right);
        drawerHeadDock.Children.Add(drawerCloseBtn);
        drawerHeadDock.Children.Add(drawerTabsWrap);

        var drawerHeadBorder = new WpfControls.Border
        {
            Padding = new Wpf.Thickness(14, 14, 14, 10),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(24, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(0, 0, 0, 1),
            Child = drawerHeadDock
        };

        _drawerSubTitle = new WpfControls.TextBlock
        {
            Foreground = TextMutedBrush,
            FontSize = 12,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            TextTrimming = Wpf.TextTrimming.CharacterEllipsis
        };
        _drawerSubActionBtn = RegisterThemedBtn(AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = "刷新",
            Height = 26,
            Padding = new Wpf.Thickness(12, 0, 12, 0),
            FontSize = 11.5,
            Foreground = TextPrimaryBrush,
            Background = SecBgBrush,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(13), PillHoverBrush),
            Visibility = Wpf.Visibility.Collapsed
        }, 1.06), 13, PillHoverBrush);
        _drawerSubActionBtn.Click += (_, _) =>
        {
            if (_drawerSubActionName == "toggleChannelView")
            {
                _channelCardMode = !_channelCardMode;
                RerenderLastDrawer();
                return;
            }
            if (!string.IsNullOrEmpty(_drawerSubActionName))
                _onAction(_drawerSubActionName, _drawerSubActionName == "pickEpg" ? "__live__" : null);
        };
        var drawerSubDock = new WpfControls.DockPanel { LastChildFill = true };
        WpfControls.DockPanel.SetDock(_drawerSubActionBtn, WpfControls.Dock.Right);
        drawerSubDock.Children.Add(_drawerSubActionBtn);
        drawerSubDock.Children.Add(_drawerSubTitle);
        var drawerSubBorder = new WpfControls.Border
        {
            Padding = new Wpf.Thickness(14, 8, 14, 8),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(16, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(0, 0, 0, 1),
            Child = drawerSubDock
        };

        _drawerContent = new WpfControls.StackPanel
        {
            Margin = new Wpf.Thickness(14, 10, 14, 16),
            RenderTransform = _drawerContentTrans
        };
        _drawerScroll = new WpfControls.ScrollViewer
        {
            VerticalScrollBarVisibility = WpfControls.ScrollBarVisibility.Hidden,
            HorizontalScrollBarVisibility = WpfControls.ScrollBarVisibility.Disabled,
            Focusable = false,
            Content = _drawerContent
        };
        _drawerScroll.ScrollChanged += (_, _) =>
        {
            if (_drawerOpen && !_restoringDrawerScroll && !string.IsNullOrEmpty(_lastRenderedDrawerTab))
                _drawerScrollOffsets[_lastRenderedDrawerTab] = _drawerScroll.VerticalOffset;
        };

        var drawerLayout = new WpfControls.DockPanel { LastChildFill = true };
        WpfControls.DockPanel.SetDock(drawerHeadBorder, WpfControls.Dock.Top);
        WpfControls.DockPanel.SetDock(drawerSubBorder, WpfControls.Dock.Top);
        drawerLayout.Children.Add(drawerHeadBorder);
        drawerLayout.Children.Add(drawerSubBorder);
        drawerLayout.Children.Add(_drawerScroll);

        var drawerTransforms = new WpfMedia.TransformGroup();
        drawerTransforms.Children.Add(_drawerScale);
        drawerTransforms.Children.Add(_drawerTrans);
        _drawerBorder = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Right,
            VerticalAlignment = Wpf.VerticalAlignment.Stretch,
            Width = 316,
            RenderTransformOrigin = new Wpf.Point(1.0, 0.5),
            RenderTransform = drawerTransforms,
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(228, 14, 17, 25)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(34, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1, 0, 0, 0),
            Visibility = Wpf.Visibility.Collapsed,
            Child = drawerLayout
        };
        _drawerBorder.MouseLeftButtonDown += (_, e) => { e.Handled = true; };
        _drawerBorder.MouseWheel += (_, e) => { e.Handled = true; };
        _root.Children.Add(_drawerBorder);

        // Timers
        _hudTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(2500) };
        _hudTimer.Tick += (_, _) =>
        {
            _hudTimer.Stop();
            if (!_listPopup.IsOpen && !_morePopup.IsOpen && !_enhancePopup.IsOpen && !_aspectPopup.IsOpen && !_danmakuPopup.IsOpen && !_audioPopup.IsOpen && !_switchPopup.IsOpen && !_drawerOpen && !_isDraggingSeek && !_isDraggingVol) SetHudHidden(true);
        };
        _osdTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(680) };
        _osdTimer.Tick += (_, _) =>
        {
            _osdTimer.Stop();
            _osdBorder.Visibility = Wpf.Visibility.Collapsed;
        };
        _clockTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(15) };
        _clockTimer.Tick += (_, _) => _clockText.Text = DateTime.Now.ToString("HH:mm");
        _clockTimer.Start();

        _clickTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(220) };
        _clickTimer.Tick += (_, _) =>
        {
            _clickTimer.Stop();
            _onAction("toggle", null);
        };
        _rightHoldTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(260) };
        _rightHoldTimer.Tick += (_, _) =>
        {
            _rightHoldTimer.Stop();
            _rightBoostActive = true;
            _onAction("setRateTemp", 2.0);
            _boostText.Text = "⏩ 2.0x 倍速快进中";
            _osdBorder.Visibility = Wpf.Visibility.Collapsed;
            _boostBadge.Visibility = Wpf.Visibility.Visible;
        };

        _leftRepeatTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(220) };
        _leftRepeatTimer.Tick += (_, _) =>
        {
            _leftAccumSec += 5;
            _seekLockUntilUtc = DateTime.UtcNow.AddMilliseconds(700);
            _timePosSec = Math.Max(0, _timePosSec - 5.0);
            _curTimeText.Text = FmtTime(_timePosSec);
            RefreshProgressBars();
            _boostText.Text = $"⏪ 快退 -{_leftAccumSec}s";
        };

        _leftHoldTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(260) };
        _leftHoldTimer.Tick += (_, _) =>
        {
            _leftHoldTimer.Stop();
            _leftHoldActive = true;
            _leftAccumSec = 5;
            _seekLockUntilUtc = DateTime.UtcNow.AddMilliseconds(700);
            _timePosSec = Math.Max(0, _timePosSec - 5.0);
            _curTimeText.Text = FmtTime(_timePosSec);
            RefreshProgressBars();
            _boostText.Text = "⏪ 快退 -5s";
            _osdBorder.Visibility = Wpf.Visibility.Collapsed;
            _boostBadge.Visibility = Wpf.Visibility.Visible;
            _leftRepeatTimer.Start();
        };

        _cursorWatchTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(220) };
        _cursorWatchTimer.Tick += (_, _) =>
        {
            if (!IsVisible || (!_hudHidden && !_screenLocked))
            {
                _cursorWatchTimer.Stop();
                return;
            }
            if (_screenLocked && _unlockFloatBtn.Visibility == Wpf.Visibility.Visible)
                return;
            if (GetCursorPos(out var pt))
            {
                if (Math.Abs(pt.X - _hiddenCursorPt.X) > 3 || Math.Abs(pt.Y - _hiddenCursorPt.Y) > 3)
                {
                    if (_targetScreenBounds.IsEmpty || _targetScreenBounds.Contains(pt.X, pt.Y))
                    {
                        EnsureZOrderOnTop();
                        BumpHud();
                    }
                }
            }
        };

        _fsFadeTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(90) };
        _fsFadeTimer.Tick += (_, _) =>
        {
            _fsFadeTimer.Stop();
            var anim = new WpfMedia.Animation.DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(150))
            {
                FillBehavior = WpfMedia.Animation.FillBehavior.Stop
            };
            _topHud.Opacity = 1;
            _bottomHud.Opacity = 1;
            _topHud.BeginAnimation(Wpf.UIElement.OpacityProperty, anim);
            _bottomHud.BeginAnimation(Wpf.UIElement.OpacityProperty, anim);
            BumpHud();
        };

        _unlockTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(2400) };
        _unlockTimer.Tick += (_, _) =>
        {
            if (_screenLocked && _unlockFloatBtn.IsMouseOver)
                return;
            _unlockTimer.Stop();
            if (_screenLocked)
            {
                _unlockFloatBtn.Visibility = Wpf.Visibility.Collapsed;
                if (IsVisible)
                {
                    if (GetCursorPos(out var pt)) _hiddenCursorPt = pt;
                    _cursorWatchTimer.Start();
                }
            }
        };

        AttachSeekHandlers();
        HookStageInput();
    }

    private void AttachSeekHandlers()
    {
        var ease = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut };
        var thumbEase = new WpfAnim.BackEase { Amplitude = 0.45, EasingMode = WpfAnim.EasingMode.EaseOut };
        _seekTrackGrid.MouseEnter += (_, _) =>
        {
            var dur = TimeSpan.FromMilliseconds(160);
            _seekRailBg.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(7, dur) { EasingFunction = ease });
            _seekBufBar.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(7, dur) { EasingFunction = ease });
            _seekFillBar.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(7, dur) { EasingFunction = ease });
            _seekThumb.Visibility = Wpf.Visibility.Visible;
            _seekThumbScale.ScaleX = 0.4;
            _seekThumbScale.ScaleY = 0.4;
            _seekThumbScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(200)) { EasingFunction = thumbEase });
            _seekThumbScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(200)) { EasingFunction = thumbEase });
            _hoverTip.Opacity = 0;
            _hoverTip.Visibility = Wpf.Visibility.Visible;
            _hoverTip.BeginAnimation(Wpf.UIElement.OpacityProperty, new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(140)) { EasingFunction = ease });
        };
        _seekTrackGrid.MouseLeave += (_, _) =>
        {
            if (!_isDraggingSeek)
            {
                var dur = TimeSpan.FromMilliseconds(160);
                _seekRailBg.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(4, dur) { EasingFunction = ease });
                _seekBufBar.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(4, dur) { EasingFunction = ease });
                _seekFillBar.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(4, dur) { EasingFunction = ease });
                _seekThumb.Visibility = Wpf.Visibility.Collapsed;
            }
            _hoverTip.Visibility = Wpf.Visibility.Collapsed;
        };
        _seekTrackGrid.MouseMove += (_, e) =>
        {
            var w = _seekTrackGrid.ActualWidth;
            if (w <= 0 || _durationSec <= 0) return;
            var pos = Math.Clamp(e.GetPosition(_seekTrackGrid).X, 0, w);
            var targetSec = (pos / w) * _durationSec;
            _hoverTipText.Text = FmtTime(targetSec);
            _hoverTip.Margin = new Wpf.Thickness(Math.Clamp(pos - 22, 0, Math.Max(0, w - 48)), -26, 0, 0);
            if (_isDraggingSeek)
            {
                _timePosSec = targetSec;
                _curTimeText.Text = FmtTime(_timePosSec);
                RefreshProgressBars();
            }
        };
        _seekTrackGrid.MouseLeftButtonDown += (_, e) =>
        {
            _isDraggingSeek = true;
            _seekTrackGrid.CaptureMouse();
            var w = _seekTrackGrid.ActualWidth;
            if (w > 0 && _durationSec > 0)
            {
                var pos = Math.Clamp(e.GetPosition(_seekTrackGrid).X, 0, w);
                _timePosSec = (pos / w) * _durationSec;
                _curTimeText.Text = FmtTime(_timePosSec);
                RefreshProgressBars();
            }
            e.Handled = true;
        };
        _seekTrackGrid.MouseLeftButtonUp += (_, e) =>
        {
            if (!_isDraggingSeek) return;
            _isDraggingSeek = false;
            _seekTrackGrid.ReleaseMouseCapture();
            var w = _seekTrackGrid.ActualWidth;
            if (w > 0 && _durationSec > 0)
            {
                var pos = Math.Clamp(e.GetPosition(_seekTrackGrid).X, 0, w);
                _timePosSec = (pos / w) * _durationSec;
                _seekLockUntilUtc = DateTime.UtcNow.AddMilliseconds(1500);
                _curTimeText.Text = FmtTime(_timePosSec);
                RefreshProgressBars();
                _onAction("seek", _timePosSec);
            }
            e.Handled = true;
        };
        _seekTrackGrid.SizeChanged += (_, _) => RefreshProgressBars();
        _miniBarGrid.SizeChanged += (_, _) => RefreshProgressBars();
    }

    private void HookStageInput()
    {
        Wpf.Point lastPt = new(-1, -1);
        MouseMove += (_, e) =>
        {
            var pt = e.GetPosition(this);
            if (_isMiniPip && !_screenLocked && _pipDragOrigin.HasValue && e.LeftButton == WpfInput.MouseButtonState.Pressed)
            {
                if (Math.Abs(pt.X - _pipDragOrigin.Value.X) > 4 || Math.Abs(pt.Y - _pipDragOrigin.Value.Y) > 4)
                {
                    _pipDragOrigin = null;
                    _clickTimer.Stop();
                    ReleaseCapture();
                    SendMessage(_ownerHandle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
                    return;
                }
            }
            if (Math.Abs(pt.X - lastPt.X) > 1 || Math.Abs(pt.Y - lastPt.Y) > 1)
            {
                lastPt = pt;
                BumpHud();
            }
        };
        MouseLeftButtonUp += (_, _) => { _pipDragOrigin = null; };
        MouseWheel += (_, e) =>
        {
            if (_screenLocked) { BumpHud(); e.Handled = true; return; }
            if (_listPopup.IsOpen || _morePopup.IsOpen || _enhancePopup.IsOpen || _aspectPopup.IsOpen || _danmakuPopup.IsOpen || _switchPopup.IsOpen || _drawerOpen) return;
            BumpHud();
            _onAction("volumeDelta", e.Delta > 0 ? 0.05 : -0.05);
            e.Handled = true;
        };
        MouseLeftButtonDown += (_, e) =>
        {
            if (_drawerOpen && _drawerBorder.Visibility == Wpf.Visibility.Visible && _drawerBorder.ActualWidth > 0 && _drawerBorder.ActualHeight > 0)
            {
                try
                {
                    var origin = _drawerBorder.TranslatePoint(new Wpf.Point(0, 0), this);
                    var clickPt = e.GetPosition(this);
                    if (clickPt.X >= origin.X && clickPt.X <= origin.X + _drawerBorder.ActualWidth
                        && clickPt.Y >= origin.Y && clickPt.Y <= origin.Y + _drawerBorder.ActualHeight)
                    {
                        return;
                    }
                }
                catch { }
            }
            if (e.OriginalSource is Wpf.DependencyObject d && IsInsideInteractiveHud(d)) return;
            Focus();
            BumpHud();
            if (_screenLocked) return;
            if (_isMiniPip) _pipDragOrigin = e.GetPosition(this);
            if (_drawerOpen)
            {
                _onAction("drawerClose", null);
                return;
            }
            if (_enhancePopup.IsOpen || _aspectPopup.IsOpen || _danmakuPopup.IsOpen || _audioPopup.IsOpen || _morePopup.IsOpen || _listPopup.IsOpen || _switchPopup.IsOpen)
            {
                _enhancePopup.IsOpen = false;
                _aspectPopup.IsOpen = false;
                _danmakuPopup.IsOpen = false;
                _audioPopup.IsOpen = false;
                _morePopup.IsOpen = false;
                _listPopup.IsOpen = false;
                _switchPopup.IsOpen = false;
                return;
            }
            if (e.ClickCount == 2)
            {
                _clickTimer.Stop();
                _onAction("fullscreen", null);
            }
            else
            {
                _clickTimer.Stop();
                _clickTimer.Start();
            }
        };
        PreviewKeyDown += (_, e) =>
        {
            int vk = WpfInput.KeyInterop.VirtualKeyFromKey(e.Key == WpfInput.Key.System ? e.SystemKey : e.Key);
            if (HandleWin32Key(0x0100, vk, e.IsRepeat)) e.Handled = true;
        };
        PreviewKeyUp += (_, e) =>
        {
            int vk = WpfInput.KeyInterop.VirtualKeyFromKey(e.Key == WpfInput.Key.System ? e.SystemKey : e.Key);
            if (HandleWin32Key(0x0101, vk, false)) e.Handled = true;
        };
        PreviewMouseUp += (_, e) =>
        {
            if (e.ChangedButton == WpfInput.MouseButton.XButton1 && HandleMouseBackButton())
                e.Handled = true;
        };
    }

    public bool HandleMouseBackButton()
    {
        if (_listPopup.IsOpen || _morePopup.IsOpen || _enhancePopup.IsOpen ||
            _aspectPopup.IsOpen || _danmakuPopup.IsOpen || _audioPopup.IsOpen || _switchPopup.IsOpen)
        {
            CloseAllPopups();
            return true;
        }
        if (_drawerOpen)
        {
            ForceCloseDrawer();
            _onAction("drawerClose", null);
            return true;
        }
        if (_screenLocked)
        {
            BumpHud();
            ShowOsd("已锁屏 · 请先解锁后再退出");
            return true;
        }
        _onAction("back", null);
        return true;
    }

    public bool IsTextInputFocused() => WpfInput.Keyboard.FocusedElement is WpfPrimitives.TextBoxBase;

    public bool HandleWin32Key(int msg, int vk, bool isRepeat)
    {
        const int WM_KEYDOWN = 0x0100;
        const int WM_KEYUP = 0x0101;
        if (msg != WM_KEYDOWN && msg != WM_KEYUP) return false;

        long nowTick = Environment.TickCount64;
        if (!isRepeat && msg == _lastKeyMsg && vk == _lastKeyVk && nowTick - _lastKeyTick < 20)
            return true;
        _lastKeyMsg = msg;
        _lastKeyVk = vk;
        _lastKeyTick = nowTick;

        if (IsTextInputFocused())
        {
            if (msg == WM_KEYDOWN && vk == 0x1B)
            {
                _morePopup.IsOpen = false;
                return true;
            }
            return false;
        }

        if (msg == WM_KEYDOWN)
        {
            if (_screenLocked)
            {
                if (vk == 0x4C) // L
                {
                    SetScreenLocked(false);
                    return true;
                }
                BumpHud();
                ShowOsd("已锁屏 · 点击左侧锁图标或按 L 键解锁");
                return vk != 0x1B;
            }
            switch (vk)
            {
                case 0x4C: // L
                    if (!isRepeat) SetScreenLocked(true);
                    return true;
                case 0x20: // VK_SPACE
                    _onAction("toggle", null);
                    return true;
                case 0x25: // VK_LEFT
                    if (_isLive) return true;
                    if (!isRepeat && !_leftHoldTimer.IsEnabled && !_leftHoldActive)
                        _leftHoldTimer.Start();
                    return true;
                case 0x27: // VK_RIGHT
                    if (_isLive) return true;
                    if (!isRepeat && !_rightHoldTimer.IsEnabled && !_rightBoostActive)
                        _rightHoldTimer.Start();
                    return true;
                case 0x26: // VK_UP
                    _onAction("volumeDelta", 0.05);
                    return true;
                case 0x28: // VK_DOWN
                    _onAction("volumeDelta", -0.05);
                    return true;
                case 0x4D: // M
                    _onAction("mute", null);
                    return true;
                case 0xDB: // [
                    _onAction("speedStep", -1);
                    return true;
                case 0xDD: // ]
                    _onAction("speedStep", 1);
                    return true;
                case 0x09: // VK_TAB
                    _onAction("geek", null);
                    return true;
                case 0x46: // F
                    _onAction("fullscreen", null);
                    return true;
                case 0x1B: // VK_ESCAPE
                    if (_listPopup.IsOpen) _listPopup.IsOpen = false;
                    else if (_morePopup.IsOpen) _morePopup.IsOpen = false;
                    else if (_enhancePopup.IsOpen) _enhancePopup.IsOpen = false;
                    else if (_aspectPopup.IsOpen) _aspectPopup.IsOpen = false;
                    else if (_danmakuPopup.IsOpen) _danmakuPopup.IsOpen = false;
                    else if (_audioPopup.IsOpen) _audioPopup.IsOpen = false;
                    else if (_switchPopup.IsOpen) _switchPopup.IsOpen = false;
                    else if (_drawerOpen) _onAction("drawerClose", null);
                    else _onAction("escape", null);
                    return true;
            }
            return false;
        }

        // WM_KEYUP
        if (vk == 0x25) // VK_LEFT
        {
            _leftHoldTimer.Stop();
            _leftRepeatTimer.Stop();
            if (_isLive || _screenLocked) return true;
            if (_leftHoldActive)
            {
                _leftHoldActive = false;
                _boostBadge.Visibility = Wpf.Visibility.Collapsed;
                _seekLockUntilUtc = DateTime.UtcNow.AddMilliseconds(1800);
                _onAction("seekExact", _timePosSec);
            }
            else
            {
                _seekLockUntilUtc = DateTime.UtcNow.AddMilliseconds(1800);
                _timePosSec = Math.Max(0, _timePosSec - 5.0);
                _curTimeText.Text = FmtTime(_timePosSec);
                RefreshProgressBars();
                ShowOsd($"快退 -5s · {FmtTime(_timePosSec)}");
                _onAction("seekDelta", -5.0);
            }
            return true;
        }
        if (vk == 0x27) // VK_RIGHT
        {
            _rightHoldTimer.Stop();
            if (_isLive || _screenLocked) return true;
            if (_rightBoostActive)
            {
                _rightBoostActive = false;
                _boostBadge.Visibility = Wpf.Visibility.Collapsed;
                _onAction("setRateTemp", 0);
                ShowOsd($"恢复 {_defaultSpeedLabel}");
            }
            else
            {
                _seekLockUntilUtc = DateTime.UtcNow.AddMilliseconds(1800);
                double maxDur = _durationSec > 0 ? _durationSec : double.MaxValue;
                _timePosSec = Math.Clamp(_timePosSec + 5.0, 0, maxDur);
                _curTimeText.Text = FmtTime(_timePosSec);
                RefreshProgressBars();
                ShowOsd($"快进 +5s · {FmtTime(_timePosSec)}");
                _onAction("seekDelta", 5.0);
            }
            return true;
        }
        return false;
    }

    private bool IsInsideInteractiveHud(Wpf.DependencyObject obj)
    {
        var cur = obj;
        while (cur != null)
        {
            if (cur == _topHud || cur == _bottomHud || cur == _nextCard || cur == _skipIntroCard || cur == _drawerBorder || cur == _unlockFloatBtn) return true;
            cur = WpfMedia.VisualTreeHelper.GetParent(cur);
        }
        return false;
    }

    private void CloseAllPopups()
    {
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
    }

    private void CloseDrawerIfOpen()
    {
        if (_drawerOpen)
        {
            _onAction("drawer", null);
            ForceCloseDrawer();
        }
    }

    private void OpenListPopup(string tag, WpfControls.Button target)
    {
        CloseDrawerIfOpen();
        if (_listPopup.IsOpen && _openListTag == tag)
        {
            _listPopup.IsOpen = false;
            return;
        }
        if (_lastClosedListTag == tag && (DateTime.UtcNow - _lastListClosedAt).TotalMilliseconds < 250) return;
        _morePopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        _listPanel.Children.Clear();
        _openListTag = tag;

        var items = new List<(string Label, bool Selected, Action OnPick)>();
        if (tag == "stream")
        {
            foreach (var s in _streams)
            {
                int idx = s.Index;
                items.Add((s.Name, s.Selected, () => _onAction("selectStream", idx)));
            }
        }
        else if (tag == "speed")
        {
            foreach (var r in new[] { "0.5x", "0.75x", "1x", "1.25x", "1.5x", "2x" })
            {
                string lbl = r;
                double val = double.Parse(r.TrimEnd('x'), System.Globalization.CultureInfo.InvariantCulture);
                items.Add((r, string.Equals(_defaultSpeedLabel, r, StringComparison.OrdinalIgnoreCase), () =>
                {
                    _defaultSpeedLabel = lbl;
                    _speedBtn.Content = lbl;
                    _onAction("selectSpeed", val);
                }));
            }
        }
        else if (tag == "aspect")
        {
            foreach (var (id, name) in new[] { ("fit", "适应"), ("crop", "裁切（铺满去黑边）"), ("stretch", "拉伸"), ("pan", "全景") })
            {
                string m = id;
                string shortName = id == "crop" ? "裁切" : name;
                items.Add((name, _aspectMode == m, () =>
                {
                    _aspectMode = m;
                    _aspectBtn.Content = shortName;
                    _onAction("selectAspect", m);
                }));
            }
        }
        else if (tag == "engine")
        {
            foreach (var (id, name) in new[] { ("web", "WebView2"), ("mpv", "MPV 软解"), ("mpv_hw", "MPV 硬解") })
            {
                string eng = id;
                string lbl = name;
                items.Add((name, _engineId == eng, () =>
                {
                    _engineId = eng;
                    _engineBtn.Content = lbl;
                    _onAction("selectEngine", eng);
                }));
            }
        }

        if (items.Count == 0) return;
        foreach (var it in items)
        {
            var rowGrid = new WpfControls.Grid();
            rowGrid.Children.Add(new WpfControls.TextBlock
            {
                Text = it.Label,
                Foreground = it.Selected ? AccentBrush : TextPrimaryBrush,
                FontSize = 12.5,
                FontWeight = it.Selected ? Wpf.FontWeights.Bold : Wpf.FontWeights.Normal,
                VerticalAlignment = Wpf.VerticalAlignment.Center,
                Margin = new Wpf.Thickness(0, 0, 20, 0)
            });
            if (it.Selected)
            {
                rowGrid.Children.Add(new WpfControls.TextBlock
                {
                    Text = "✓",
                    Foreground = AccentBrush,
                    FontSize = 12.5,
                    FontWeight = Wpf.FontWeights.Bold,
                    HorizontalAlignment = Wpf.HorizontalAlignment.Right,
                    VerticalAlignment = Wpf.VerticalAlignment.Center
                });
            }
            var itemBg = it.Selected
                ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(46, 180, 197, 255))
                : WpfMedia.Brushes.Transparent;
            var btn = AttachSpringButtonAnim(new WpfControls.Button
            {
                Content = rowGrid,
                Background = itemBg,
                BorderThickness = new Wpf.Thickness(0),
                Padding = new Wpf.Thickness(10, 7, 10, 7),
                HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                FocusVisualStyle = null,
                Cursor = WpfInput.Cursors.Hand,
                Template = BuildRoundTemplate(ThemeRadius(8), it.Selected ? itemBg : PillHoverBrush)
            }, 1.025);
            var pick = it.OnPick;
            btn.Click += (_, _) =>
            {
                _listPopup.IsOpen = false;
                pick();
            };
            _listPanel.Children.Add(btn);
        }

        _listPopup.PlacementTarget = target;
        _listPopup.IsOpen = true;
        _hudTimer.Stop();
    }

    private void ToggleMorePopup()
    {
        CloseDrawerIfOpen();
        _listPopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        if (_morePopup.IsOpen) { _morePopup.IsOpen = false; return; }
        if ((DateTime.UtcNow - _lastMoreClosedAt).TotalMilliseconds < 250) return;
        RebuildMoreMenu();
        _morePopup.IsOpen = true;
        _hudTimer.Stop();
    }

    private void ToggleEnhancePopup()
    {
        CloseDrawerIfOpen();
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        if (_enhancePopup.IsOpen) { _enhancePopup.IsOpen = false; return; }
        if ((DateTime.UtcNow - _lastEnhanceClosedAt).TotalMilliseconds < 250) return;
        RebuildEnhanceMenu();
        _enhancePopup.IsOpen = true;
        _hudTimer.Stop();
    }

    private void ToggleAspectPopup()
    {
        CloseDrawerIfOpen();
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        if (_aspectPopup.IsOpen) { _aspectPopup.IsOpen = false; return; }
        if ((DateTime.UtcNow - _lastAspectClosedAt).TotalMilliseconds < 250) return;
        RebuildAspectMenu();
        _aspectPopup.IsOpen = true;
        _hudTimer.Stop();
    }

    private void ToggleDanmakuPopup()
    {
        CloseDrawerIfOpen();
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        if (_danmakuPopup.IsOpen) { _danmakuPopup.IsOpen = false; return; }
        if ((DateTime.UtcNow - _lastDanmakuClosedAt).TotalMilliseconds < 250) return;
        RebuildDanmakuMenu();
        _danmakuPopup.IsOpen = true;
        _hudTimer.Stop();
    }

    private void ToggleAudioPopup()
    {
        CloseDrawerIfOpen();
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        if (_audioPopup.IsOpen) { _audioPopup.IsOpen = false; return; }
        if ((DateTime.UtcNow - _lastAudioClosedAt).TotalMilliseconds < 250) return;
        RebuildAudioMenu();
        _audioPopup.IsOpen = true;
        _hudTimer.Stop();
    }

    private void RebuildAudioMenu()
    {
        _audioPanel.Children.Clear();
        _audioPanel.Children.Add(new WpfControls.TextBlock
        {
            Text = "声音增强",
            Foreground = TextMutedBrush,
            FontSize = 11,
            FontWeight = Wpf.FontWeights.SemiBold,
            Margin = new Wpf.Thickness(2, 2, 2, 6)
        });
        var modeWrap = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 0, 0, 10) };
        foreach (var (id, lbl) in new[] { ("off", "原声"), ("loud", "音量放大"), ("voice", "人声清晰"), ("bass", "影院低音") })
        {
            string m = id;
            var chip = MakeSmallChip(lbl, _audioEnhanceMode == m);
            chip.Margin = new Wpf.Thickness(0, 0, 6, 6);
            chip.Click += (_, _) =>
            {
                _audioEnhanceMode = m;
                _onAction("setAudioEnhance", new { mode = m });
                RebuildAudioMenu();
            };
            modeWrap.Children.Add(chip);
        }
        _audioPanel.Children.Add(modeWrap);

        _audioPanel.Children.Add(new WpfControls.TextBlock
        {
            Text = "音量增益",
            Foreground = TextMutedBrush,
            FontSize = 11,
            FontWeight = Wpf.FontWeights.SemiBold,
            Margin = new Wpf.Thickness(2, 0, 2, 6)
        });
        var boostWrap = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 0, 0, 10) };
        foreach (var bVal in new[] { 100, 150, 200 })
        {
            int bv = bVal;
            var chip = MakeSmallChip($"{bv}%", _audioBoost == bv);
            chip.Margin = new Wpf.Thickness(0, 0, 6, 4);
            chip.Click += (_, _) =>
            {
                _audioBoost = bv;
                _onAction("setAudioEnhance", new { boost = bv });
                RebuildAudioMenu();
            };
            boostWrap.Children.Add(chip);
        }
        _audioPanel.Children.Add(boostWrap);

        var delayRow = new WpfControls.DockPanel { LastChildFill = true };
        var delayBtns = new WpfControls.StackPanel { Orientation = WpfControls.Orientation.Horizontal };
        foreach (var (d, lbl) in new[] { (-0.1, "-0.1s"), (0.0, "重置"), (0.1, "+0.1s") })
        {
            double delta = d;
            var b = MakeSmallChip(lbl, false);
            b.Margin = new Wpf.Thickness(4, 0, 0, 0);
            b.Click += (_, _) =>
            {
                if (delta == 0.0) { _audioDelaySec = 0; _onAction("resetAudioDelay", null); }
                else { _audioDelaySec = Math.Round(_audioDelaySec + delta, 2); _onAction("stepAudioDelay", delta); }
                RebuildAudioMenu();
            };
            delayBtns.Children.Add(b);
        }
        WpfControls.DockPanel.SetDock(delayBtns, WpfControls.Dock.Right);
        delayRow.Children.Add(delayBtns);
        delayRow.Children.Add(new WpfControls.TextBlock
        {
            Text = $"音频延迟 {_audioDelaySec:+0.0;-0.0;0.0}s",
            Foreground = TextPrimaryBrush,
            FontSize = 12,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        });
        _audioPanel.Children.Add(delayRow);
    }

    private void RebuildAspectMenu()
    {
        _aspectPanel.Children.Clear();
        void AddTitle(string t) => _aspectPanel.Children.Add(new WpfControls.TextBlock
        {
            Text = t,
            Foreground = TextMutedBrush,
            FontSize = 11,
            FontWeight = Wpf.FontWeights.SemiBold,
            Margin = new Wpf.Thickness(2, 4, 2, 6)
        });

        AddTitle("填充模式");
        var fillWrap = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 0, 0, 8) };
        foreach (var (id, lbl) in new[] { ("fit", "适应"), ("crop", "铺满去黑边"), ("stretch", "拉伸") })
        {
            string m = id;
            bool act = _aspectMode == m || (m == "crop" && _aspectMode == "pan");
            var chip = MakeSmallChip(lbl, act);
            chip.Margin = new Wpf.Thickness(0, 0, 6, 6);
            chip.Click += (_, _) =>
            {
                _aspectMode = m;
                _onAction("setVideoLayout", new { fillMode = m, aspectOverride = _aspectOverride, zoom = _videoZoom });
                RebuildAspectMenu();
            };
            fillWrap.Children.Add(chip);
        }
        _aspectPanel.Children.Add(fillWrap);

        AddTitle("强制画面比例");
        var arWrap = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 0, 0, 8) };
        foreach (var (id, lbl) in new[] { ("auto", "默认"), ("16:9", "16:9"), ("4:3", "4:3"), ("21:9", "21:9") })
        {
            string ar = id;
            var chip = MakeSmallChip(lbl, _aspectOverride == ar);
            chip.Margin = new Wpf.Thickness(0, 0, 6, 6);
            chip.Click += (_, _) =>
            {
                _aspectOverride = ar;
                _onAction("setVideoLayout", new { fillMode = _aspectMode, aspectOverride = ar, zoom = _videoZoom });
                RebuildAspectMenu();
            };
            arWrap.Children.Add(chip);
        }
        _aspectPanel.Children.Add(arWrap);

        AddTitle("画面缩放（可裁切内置黑边）");
        var zoomWrap = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 0, 0, 10) };
        foreach (var (zVal, lbl) in new[] { (-0.4, "75%"), (0.0, "100%"), (0.2, "115%"), (0.38, "130%"), (0.58, "150%") })
        {
            double z = zVal;
            var chip = MakeSmallChip(lbl, Math.Abs(_videoZoom - z) < 0.05);
            chip.Margin = new Wpf.Thickness(0, 0, 6, 6);
            chip.Click += (_, _) =>
            {
                _videoZoom = z;
                _onAction("setVideoLayout", new { fillMode = _aspectMode, aspectOverride = _aspectOverride, zoom = z });
                RebuildAspectMenu();
            };
            zoomWrap.Children.Add(chip);
        }
        _aspectPanel.Children.Add(zoomWrap);

        var resetBtn = MakeSmallChip("重置画面尺寸", false);
        resetBtn.HorizontalAlignment = Wpf.HorizontalAlignment.Right;
        resetBtn.Click += (_, _) =>
        {
            _aspectMode = "fit";
            _aspectOverride = "auto";
            _videoZoom = 0.0;
            _onAction("setVideoLayout", new { fillMode = "fit", aspectOverride = "auto", zoom = 0.0 });
            RebuildAspectMenu();
        };
        _aspectPanel.Children.Add(resetBtn);
    }

    private void RebuildDanmakuMenu()
    {
        _danmakuPanel.Children.Clear();

        var topDock = new WpfControls.DockPanel { LastChildFill = true, Margin = new Wpf.Thickness(0, 0, 0, 10) };
        var rightStack = new WpfControls.StackPanel { Orientation = WpfControls.Orientation.Horizontal };
        var rematchBtn = MakeSmallChip("重新匹配", false);
        rematchBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        rematchBtn.Click += (_, _) => { _danmakuPopup.IsOpen = false; _onAction("rematchDanmaku", null); };
        var toggleBtn = new WpfControls.Button
        {
            Content = MakeMiniToggle(_danmakuOn),
            Background = WpfMedia.Brushes.Transparent,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(9), WpfMedia.Brushes.Transparent)
        };
        toggleBtn.Click += (_, _) =>
        {
            _danmakuOn = !_danmakuOn;
            _onAction("danmaku", null);
            RebuildDanmakuMenu();
        };
        rightStack.Children.Add(rematchBtn);
        rightStack.Children.Add(toggleBtn);
        WpfControls.DockPanel.SetDock(rightStack, WpfControls.Dock.Right);
        topDock.Children.Add(rightStack);
        topDock.Children.Add(new WpfControls.TextBlock
        {
            Text = _danmakuCount > 0 ? $"弹幕 ({_danmakuCount} 条)" : "弹幕设置",
            Foreground = TextPrimaryBrush,
            FontSize = 13,
            FontWeight = Wpf.FontWeights.SemiBold,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        });
        _danmakuPanel.Children.Add(topDock);

        void AddDmGroup(string title, (object Val, string Label)[] opts, Func<object, bool> isSel, Action<object> onPick)
        {
            _danmakuPanel.Children.Add(new WpfControls.TextBlock
            {
                Text = title,
                Foreground = TextMutedBrush,
                FontSize = 11,
                Margin = new Wpf.Thickness(2, 2, 2, 5)
            });
            var wrap = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 0, 0, 6) };
            foreach (var (val, lbl) in opts)
            {
                var v = val;
                var chip = MakeSmallChip(lbl, isSel(v));
                chip.Margin = new Wpf.Thickness(0, 0, 6, 6);
                chip.Click += (_, _) => onPick(v);
                wrap.Children.Add(chip);
            }
            _danmakuPanel.Children.Add(wrap);
        }

        AddDmGroup("字号", new (object, string)[] { (16, "小"), (20, "中"), (24, "大") },
            v => _danmakuFontSize == (int)v,
            v => { _danmakuFontSize = (int)v; _onAction("setDanmakuConfig", new { fontSize = _danmakuFontSize }); RebuildDanmakuMenu(); });

        AddDmGroup("透明度", new (object, string)[] { (40, "40%"), (65, "65%"), (85, "85%"), (100, "100%") },
            v => _danmakuOpacity == (int)v,
            v => { _danmakuOpacity = (int)v; _onAction("setDanmakuConfig", new { opacity = _danmakuOpacity }); RebuildDanmakuMenu(); });

        AddDmGroup("显示区域", new (object, string)[] { (25, "1/4屏"), (50, "半屏"), (75, "3/4屏"), (100, "全屏") },
            v => _danmakuArea == (int)v,
            v => { _danmakuArea = (int)v; _onAction("setDanmakuConfig", new { area = _danmakuArea }); RebuildDanmakuMenu(); });

        AddDmGroup("滚动速度", new (object, string)[] { (0.75, "慢"), (1.0, "正常"), (1.35, "快") },
            v => Math.Abs(_danmakuSpeed - (double)v) < 0.05,
            v => { _danmakuSpeed = (double)v; _onAction("setDanmakuConfig", new { speed = _danmakuSpeed }); RebuildDanmakuMenu(); });

        _danmakuPanel.Children.Add(new WpfControls.TextBlock
        {
            Text = $"时间偏移（当前 {_danmakuOffsetSec:+#;-#;0}s）",
            Foreground = TextMutedBrush,
            FontSize = 11,
            Margin = new Wpf.Thickness(2, 2, 2, 5)
        });
        var offWrap = new WpfControls.WrapPanel();
        foreach (var (d, lbl) in new[] { (-5, "-5s"), (-1, "-1s"), (0, "重置"), (1, "+1s"), (5, "+5s") })
        {
            int delta = d;
            var chip = MakeSmallChip(lbl, false);
            chip.Margin = new Wpf.Thickness(0, 0, 6, 4);
            chip.Click += (_, _) =>
            {
                _danmakuOffsetSec = delta == 0 ? 0 : _danmakuOffsetSec + delta;
                _onAction("stepDanmakuOffset", delta == 0 ? -9999 : delta);
                RebuildDanmakuMenu();
            };
            offWrap.Children.Add(chip);
        }
        _danmakuPanel.Children.Add(offWrap);
    }

    private void RebuildEnhanceMenu()
    {
        _enhancePanel.Children.Clear();

        void AddGroupTitle(string title)
        {
            _enhancePanel.Children.Add(new WpfControls.TextBlock
            {
                Text = title,
                Foreground = TextMutedBrush,
                FontSize = 11,
                FontWeight = Wpf.FontWeights.SemiBold,
                Margin = new Wpf.Thickness(2, 4, 2, 6)
            });
        }

        AddGroupTitle("画质模式");
        var presetGrid = new WpfPrimitives.UniformGrid { Columns = 2, Margin = new Wpf.Thickness(0, 0, 0, 10) };
        var presets = new List<(string Id, string Title, string Sub)>
        {
            ("raw", "原画直出", "零滤镜 · 省电"),
            ("anime_balanced", "动漫 · 均衡", "线条锐化 · 核显流畅"),
            ("anime_ultra", "动漫 · 极致", "去噪 + 线条重构"),
            ("cinema_clear", "影视 · 清晰", "CAS 自适应锐化")
        };
        if (_hasNvidiaRtx) presets.Add(("rtx_vsr", "RTX 超分", "NVIDIA AI 硬件超分"));

        foreach (var (id, title, sub) in presets)
        {
            bool active = _enhancePreset == id;
            var stack = new WpfControls.StackPanel();
            stack.Children.Add(new WpfControls.TextBlock
            {
                Text = title,
                FontSize = 12.5,
                FontWeight = active ? Wpf.FontWeights.Bold : Wpf.FontWeights.SemiBold,
                Foreground = active ? AccentTextBrush : TextPrimaryBrush
            });
            stack.Children.Add(new WpfControls.TextBlock
            {
                Text = sub,
                FontSize = 10.5,
                Margin = new Wpf.Thickness(0, 2, 0, 0),
                Foreground = active
                    ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(200, AccentTextBrush.Color.R, AccentTextBrush.Color.G, AccentTextBrush.Color.B))
                    : TextMutedBrush
            });
            var btn = AttachSpringButtonAnim(new WpfControls.Button
            {
                Content = stack,
                Padding = new Wpf.Thickness(10, 8, 10, 8),
                Margin = new Wpf.Thickness(3),
                HorizontalContentAlignment = Wpf.HorizontalAlignment.Left,
                Background = active ? AccentBrush : SecBgBrush,
                BorderThickness = new Wpf.Thickness(0),
                FocusVisualStyle = null,
                Cursor = WpfInput.Cursors.Hand,
                Template = BuildRoundTemplate(ThemeRadius(10), active ? AccentBrush : PillHoverBrush)
            }, 1.03);
            string pickedId = id;
            btn.Click += (_, _) =>
            {
                _enhancePreset = pickedId;
                _onAction("setEnhance", new { preset = pickedId });
                RebuildEnhanceMenu();
            };
            presetGrid.Children.Add(btn);
        }
        _enhancePanel.Children.Add(presetGrid);

        AddGroupTitle("画面增强");
        void AddToggleRow(string label, bool isOn, Action onToggle)
        {
            var rowDock = new WpfControls.DockPanel { LastChildFill = true };
            var pillToggle = MakeMiniToggle(isOn);
            WpfControls.DockPanel.SetDock(pillToggle, WpfControls.Dock.Right);
            rowDock.Children.Add(pillToggle);
            rowDock.Children.Add(new WpfControls.TextBlock
            {
                Text = label,
                FontSize = 12.5,
                Foreground = TextPrimaryBrush,
                VerticalAlignment = Wpf.VerticalAlignment.Center
            });
            var rowBtn = AttachSpringButtonAnim(new WpfControls.Button
            {
                Content = rowDock,
                Height = 36,
                Padding = new Wpf.Thickness(10, 0, 10, 0),
                Margin = new Wpf.Thickness(0, 0, 0, 4),
                HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                Background = isOn ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(26, AccentBrush.Color.R, AccentBrush.Color.G, AccentBrush.Color.B)) : SecBgBrush,
                BorderThickness = new Wpf.Thickness(0),
                FocusVisualStyle = null,
                Cursor = WpfInput.Cursors.Hand,
                Template = BuildRoundTemplate(ThemeRadius(10), PillHoverBrush)
            }, 1.02);
            rowBtn.Click += (_, _) => onToggle();
            _enhancePanel.Children.Add(rowBtn);
        }

        AddToggleRow("MPV 平滑补帧（免外挂）", _enhanceInterpolation, () =>
        {
            _enhanceInterpolation = !_enhanceInterpolation;
            _onAction("setEnhance", new { interpolation = _enhanceInterpolation });
            RebuildEnhanceMenu();
        });
        AddToggleRow("去色带（消除暗部色块）", _enhanceDeband, () =>
        {
            _enhanceDeband = !_enhanceDeband;
            _onAction("setEnhance", new { deband = _enhanceDeband });
            RebuildEnhanceMenu();
        });
        if (_hasNvidiaRtx)
        {
            AddToggleRow("RTX 视频 HDR（需系统已开 HDR）", _enhanceRtxHdr, () =>
            {
                _enhanceRtxHdr = !_enhanceRtxHdr;
                _onAction("setEnhance", new { rtxHdr = _enhanceRtxHdr });
                RebuildEnhanceMenu();
            });
        }

        AddGroupTitle("外挂补帧");
        var lsText = _lsActive
            ? "小黄鸭补帧（LSFG 运行中 · 点击关闭）"
            : (_lsFound ? "小黄鸭补帧（一键接管）" : "小黄鸭补帧（未配置路径 · 去设置）");
        var lsBtn = AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = lsText,
            Height = 34,
            Padding = new Wpf.Thickness(12, 0, 12, 0),
            FontSize = 12,
            FontWeight = _lsActive ? Wpf.FontWeights.Bold : Wpf.FontWeights.SemiBold,
            Foreground = _lsActive ? AccentTextBrush : TextPrimaryBrush,
            Background = _lsActive ? AccentBrush : SecBgBrush,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(17), _lsActive ? AccentBrush : PillHoverBrush)
        }, 1.03);
        lsBtn.Click += (_, _) =>
        {
            _enhancePopup.IsOpen = false;
            if (_lsFound)
                _onAction("toggleLs", !_lsActive);
            else
                _onAction("openEnhanceSettings", null);
        };
        _enhancePanel.Children.Add(lsBtn);
    }

    private void ToggleSwitchPopup()
    {
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        if (_switchPopup.IsOpen) { _switchPopup.IsOpen = false; return; }
        if ((DateTime.UtcNow - _lastSwitchClosedAt).TotalMilliseconds < 250) return;
        _switchPopup.IsOpen = true;
        _hudTimer.Stop();
        _onAction("openSwitchSource", null);
    }

    public void UpdateSwitchSources(JsonElement p)
    {
        if (p.TryGetProperty("status", out var st)) _switchStatusText.Text = st.GetString() ?? "";
        _switchListPanel.Children.Clear();
        if (!p.TryGetProperty("items", out var arr) || arr.ValueKind != JsonValueKind.Array) return;
        foreach (var it in arr.EnumerateArray())
        {
            int idx = it.TryGetProperty("index", out var ip) ? ip.GetInt32() : 0;
            string title = it.TryGetProperty("title", out var tp) ? (tp.GetString() ?? "") : "";
            string sub = it.TryGetProperty("sub", out var sp) ? (sp.GetString() ?? "") : "";
            int ms = it.TryGetProperty("latencyMs", out var lp) ? lp.GetInt32() : 0;

            var rowGrid = new WpfControls.Grid();
            rowGrid.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = new Wpf.GridLength(1, Wpf.GridUnitType.Star) });
            rowGrid.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = Wpf.GridLength.Auto });

            var leftStack = new WpfControls.StackPanel();
            var titleRow = new WpfControls.WrapPanel { Orientation = WpfControls.Orientation.Horizontal };
            titleRow.Children.Add(new WpfControls.TextBlock
            {
                Text = title,
                Foreground = TextPrimaryBrush,
                FontSize = 12.5,
                FontWeight = Wpf.FontWeights.SemiBold,
                Margin = new Wpf.Thickness(0, 0, 6, 0),
                VerticalAlignment = Wpf.VerticalAlignment.Center
            });
            if (it.TryGetProperty("tags", out var tagsEl) && tagsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var tg in tagsEl.EnumerateArray())
                {
                    var tStr = tg.GetString() ?? "";
                    if (string.IsNullOrWhiteSpace(tStr)) continue;
                    titleRow.Children.Add(new WpfControls.Border
                    {
                        Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(46, 180, 197, 255)),
                        CornerRadius = new Wpf.CornerRadius(5),
                        Padding = new Wpf.Thickness(5, 1, 5, 1),
                        Margin = new Wpf.Thickness(0, 1, 4, 1),
                        Child = new WpfControls.TextBlock
                        {
                            Text = tStr,
                            Foreground = AccentBrush,
                            FontSize = 10,
                            FontWeight = Wpf.FontWeights.Bold
                        }
                    });
                }
            }
            leftStack.Children.Add(titleRow);
            if (!string.IsNullOrEmpty(sub))
            {
                leftStack.Children.Add(new WpfControls.TextBlock
                {
                    Text = sub,
                    Foreground = TextMutedBrush,
                    FontSize = 11,
                    Margin = new Wpf.Thickness(0, 3, 0, 0),
                    TextTrimming = Wpf.TextTrimming.CharacterEllipsis
                });
            }
            WpfControls.Grid.SetColumn(leftStack, 0);
            rowGrid.Children.Add(leftStack);

            if (ms > 0)
            {
                var msColor = ms < 600
                    ? WpfMedia.Color.FromRgb(0x67, 0xCF, 0x90)
                    : (ms < 1500 ? WpfMedia.Color.FromRgb(0xE5, 0xB1, 0x5D) : WpfMedia.Color.FromArgb(160, 255, 255, 255));
                var msTb = new WpfControls.TextBlock
                {
                    Text = $"{ms}ms",
                    Foreground = new WpfMedia.SolidColorBrush(msColor),
                    FontSize = 11.5,
                    FontWeight = Wpf.FontWeights.SemiBold,
                    VerticalAlignment = Wpf.VerticalAlignment.Center,
                    Margin = new Wpf.Thickness(10, 0, 0, 0)
                };
                WpfControls.Grid.SetColumn(msTb, 1);
                rowGrid.Children.Add(msTb);
            }

            var btn = AttachSpringButtonAnim(new WpfControls.Button
            {
                Content = rowGrid,
                Background = SecBgBrush,
                BorderThickness = new Wpf.Thickness(0),
                Padding = new Wpf.Thickness(10, 8, 10, 8),
                Margin = new Wpf.Thickness(0, 0, 0, 6),
                HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                FocusVisualStyle = null,
                Cursor = WpfInput.Cursors.Hand,
                Template = BuildRoundTemplate(ThemeRadius(10), PillHoverBrush)
            }, 1.02);
            btn.Click += (_, _) =>
            {
                _switchPopup.IsOpen = false;
                _onAction("pickSwitchSource", idx);
            };
            _switchListPanel.Children.Add(btn);
        }
    }

    public void SelfTestAllPopups()
    {
        RebuildMoreMenu();
        _morePopup.IsOpen = true;
        _morePopup.IsOpen = false;
        ToggleSwitchPopup();
        _switchPopup.IsOpen = false;
        OpenListPopup("aspect", _aspectBtn);
        _listPopup.IsOpen = false;
        OpenListPopup("speed", _speedBtn);
        _listPopup.IsOpen = false;
        OpenListPopup("engine", _engineBtn);
        _listPopup.IsOpen = false;
        if (_streams.Count > 1)
        {
            OpenListPopup("stream", _streamBtn);
            _listPopup.IsOpen = false;
        }
    }

    private void RebuildMoreMenu()
    {
        _morePanel.Children.Clear();

        // Section 1: Skip Intro / Outro (with custom input)
        var skipBox = MakeMenuSection("片头片尾跳过（输入秒数或 分:秒）");
        skipBox.Children.Add(MakeSkipInputRow("片头", _skipIntroSec, "设为当前",
            sec => { _skipIntroSec = sec; _onAction("setIntroSec", sec); RebuildMoreMenu(); },
            () => { _onAction("setIntroNow", null); _morePopup.IsOpen = false; }));
        skipBox.Children.Add(MakeSkipInputRow("片尾", _skipOutroSec, "设为剩余",
            sec => { _skipOutroSec = sec; _onAction("setOutroSec", sec); RebuildMoreMenu(); },
            () => { _onAction("setOutroNow", null); _morePopup.IsOpen = false; }));
        var resetBtn = MakeSmallChip("重置本剧为全局默认", false);
        resetBtn.HorizontalAlignment = Wpf.HorizontalAlignment.Left;
        resetBtn.Click += (_, _) => { _morePopup.IsOpen = false; _onAction("resetSkip", null); };
        skipBox.Children.Add(resetBtn);

        // Section 2: Display & Playback toggles
        var dispBox = MakeMenuSection("显示与交互");
        dispBox.Children.Add(MakeToggleRow("隐藏控制栏时显示底部迷你进度条", _miniBarEnabled, () =>
        {
            _miniBarEnabled = !_miniBarEnabled;
            _onAction("toggleMiniBar", null);
            RebuildMoreMenu();
        }));
        dispBox.Children.Add(MakeToggleRow("极客参数浮层（分辨率/缓存/丢帧）", _geekOn, () =>
        {
            _geekOn = !_geekOn;
            _onAction("geek", null);
            RebuildMoreMenu();
        }));

        // Section 3: Video Color EQ (only show offsets in title when non-zero)
        var eqDirty = _videoBrightness != 0 || _videoContrast != 0 || _videoSaturation != 0;
        var eqTitle = eqDirty
            ? $"画面色彩微调（亮{_videoBrightness:+#;-#;0} 对{_videoContrast:+#;-#;0} 饱{_videoSaturation:+#;-#;0}）"
            : "画面色彩微调";
        var eqBox = MakeMenuSection(eqTitle);
        var eqRow = new WpfControls.WrapPanel();
        foreach (var (prop, label, delta) in new[] {
            ("brightness", "亮度-", -5), ("brightness", "亮度+", 5),
            ("contrast", "对比-", -5), ("contrast", "对比+", 5),
            ("saturation", "饱和-", -5), ("saturation", "饱和+", 5),
            ("reset", "重置色彩", 0)
        })
        {
            string pName = prop;
            int dVal = delta;
            var b = MakeSmallChip(label, false);
            b.Margin = new Wpf.Thickness(0, 0, 6, 4);
            b.Click += (_, _) =>
            {
                if (pName == "reset")
                {
                    _videoBrightness = 0; _videoContrast = 0; _videoSaturation = 0;
                    _onAction("resetVideoEq", null);
                }
                else
                {
                    if (pName == "brightness") _videoBrightness = Math.Clamp(_videoBrightness + dVal, -50, 50);
                    else if (pName == "contrast") _videoContrast = Math.Clamp(_videoContrast + dVal, -50, 50);
                    else if (pName == "saturation") _videoSaturation = Math.Clamp(_videoSaturation + dVal, -50, 50);
                    _onAction("stepVideoEq", new { brightness = _videoBrightness, contrast = _videoContrast, saturation = _videoSaturation });
                }
                RebuildMoreMenu();
            };
            eqRow.Children.Add(b);
        }
        eqBox.Children.Add(eqRow);

        // Section 4: Audio / Sub tracks
        if (_audioTracks.Count > 1)
        {
            var aBox = MakeMenuSection("音轨选择");
            var wrap = new WpfControls.WrapPanel();
            foreach (var t in _audioTracks)
            {
                string id = t.Id;
                var b = MakeSmallChip(t.Label, t.Selected);
                b.Margin = new Wpf.Thickness(0, 0, 6, 6);
                b.Click += (_, _) => { _morePopup.IsOpen = false; _onAction("setAudioTrack", id); };
                wrap.Children.Add(b);
            }
            aBox.Children.Add(wrap);
        }
        if (_subTracks.Count > 0)
        {
            var sBox = MakeMenuSection("字幕轨道");
            var wrap = new WpfControls.WrapPanel();
            var offBtn = MakeSmallChip("关闭", _subTracks.All(x => !x.Selected));
            offBtn.Margin = new Wpf.Thickness(0, 0, 6, 6);
            offBtn.Click += (_, _) => { _morePopup.IsOpen = false; _onAction("setSubTrack", "no"); };
            wrap.Children.Add(offBtn);
            foreach (var t in _subTracks)
            {
                string id = t.Id;
                var b = MakeSmallChip(t.Label, t.Selected);
                b.Margin = new Wpf.Thickness(0, 0, 6, 6);
                b.Click += (_, _) => { _morePopup.IsOpen = false; _onAction("setSubTrack", id); };
                wrap.Children.Add(b);
            }
            sBox.Children.Add(wrap);
            var subDelayRow = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 4, 0, 0) };
            subDelayRow.Children.Add(new WpfControls.TextBlock
            {
                Text = $"字幕延迟 {_subDelaySec:+0.0;-0.0;0.0}s：",
                Foreground = TextMutedBrush,
                FontSize = 11.5,
                VerticalAlignment = Wpf.VerticalAlignment.Center,
                Margin = new Wpf.Thickness(0, 0, 6, 0)
            });
            foreach (var (d, lbl) in new[] { (-0.5, "-0.5s"), (0.0, "重置"), (0.5, "+0.5s") })
            {
                double delta = d;
                var sb = MakeSmallChip(lbl, false);
                sb.Margin = new Wpf.Thickness(0, 0, 6, 0);
                sb.Click += (_, _) =>
                {
                    if (delta == 0.0) { _subDelaySec = 0; _onAction("resetSubDelay", null); }
                    else { _subDelaySec = Math.Round(_subDelaySec + delta, 2); _onAction("stepSubDelay", delta); }
                    RebuildMoreMenu();
                };
                subDelayRow.Children.Add(sb);
            }
            sBox.Children.Add(subDelayRow);
        }

        // Section 5: Tools
        var toolBox = MakeMenuSection("工具");
        var toolRow = new WpfControls.StackPanel { Orientation = WpfControls.Orientation.Horizontal };
        var extBtn = MakeSmallChip("外部播放器打开", false);
        extBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        extBtn.Click += (_, _) => { _morePopup.IsOpen = false; _onAction("openExternal", null); };
        toolRow.Children.Add(extBtn);
        toolBox.Children.Add(toolRow);
    }

    private WpfControls.StackPanel MakeMenuSection(string title)
    {
        var border = new WpfControls.Border
        {
            Background = SecBgBrush,
            CornerRadius = new Wpf.CornerRadius(10),
            Padding = new Wpf.Thickness(10, 8, 10, 8),
            Margin = new Wpf.Thickness(0, 0, 0, 8)
        };
        var inner = new WpfControls.StackPanel();
        inner.Children.Add(new WpfControls.TextBlock
        {
            Text = title,
            Foreground = TextMutedBrush,
            FontSize = 11.5,
            FontWeight = Wpf.FontWeights.Bold,
            Margin = new Wpf.Thickness(0, 0, 0, 6)
        });
        border.Child = inner;
        _morePanel.Children.Add(border);
        return inner;
    }

    private static int ParseTimeInput(string? raw)
    {
        var s = (raw ?? "").Trim();
        if (string.IsNullOrEmpty(s)) return -1;
        if (s.Contains(':'))
        {
            var parts = s.Split(':');
            if (parts.Length == 2 && int.TryParse(parts[0], out var m) && int.TryParse(parts[1], out var sec))
                return Math.Max(0, m * 60 + sec);
        }
        return int.TryParse(s.TrimEnd('s', 'S'), out var v) ? Math.Max(0, v) : -1;
    }

    private WpfControls.Grid MakeSkipInputRow(string label, int currentSec, string quickBtnText, Action<int> onSetSec, Action onQuick)
    {
        var g = new WpfControls.Grid { Margin = new Wpf.Thickness(0, 0, 0, 6) };
        g.Children.Add(new WpfControls.TextBlock
        {
            Text = $"{label}：",
            Foreground = TextPrimaryBrush,
            FontSize = 12,
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        });
        var sp = new WpfControls.StackPanel
        {
            Orientation = WpfControls.Orientation.Horizontal,
            HorizontalAlignment = Wpf.HorizontalAlignment.Right
        };
        var tb = new WpfControls.TextBox
        {
            Text = $"{currentSec}",
            Width = 50,
            Height = 23,
            Padding = new Wpf.Thickness(4, 1, 4, 1),
            FontSize = 11.5,
            Foreground = TextPrimaryBrush,
            CaretBrush = AccentBrush,
            Background = WpfMedia.Brushes.Transparent,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            VerticalContentAlignment = Wpf.VerticalAlignment.Center,
            HorizontalContentAlignment = Wpf.HorizontalAlignment.Center
        };
        var tbWrap = new WpfControls.Border
        {
            CornerRadius = new Wpf.CornerRadius(8),
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(40, 255, 255, 255)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(55, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            Child = tb
        };
        void CommitInput()
        {
            var parsed = ParseTimeInput(tb.Text);
            if (parsed >= 0) onSetSec(parsed);
        }
        tb.KeyDown += (_, e) =>
        {
            if (e.Key == WpfInput.Key.Enter) { e.Handled = true; CommitInput(); }
        };
        var okBtn = MakeSmallChip("确定", true);
        okBtn.Margin = new Wpf.Thickness(5, 0, 0, 0);
        okBtn.Click += (_, _) => CommitInput();

        var quickBtn = MakeSmallChip(quickBtnText, false);
        quickBtn.Margin = new Wpf.Thickness(4, 0, 0, 0);
        quickBtn.Click += (_, _) => onQuick();

        sp.Children.Add(tbWrap);
        sp.Children.Add(okBtn);
        sp.Children.Add(quickBtn);
        g.Children.Add(sp);
        return g;
    }

    private WpfControls.Grid MakeToggleRow(string label, bool on, Action onToggle)
    {
        var g = new WpfControls.Grid { Margin = new Wpf.Thickness(0, 0, 0, 6) };
        g.Children.Add(new WpfControls.TextBlock
        {
            Text = label,
            Foreground = TextPrimaryBrush,
            FontSize = 12,
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            TextTrimming = Wpf.TextTrimming.CharacterEllipsis,
            MaxWidth = 210
        });
        var btn = MakeSmallChip(on ? "已开启" : "已关闭", on);
        btn.HorizontalAlignment = Wpf.HorizontalAlignment.Right;
        btn.Click += (_, _) => onToggle();
        g.Children.Add(btn);
        return g;
    }

    private WpfControls.Button MakeSmallChip(string text, bool active) => AttachSpringButtonAnim(new WpfControls.Button
    {
        Content = text,
        Height = 26,
        Padding = new Wpf.Thickness(12, 0, 12, 0),
        FontSize = 11.5,
        FontWeight = active ? Wpf.FontWeights.Bold : Wpf.FontWeights.SemiBold,
        Foreground = active ? AccentTextBrush : TextPrimaryBrush,
        Background = active ? AccentBrush : SecBgBrush,
        BorderThickness = new Wpf.Thickness(0),
        FocusVisualStyle = null,
        Cursor = WpfInput.Cursors.Hand,
        Template = BuildRoundTemplate(ThemeRadius(13), active ? AccentBrush : PillHoverBrush)
    }, 1.06);

    private void AttachVolumeHandlers()
    {
        void ApplyVolAt(double x)
        {
            double w = _volTrackGrid.ActualWidth > 0 ? _volTrackGrid.ActualWidth : 78;
            double v = Math.Clamp(x / w, 0, 1);
            RefreshVolumeBar(v);
            _onAction("setVolume", v);
        }
        var volEase = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut };
        var volThumbEase = new WpfAnim.BackEase { Amplitude = 0.4, EasingMode = WpfAnim.EasingMode.EaseOut };
        _volTrackGrid.MouseEnter += (_, _) =>
        {
            var dur = TimeSpan.FromMilliseconds(150);
            _volRailBg.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(6, dur) { EasingFunction = volEase });
            _volFillBar.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(6, dur) { EasingFunction = volEase });
            _volThumbScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfAnim.DoubleAnimation(1.22, TimeSpan.FromMilliseconds(160)) { EasingFunction = volThumbEase });
            _volThumbScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfAnim.DoubleAnimation(1.22, TimeSpan.FromMilliseconds(160)) { EasingFunction = volThumbEase });
        };
        _volTrackGrid.MouseLeave += (_, _) =>
        {
            if (_isDraggingVol) return;
            var dur = TimeSpan.FromMilliseconds(150);
            _volRailBg.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(4, dur) { EasingFunction = volEase });
            _volFillBar.BeginAnimation(Wpf.FrameworkElement.HeightProperty, new WpfAnim.DoubleAnimation(4, dur) { EasingFunction = volEase });
            _volThumbScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfAnim.DoubleAnimation(1.0, dur) { EasingFunction = volEase });
            _volThumbScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfAnim.DoubleAnimation(1.0, dur) { EasingFunction = volEase });
        };
        _volTrackGrid.MouseLeftButtonDown += (_, e) =>
        {
            _isDraggingVol = true;
            _volTrackGrid.CaptureMouse();
            ApplyVolAt(e.GetPosition(_volTrackGrid).X);
            e.Handled = true;
        };
        _volTrackGrid.MouseMove += (_, e) =>
        {
            if (_isDraggingVol) ApplyVolAt(e.GetPosition(_volTrackGrid).X);
        };
        _volTrackGrid.MouseLeftButtonUp += (_, e) =>
        {
            if (!_isDraggingVol) return;
            _isDraggingVol = false;
            _volTrackGrid.ReleaseMouseCapture();
            ApplyVolAt(e.GetPosition(_volTrackGrid).X);
            e.Handled = true;
        };
    }

    private void RefreshVolumeBar(double v)
    {
        _currentVol01 = Math.Clamp(v, 0, 1);
        double w = _volTrackGrid.ActualWidth > 0 ? _volTrackGrid.ActualWidth : 78;
        double fillW = w * _currentVol01;
        _volFillBar.Width = fillW;
        _volThumb.Margin = new Wpf.Thickness(Math.Clamp(fillW - 5.5, 0, Math.Max(0, w - 11)), 0, 0, 0);
        _volPctText.Text = $"{Math.Round(_currentVol01 * 100)}%";
    }

    private void SetScreenLocked(bool locked)
    {
        _screenLocked = locked;
        if (locked)
        {
            _listPopup.IsOpen = false;
            _morePopup.IsOpen = false;
            _enhancePopup.IsOpen = false;
            _aspectPopup.IsOpen = false;
            _danmakuPopup.IsOpen = false;
            _audioPopup.IsOpen = false;
            _switchPopup.IsOpen = false;
            if (_drawerOpen) _onAction("drawerClose", null);
            SetHudHidden(true);
            _unlockFloatBtn.Content = MakeSvgIcon(SVG_LOCK, 17, false, TextPrimaryBrush);
            _unlockFloatBtn.Opacity = 0.72;
            _unlockFloatBtn.ToolTip = "点击解锁屏幕 (L)";
            _unlockFloatBtn.Visibility = _isMiniPip ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
            _unlockTimer.Stop();
            _unlockTimer.Start();
            ShowOsd("已锁屏防误触 · 点击左侧锁图标或按 L 解锁");
        }
        else
        {
            _unlockTimer.Stop();
            _unlockFloatBtn.Content = MakeSvgIcon(SVG_UNLOCK, 17, false, TextPrimaryBrush);
            _unlockFloatBtn.Opacity = 0.85;
            _unlockFloatBtn.ToolTip = "锁屏防误触 (L)";
            _unlockFloatBtn.Visibility = _isMiniPip ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
            BumpHud();
            ShowOsd("已解锁屏幕");
        }
    }

    public void BumpHud()
    {
        if (_screenLocked)
        {
            _unlockFloatBtn.Visibility = _isMiniPip ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
            _unlockTimer.Stop();
            _unlockTimer.Start();
            return;
        }
        SetHudHidden(false);
        _hudTimer.Stop();
        _hudTimer.Start();
    }

    private void SetHudHidden(bool hidden)
    {
        if (_hudHidden == hidden && _topHud.Visibility == (hidden ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible))
        {
            if (hidden && IsVisible && !_cursorWatchTimer.IsEnabled)
            {
                if (GetCursorPos(out var pt0)) _hiddenCursorPt = pt0;
                _cursorWatchTimer.Start();
            }
            return;
        }
        _hudHidden = hidden;
        var ease = new WpfMedia.Animation.CubicEase { EasingMode = WpfMedia.Animation.EasingMode.EaseOut };
        var dur = TimeSpan.FromMilliseconds(hidden ? 200 : 180);

        if (hidden)
        {
            _topHud.IsHitTestVisible = false;
            _bottomHud.IsHitTestVisible = false;
            Cursor = WpfInput.Cursors.None;
            _miniBarGrid.Visibility = (_miniBarEnabled && !_isLive) ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
            if (!_screenLocked) _unlockFloatBtn.Visibility = Wpf.Visibility.Collapsed;

            var topOp = new WpfMedia.Animation.DoubleAnimation(0, dur) { EasingFunction = ease };
            topOp.Completed += (_, _) => { if (_hudHidden) _topHud.Visibility = Wpf.Visibility.Collapsed; };
            var botOp = new WpfMedia.Animation.DoubleAnimation(0, dur) { EasingFunction = ease };
            botOp.Completed += (_, _) => { if (_hudHidden) _bottomHud.Visibility = Wpf.Visibility.Collapsed; };

            _topHud.BeginAnimation(Wpf.UIElement.OpacityProperty, topOp);
            _bottomHud.BeginAnimation(Wpf.UIElement.OpacityProperty, botOp);
            _topHudTrans.BeginAnimation(WpfMedia.TranslateTransform.YProperty, new WpfMedia.Animation.DoubleAnimation(-10, dur) { EasingFunction = ease });
            _bottomHudTrans.BeginAnimation(WpfMedia.TranslateTransform.YProperty, new WpfMedia.Animation.DoubleAnimation(12, dur) { EasingFunction = ease });
            _bottomHudScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfMedia.Animation.DoubleAnimation(0.97, dur) { EasingFunction = ease });
            _bottomHudScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfMedia.Animation.DoubleAnimation(0.97, dur) { EasingFunction = ease });

            if (IsVisible)
            {
                if (GetCursorPos(out var pt)) _hiddenCursorPt = pt;
                _cursorWatchTimer.Start();
            }
        }
        else
        {
            _cursorWatchTimer.Stop();
            _topHud.Visibility = Wpf.Visibility.Visible;
            _bottomHud.Visibility = Wpf.Visibility.Visible;
            _topHud.IsHitTestVisible = true;
            _bottomHud.IsHitTestVisible = true;
            Cursor = WpfInput.Cursors.Arrow;
            _miniBarGrid.Visibility = Wpf.Visibility.Collapsed;
            _unlockFloatBtn.Visibility = _isMiniPip ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;

            _topHud.BeginAnimation(Wpf.UIElement.OpacityProperty, new WpfMedia.Animation.DoubleAnimation(1, dur) { EasingFunction = ease });
            _bottomHud.BeginAnimation(Wpf.UIElement.OpacityProperty, new WpfMedia.Animation.DoubleAnimation(1, dur) { EasingFunction = ease });
            _topHudTrans.BeginAnimation(WpfMedia.TranslateTransform.YProperty, new WpfMedia.Animation.DoubleAnimation(0, dur) { EasingFunction = ease });
            _bottomHudTrans.BeginAnimation(WpfMedia.TranslateTransform.YProperty, new WpfMedia.Animation.DoubleAnimation(0, dur) { EasingFunction = ease });
            _bottomHudScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfMedia.Animation.DoubleAnimation(1.0, dur) { EasingFunction = ease });
            _bottomHudScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfMedia.Animation.DoubleAnimation(1.0, dur) { EasingFunction = ease });
        }
    }

    internal void EnsureOnTopAndWake()
    {
        EnsureZOrderOnTop();
        BumpHud();
    }

    private void EnsureZOrderOnTop()
    {
        try
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd != IntPtr.Zero)
                SetWindowPos(hwnd, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
        catch { }
    }

    protected override void OnClosed(EventArgs e)
    {
        _cursorWatchTimer.Stop();
        _fsFadeTimer.Stop();
        _unlockTimer.Stop();
        _hudTimer.Stop();
        _osdTimer.Stop();
        _clockTimer.Stop();
        _clickTimer.Stop();
        _rightHoldTimer.Stop();
        _leftHoldTimer.Stop();
        _leftRepeatTimer.Stop();
        base.OnClosed(e);
    }

    internal IntPtr GetHwnd() => new WindowInteropHelper(this).Handle;

    internal void MarkSyncedRect(System.Drawing.Rectangle r)
    {
        _lastSyncRect = r;
        _targetScreenBounds = r;
    }

    internal void BeginFullscreenTransition()
    {
        _fsFadeTimer.Stop();
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        if (_drawerOpen) _onAction("drawerClose", null);
        _topHud.BeginAnimation(Wpf.UIElement.OpacityProperty, null);
        _bottomHud.BeginAnimation(Wpf.UIElement.OpacityProperty, null);
        _topHud.Opacity = 0;
        _bottomHud.Opacity = 0;
    }

    internal void EndFullscreenTransition()
    {
        _fsFadeTimer.Stop();
        _fsFadeTimer.Start();
    }

    private static bool IsSubFile(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return false;
        var ext = Path.GetExtension(path).ToLowerInvariant();
        return ext is ".srt" or ".ass" or ".ssa" or ".vtt";
    }

    public void ShowOsd(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return;
        _osdText.Text = text;
        if (_osdBorder.Visibility != Wpf.Visibility.Visible)
        {
            _osdBorder.Opacity = 0;
            _osdScale.ScaleX = 0.92;
            _osdScale.ScaleY = 0.92;
            _osdBorder.Visibility = Wpf.Visibility.Visible;
            var ease = new WpfAnim.BackEase { Amplitude = 0.3, EasingMode = WpfAnim.EasingMode.EaseOut };
            var dur = TimeSpan.FromMilliseconds(200);
            _osdBorder.BeginAnimation(Wpf.UIElement.OpacityProperty, new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(160)));
            _osdScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfAnim.DoubleAnimation(1.0, dur) { EasingFunction = ease });
            _osdScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfAnim.DoubleAnimation(1.0, dur) { EasingFunction = ease });
        }
        _osdTimer.Stop();
        _osdTimer.Start();
    }

    public void ClearDanmaku()
    {
        _danmakuCanvas.Children.Clear();
        Array.Clear(_danmakuLaneFreeAt, 0, _danmakuLaneFreeAt.Length);
    }

    public void EmitDanmakuBatch(JsonElement p)
    {
        if (!IsVisible || ActualWidth < 120) return;
        if (!p.TryGetProperty("items", out var itemsEl) || itemsEl.ValueKind != JsonValueKind.Array) return;

        double fontSize = p.TryGetProperty("fontSize", out var fsEl) && fsEl.TryGetDouble(out var fs) ? Math.Clamp(fs, 14, 38) : 22;
        double opacity = p.TryGetProperty("opacity", out var opEl) && opEl.TryGetDouble(out var op) ? Math.Clamp(op, 0.15, 1.0) : 0.85;
        double areaPct = p.TryGetProperty("areaPct", out var arEl) && arEl.TryGetDouble(out var ar) ? Math.Clamp(ar, 15, 100) : 50;
        double speed = p.TryGetProperty("speed", out var spEl) && spEl.TryGetDouble(out var sp) ? Math.Clamp(sp, 0.4, 2.5) : 1.0;
        int maxLanes = p.TryGetProperty("maxLanes", out var mlEl) && mlEl.TryGetInt32(out var ml) ? Math.Clamp(ml, 1, 20) : 8;

        _danmakuCanvas.Opacity = opacity;
        double canvasH = Math.Max(80, ActualHeight * areaPct / 100.0);
        _danmakuCanvas.Height = canvasH;

        double rowH = fontSize * 1.42;
        int lanes = Math.Clamp(Math.Min(maxLanes, (int)(canvasH / rowH)), 1, 20);
        double durSec = Math.Clamp(7.5 / speed, 3.0, 14.0);
        double nowSec = Environment.TickCount64 / 1000.0;
        double hostW = ActualWidth;

        int emitted = 0;
        foreach (var item in itemsEl.EnumerateArray())
        {
            if (emitted >= 24) break;
            var txt = item.TryGetProperty("text", out var tEl) ? (tEl.GetString() ?? "").Trim() : "";
            if (string.IsNullOrEmpty(txt)) continue;
            emitted++;

            int chosenLane = -1;
            double earliest = double.MaxValue;
            int earliestLane = 0;
            for (int i = 0; i < lanes; i++)
            {
                if (_danmakuLaneFreeAt[i] <= nowSec)
                {
                    chosenLane = i;
                    break;
                }
                if (_danmakuLaneFreeAt[i] < earliest)
                {
                    earliest = _danmakuLaneFreeAt[i];
                    earliestLane = i;
                }
            }
            if (chosenLane < 0) chosenLane = earliestLane;

            var colorHex = item.TryGetProperty("color", out var cEl) ? (cEl.GetString() ?? "#FFFFFF") : "#FFFFFF";
            WpfMedia.Brush fgBrush = WpfMedia.Brushes.White;
            try
            {
                var col = (WpfMedia.Color)WpfMedia.ColorConverter.ConvertFromString(colorHex);
                var b = new WpfMedia.SolidColorBrush(col);
                b.Freeze();
                fgBrush = b;
            }
            catch { }

            var tb = new WpfControls.TextBlock
            {
                Text = txt,
                FontFamily = new WpfMedia.FontFamily("Microsoft YaHei UI"),
                FontSize = fontSize,
                FontWeight = Wpf.FontWeights.Bold,
                Foreground = fgBrush,
                Effect = _dmShadow,
                IsHitTestVisible = false
            };
            tb.Measure(new Wpf.Size(double.PositiveInfinity, double.PositiveInfinity));
            double textW = Math.Max(40, tb.DesiredSize.Width);

            var trans = new WpfMedia.TranslateTransform(hostW + 18, 0);
            tb.RenderTransform = trans;
            WpfControls.Canvas.SetTop(tb, 12 + chosenLane * rowH);
            _danmakuCanvas.Children.Add(tb);

            // 按文本宽度估算尾部完全进入屏幕所需时间，防止前后弹幕重叠
            double totalDist = hostW + textW + 50;
            double enterDelay = durSec * ((textW + 28) / Math.Max(1, totalDist));
            _danmakuLaneFreeAt[chosenLane] = Math.Max(nowSec, _danmakuLaneFreeAt[chosenLane]) + enterDelay;

            var anim = new WpfAnim.DoubleAnimation
            {
                From = hostW + 18,
                To = -textW - 32,
                Duration = new Wpf.Duration(TimeSpan.FromSeconds(durSec)),
                FillBehavior = WpfAnim.FillBehavior.Stop
            };
            anim.Completed += (_, _) => _danmakuCanvas.Children.Remove(tb);
            trans.BeginAnimation(WpfMedia.TranslateTransform.XProperty, anim);
        }
    }

    public void SetMiniPipMode(bool isPip)
    {
        if (_isMiniPip == isPip) return;
        _isMiniPip = isPip;
        if (isPip)
        {
            if (_screenLocked) SetScreenLocked(false);
            _listPopup.IsOpen = false;
            _morePopup.IsOpen = false;
            _enhancePopup.IsOpen = false;
            _aspectPopup.IsOpen = false;
            _danmakuPopup.IsOpen = false;
            _audioPopup.IsOpen = false;
            _switchPopup.IsOpen = false;
            _titleText.MaxWidth = 240;
            _lineTag.Visibility = Wpf.Visibility.Collapsed;
            _clockText.Visibility = Wpf.Visibility.Collapsed;
            _moreBtn.Visibility = Wpf.Visibility.Collapsed;
            _minBtn.Visibility = Wpf.Visibility.Collapsed;
            _maxBtn.Visibility = Wpf.Visibility.Collapsed;
            _restorePipBtn.Visibility = Wpf.Visibility.Visible;

            _prevBtn.Visibility = Wpf.Visibility.Collapsed;
            _nextBtn.Visibility = Wpf.Visibility.Collapsed;
            _volTrackGrid.Visibility = Wpf.Visibility.Collapsed;
            _audioBtn.Visibility = Wpf.Visibility.Collapsed;
            _streamBtn.Visibility = Wpf.Visibility.Collapsed;
            _speedBtn.Visibility = Wpf.Visibility.Collapsed;
            _aspectBtn.Visibility = Wpf.Visibility.Collapsed;
            _danmakuBtn.Visibility = Wpf.Visibility.Collapsed;
            _engineBtn.Visibility = Wpf.Visibility.Collapsed;
            _enhanceBtn.Visibility = Wpf.Visibility.Collapsed;
            _switchSrcBtn.Visibility = Wpf.Visibility.Collapsed;
            _drawerBtn.Visibility = Wpf.Visibility.Collapsed;
            _unlockFloatBtn.Visibility = Wpf.Visibility.Collapsed;
            _liveBackBtn.Visibility = (_isLiveChannel && _liveBehind) ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
        }
        else
        {
            _titleText.MaxWidth = 520;
            _lineTag.Visibility = string.IsNullOrEmpty(_lineText.Text) ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
            _clockText.Visibility = Wpf.Visibility.Visible;
            _moreBtn.Visibility = Wpf.Visibility.Visible;
            _minBtn.Visibility = Wpf.Visibility.Visible;
            _maxBtn.Visibility = Wpf.Visibility.Visible;
            _restorePipBtn.Visibility = Wpf.Visibility.Collapsed;

            _prevBtn.Visibility = Wpf.Visibility.Visible;
            _nextBtn.Visibility = Wpf.Visibility.Visible;
            _volTrackGrid.Visibility = Wpf.Visibility.Visible;
            _audioBtn.Visibility = Wpf.Visibility.Visible;
            _streamBtn.Visibility = _streams.Count > 1 ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
            _speedBtn.Visibility = Wpf.Visibility.Visible;
            _aspectBtn.Visibility = Wpf.Visibility.Visible;
            _danmakuBtn.Visibility = Wpf.Visibility.Visible;
            _engineBtn.Visibility = Wpf.Visibility.Visible;
            _enhanceBtn.Visibility = Wpf.Visibility.Visible;
            _switchSrcBtn.Visibility = Wpf.Visibility.Collapsed;
            _drawerBtn.Visibility = Wpf.Visibility.Visible;
            _unlockFloatBtn.Visibility = (_hudHidden && !_screenLocked) ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
            _liveBackBtn.Visibility = _isLiveChannel ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
        }
        BumpHud();
    }

    public void SyncToTarget(System.Windows.Forms.Control target, bool visible)
    {
        int w = target.ClientSize.Width;
        int h = target.ClientSize.Height;
        if (!visible || !target.Visible || w <= 0 || h <= 0)
        {
            _cursorWatchTimer.Stop();
            _lastSyncRect = System.Drawing.Rectangle.Empty;
            ClearDanmaku();
            if (IsVisible) Hide();
            return;
        }
        var pt = target.PointToScreen(System.Drawing.Point.Empty);
        var nextRect = new System.Drawing.Rectangle(pt.X, pt.Y, w, h);
        _targetScreenBounds = nextRect;
        if (IsVisible && nextRect == _lastSyncRect)
            return;
        bool sizeChanged = nextRect.Width != _lastSyncRect.Width || nextRect.Height != _lastSyncRect.Height;
        _lastSyncRect = nextRect;

        if (IsVisible)
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd != IntPtr.Zero)
            {
                SetWindowPos(hwnd, HWND_TOP, nextRect.Left, nextRect.Top, nextRect.Width, nextRect.Height, SWP_NOACTIVATE);
                if (sizeChanged)
                {
                    Dispatcher.BeginInvoke(DispatcherPriority.Render, new Action(() =>
                    {
                        RefreshProgressBars();
                        EnsureZOrderOnTop();
                        BumpHud();
                    }));
                }
                return;
            }
        }

        var source = Wpf.PresentationSource.FromVisual(this);
        double scaleX = source?.CompositionTarget?.TransformFromDevice.M11 ?? (96.0 / target.DeviceDpi);
        double scaleY = source?.CompositionTarget?.TransformFromDevice.M22 ?? (96.0 / target.DeviceDpi);
        Left = pt.X * scaleX;
        Top = pt.Y * scaleY;
        Width = w * scaleX;
        Height = h * scaleY;
        if (!IsVisible)
        {
            Show();
            BumpHud();
            Focus();
        }
        EnsureZOrderOnTop();
    }

    private void ApplyOverlayThemeLayout(bool force = false)
    {
        double rightPad = _drawerRightReserved ? 320 : 0;
        if (!force && _appliedTheme == _cinemaTheme && _appliedPure == _isPureTheme && Math.Abs(_appliedRightPad - rightPad) < 0.1)
            return;
        _appliedTheme = _cinemaTheme;
        _appliedPure = _isPureTheme;
        _appliedRightPad = rightPad;

        if (_cinemaTheme == "appletv")
        {
            _topHud.Background = WpfMedia.Brushes.Transparent;
            _topHud.Padding = new Wpf.Thickness(20, 14, 18, 10);
            var topPillBorder = CreateFrozenBrush(110, 255, 255, 255);
            var topPillBg = new WpfMedia.LinearGradientBrush { StartPoint = new Wpf.Point(0, 0), EndPoint = new Wpf.Point(1, 1) };
            topPillBg.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(128, 42, 48, 64), 0.0));
            topPillBg.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(108, 18, 22, 32), 1.0));
            topPillBg.Freeze();
            _topTitlePill.Background = topPillBg;
            _topTitlePill.BorderBrush = topPillBorder;
            _topTitlePill.BorderThickness = new Wpf.Thickness(1);
            _topTitlePill.Padding = new Wpf.Thickness(14, 5, 14, 5);
            _winBtnsPill.Background = topPillBg;
            _winBtnsPill.BorderBrush = topPillBorder;
            _winBtnsPill.CornerRadius = new Wpf.CornerRadius(18);

            _bottomHud.MaxWidth = 960;
            _bottomHud.HorizontalAlignment = Wpf.HorizontalAlignment.Stretch;
            _bottomHud.Margin = new Wpf.Thickness(24, 0, 24 + rightPad, 22);
            _bottomHud.Padding = new Wpf.Thickness(22, 15, 22, 15);
            _bottomHud.CornerRadius = new Wpf.CornerRadius(28);
            _bottomHud.BorderThickness = new Wpf.Thickness(1.2);
            var borderBrush = new WpfMedia.LinearGradientBrush
            {
                StartPoint = new Wpf.Point(0, 0),
                EndPoint = new Wpf.Point(0, 1)
            };
            borderBrush.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(135, 255, 255, 255), 0.0));
            borderBrush.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(48, 255, 255, 255), 0.55));
            borderBrush.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(88, 255, 255, 255), 1.0));
            borderBrush.Freeze();
            WpfMedia.Brush bgBrush;
            if (_isPureTheme)
            {
                var solid = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(242, 18, 20, 28));
                solid.Freeze();
                bgBrush = solid;
            }
            else
            {
                var grad = new WpfMedia.LinearGradientBrush
                {
                    StartPoint = new Wpf.Point(0, 0),
                    EndPoint = new Wpf.Point(1, 1)
                };
                grad.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(132, 46, 52, 68), 0.0));
                grad.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(108, 22, 26, 36), 0.52));
                grad.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(142, 16, 20, 30), 1.0));
                grad.Freeze();
                bgBrush = grad;
            }
            _bottomHud.BorderBrush = borderBrush;
            _bottomHud.Background = bgBrush;
            _bottomHud.Effect = null;

            _drawerBorder.Width = 316;
            _drawerBorder.Margin = new Wpf.Thickness(0, 68, 18, 122);
            _drawerBorder.CornerRadius = new Wpf.CornerRadius(24);
            _drawerBorder.BorderThickness = new Wpf.Thickness(1.2);
            var drawerBorderBrush = new WpfMedia.LinearGradientBrush { StartPoint = new Wpf.Point(0, 0), EndPoint = new Wpf.Point(0, 1) };
            drawerBorderBrush.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(128, 255, 255, 255), 0.0));
            drawerBorderBrush.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(48, 255, 255, 255), 0.55));
            drawerBorderBrush.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(88, 255, 255, 255), 1.0));
            drawerBorderBrush.Freeze();
            _drawerBorder.BorderBrush = drawerBorderBrush;
            if (_isPureTheme)
            {
                var dSolid = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(242, 16, 18, 26));
                dSolid.Freeze();
                _drawerBorder.Background = dSolid;
            }
            else
            {
                var dGrad = new WpfMedia.LinearGradientBrush
                {
                    StartPoint = new Wpf.Point(0, 0),
                    EndPoint = new Wpf.Point(1, 1)
                };
                dGrad.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(172, 36, 42, 58), 0.0));
                dGrad.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(156, 22, 26, 38), 0.5));
                dGrad.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(196, 16, 20, 30), 1.0));
                dGrad.Freeze();
                _drawerBorder.Background = dGrad;
            }
        }
        else if (_cinemaTheme == "infuse")
        {
            _bottomHud.MaxWidth = double.PositiveInfinity;
            _bottomHud.HorizontalAlignment = Wpf.HorizontalAlignment.Stretch;
            _bottomHud.Margin = new Wpf.Thickness(16, 0, 16 + rightPad, 14);
            _bottomHud.Padding = new Wpf.Thickness(18, 14, 18, 14);
            _bottomHud.CornerRadius = new Wpf.CornerRadius(14);
            _bottomHud.BorderThickness = new Wpf.Thickness(1);
            _bottomHud.BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(30, 255, 255, 255));
            _bottomHud.Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb((byte)(_isPureTheme ? 240 : 210), 13, 15, 22));
            _bottomHud.Effect = null;
        }
        else
        {
            _topHud.Background = new WpfMedia.LinearGradientBrush(
                WpfMedia.Color.FromArgb(185, 0, 0, 0),
                WpfMedia.Color.FromArgb(0, 0, 0, 0),
                90);
            _topHud.Padding = new Wpf.Thickness(18, 10, 14, 12);
            _topTitlePill.Background = WpfMedia.Brushes.Transparent;
            _topTitlePill.BorderBrush = WpfMedia.Brushes.Transparent;
            _topTitlePill.BorderThickness = new Wpf.Thickness(0);
            _topTitlePill.Padding = new Wpf.Thickness(2, 0, 2, 0);
            _winBtnsPill.Background = CreateFrozenBrush(34, 255, 255, 255);
            _winBtnsPill.BorderBrush = CreateFrozenBrush(48, 255, 255, 255);
            _winBtnsPill.CornerRadius = new Wpf.CornerRadius(_cinemaTheme == "netflix" ? 6 : 17);

            _bottomHud.MaxWidth = double.PositiveInfinity;
            _bottomHud.HorizontalAlignment = Wpf.HorizontalAlignment.Stretch;
            _bottomHud.Margin = new Wpf.Thickness(0, 0, rightPad, 0);
            _bottomHud.Padding = new Wpf.Thickness(20, 22, 20, 14);
            _bottomHud.CornerRadius = new Wpf.CornerRadius(0);
            _bottomHud.BorderThickness = new Wpf.Thickness(0);
            _bottomHud.BorderBrush = WpfMedia.Brushes.Transparent;
            _bottomHud.Background = new WpfMedia.LinearGradientBrush(
                WpfMedia.Color.FromArgb(0, 0, 0, 0),
                WpfMedia.Color.FromArgb(204, 0, 0, 0),
                90);
            _bottomHud.Effect = null;

            _drawerBorder.Width = 316;
            _drawerBorder.Margin = new Wpf.Thickness(0, 68, 18, 122);
            _drawerBorder.CornerRadius = new Wpf.CornerRadius(8);
            _drawerBorder.BorderThickness = new Wpf.Thickness(1);
            _drawerBorder.BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(44, 255, 255, 255));
            _drawerBorder.Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(242, 18, 18, 22));
        }

        foreach (var (btn, appleRadius, hoverBg) in _themedButtons)
            btn.Template = BuildRoundTemplate(ThemeRadius(appleRadius), hoverBg);
        foreach (var (btn, isClose) in _themedWinButtons)
            btn.Template = BuildWinBtnTemplate(isClose, ThemeRadius(14));
        foreach (var (bd, apR, nfR) in _themedBorders)
            bd.CornerRadius = new Wpf.CornerRadius(_cinemaTheme == "netflix" ? nfR : apR);
    }

    public void UpdateState(JsonElement p)
    {
        if (p.TryGetProperty("accentHex", out var ax) && p.TryGetProperty("accentTextHex", out var atx))
            ApplyDynamicAccent(ax.GetString(), atx.GetString());
        if (p.TryGetProperty("cinemaTheme", out var ctEl))
            _cinemaTheme = ctEl.GetString() ?? "appletv";
        if (p.TryGetProperty("isPure", out var pureEl))
            _isPureTheme = pureEl.GetBoolean();
        ApplyOverlayThemeLayout();
        if (p.TryGetProperty("title", out var t)) _titleText.Text = t.GetString() ?? "";
        if (p.TryGetProperty("lineName", out var ln))
        {
            var s = ln.GetString() ?? "";
            _lineText.Text = s;
            _lineTag.Visibility = (_isMiniPip || string.IsNullOrEmpty(s)) ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
        }
        if (p.TryGetProperty("isLive", out var lv)) _isLive = lv.GetBoolean();
        _isLiveChannel = p.TryGetProperty("isLiveChannel", out var lvc) ? lvc.GetBoolean() : _isLive;
        if (p.TryGetProperty("liveBehind", out var lb)) _liveBehind = lb.GetBoolean();
        if (!_isLiveChannel)
        {
            _liveBackBtn.Visibility = Wpf.Visibility.Collapsed;
        }
        else if (_liveBehind)
        {
            _liveBackBtn.Content = "⟳ 回到直播";
            _liveBackBtn.Background = AccentBrush;
            _liveBackBtn.Foreground = AccentTextBrush;
            _liveBackBtn.FontWeight = Wpf.FontWeights.Bold;
            _liveBackBtn.ToolTip = "点击回到实时直播";
            _liveBackBtn.Visibility = Wpf.Visibility.Visible;
        }
        else
        {
            _liveBackBtn.Content = "● 直播中";
            _liveBackBtn.Background = SecBgBrush;
            _liveBackBtn.Foreground = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromRgb(0xFB, 0x71, 0x85));
            _liveBackBtn.FontWeight = Wpf.FontWeights.SemiBold;
            _liveBackBtn.ToolTip = "点击刷新重连直播流";
            _liveBackBtn.Visibility = _isMiniPip ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
        }
        _switchSrcBtn.Visibility = Wpf.Visibility.Collapsed;
        if (p.TryGetProperty("isFullscreen", out var ifs))
        {
            bool fs = ifs.GetBoolean();
            _fullBtn.Content = MakeSvgIcon(fs ? SVG_EXIT_FULL : SVG_FULL, 15, false, TextPrimaryBrush);
            _fullBtn.ToolTip = fs ? "退出全屏 (Esc)" : "全屏 (F)";
        }
        if (p.TryGetProperty("drawerOpen", out var dr))
        {
            bool open = dr.GetBoolean();
            if (!open && _drawerOpen)
                ForceCloseDrawer();
            string dTab = p.TryGetProperty("drawerTab", out var dt) ? (dt.GetString() ?? "episodes") : "episodes";
            _drawerTab = dTab;
            _drawerRightReserved = open && _drawerExpandedMode;
            _topHud.Margin = new Wpf.Thickness(0, 0, _drawerRightReserved ? 320 : 0, 0);
            ApplyOverlayThemeLayout();
            _drawerBtn.Background = open ? AccentBrush : PillBgBrush;
            _drawerBtn.Foreground = open ? AccentTextBrush : TextPrimaryBrush;
            _switchSrcBtn.Background = WpfMedia.Brushes.Transparent;
            _switchSrcBtn.Foreground = TextPrimaryBrush;
        }
        if (p.TryGetProperty("enhancePreset", out var epEl)) _enhancePreset = epEl.GetString() ?? "raw";
        if (p.TryGetProperty("enhanceDeband", out var edEl)) _enhanceDeband = edEl.GetBoolean();
        if (p.TryGetProperty("enhanceRtxHdr", out var erhEl)) _enhanceRtxHdr = erhEl.GetBoolean();
        if (p.TryGetProperty("enhanceInterpolation", out var eiEl)) _enhanceInterpolation = eiEl.GetBoolean();
        if (p.TryGetProperty("hasNvidiaRtx", out var rtxEl)) _hasNvidiaRtx = rtxEl.GetBoolean();
        if (p.TryGetProperty("lsFound", out var lsfEl)) _lsFound = lsfEl.GetBoolean();
        if (p.TryGetProperty("lsActive", out var lsaEl)) _lsActive = lsaEl.GetBoolean();
        RefreshEnhanceButton();
        if (p.TryGetProperty("audioEnhanceMode", out var aemEl)) _audioEnhanceMode = aemEl.GetString() ?? "off";
        if (p.TryGetProperty("audioBoost", out var abEl)) _audioBoost = abEl.GetInt32();
        if (p.TryGetProperty("audioDelaySec", out var adEl)) _audioDelaySec = adEl.GetDouble();
        RefreshAudioButton();
        if (p.TryGetProperty("drawerLabel", out var dl)) _drawerBtn.Content = dl.GetString() ?? "选集";
        if (p.TryGetProperty("paused", out var pa))
        {
            bool paused = pa.GetBoolean();
            _playPauseBtn.Content = MakeSvgIcon(paused ? SVG_PLAY : SVG_PAUSE, 17, true, AccentTextBrush);
        }
        if (p.TryGetProperty("timePos", out var tp) && !_isDraggingSeek && DateTime.UtcNow >= _seekLockUntilUtc)
            _timePosSec = tp.GetDouble();
        if (p.TryGetProperty("duration", out var du))
        {
            var nextDur = du.GetDouble();
            if (nextDur > 0 || _isLive) _durationSec = nextDur;
        }
        if (p.TryGetProperty("bufferedEnd", out var be)) _bufferedEndSec = be.GetDouble();
        if (p.TryGetProperty("volume", out var vl))
        {
            double v = vl.GetDouble();
            if (!_isDraggingVol) RefreshVolumeBar(v);
            _muteBtn.Content = MakeSvgIcon(v <= 0.001 ? SVG_MUTE : SVG_VOL, 16, false, TextPrimaryBrush);
        }
        if (p.TryGetProperty("speedLabel", out var sp))
        {
            _defaultSpeedLabel = sp.GetString() ?? "1x";
            _speedBtn.Content = _defaultSpeedLabel;
        }
        if (p.TryGetProperty("aspectMode", out var am)) _aspectMode = am.GetString() ?? "fit";
        if (p.TryGetProperty("aspectOverride", out var ao)) _aspectOverride = ao.GetString() ?? "auto";
        if (p.TryGetProperty("videoZoom", out var vz)) _videoZoom = vz.GetDouble();
        if (p.TryGetProperty("aspectLabel", out var al)) _aspectBtn.Content = al.GetString() ?? "画面";
        if (p.TryGetProperty("engineId", out var ei)) _engineId = ei.GetString() ?? "mpv_hw";
        if (p.TryGetProperty("danmakuOn", out var dm))
        {
            bool on = dm.GetBoolean();
            _danmakuOn = on;
            _danmakuBtn.Background = on ? AccentBrush : PillBgBrush;
            _danmakuBtn.Foreground = on ? AccentTextBrush : TextPrimaryBrush;
        }
        if (p.TryGetProperty("danmakuFontSize", out var dfs)) _danmakuFontSize = dfs.GetInt32();
        if (p.TryGetProperty("danmakuOpacity", out var dop)) _danmakuOpacity = dop.GetInt32();
        if (p.TryGetProperty("danmakuArea", out var da)) _danmakuArea = da.GetInt32();
        if (p.TryGetProperty("danmakuSpeed", out var dsp)) _danmakuSpeed = dsp.GetDouble();
        if (p.TryGetProperty("skipIntroPrompt", out var sip))
        {
            var s = sip.GetString() ?? "";
            _skipIntroText.Text = s;
            _skipIntroCard.Visibility = string.IsNullOrEmpty(s) ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
        }
        if (p.TryGetProperty("engineLabel", out var el)) _engineBtn.Content = el.GetString() ?? "MPV 硬解";
        if (p.TryGetProperty("topMost", out var tm))
        {
            bool on = tm.GetBoolean();
            _topMostBtn.Background = on ? AccentBrush : WpfMedia.Brushes.Transparent;
            _topMostBtn.Content = MakeSvgIcon(SVG_PIP, 15, false, on ? AccentTextBrush : TextPrimaryBrush);
        }
        if (p.TryGetProperty("miniBarEnabled", out var mb))
        {
            _miniBarEnabled = mb.GetBoolean();
            _miniBarGrid.Visibility = (_hudHidden && _miniBarEnabled && !_isLive) ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
        }
        if (p.TryGetProperty("skipIntroSec", out var si)) _skipIntroSec = si.GetInt32();
        if (p.TryGetProperty("skipOutroSec", out var so)) _skipOutroSec = so.GetInt32();
        if (p.TryGetProperty("danmakuOffsetSec", out var dof)) _danmakuOffsetSec = dof.GetInt32();
        if (p.TryGetProperty("danmakuCount", out var dc)) _danmakuCount = dc.GetInt32();
        if (p.TryGetProperty("geekText", out var gt))
        {
            var s = gt.GetString() ?? "";
            _geekOn = !string.IsNullOrEmpty(s);
            _geekText.Text = s;
            _geekBorder.Visibility = _geekOn ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
        }
        if (p.TryGetProperty("nextPrompt", out var np))
        {
            var s = np.GetString() ?? "";
            _nextTitleText.Text = s;
            _nextConfirmBtn.Content = p.TryGetProperty("nextConfirmLabel", out var ncl) ? (ncl.GetString() ?? "立即播放") : "立即播放";
            _nextCancelBtn.Content = p.TryGetProperty("nextCancelLabel", out var nxl) ? (nxl.GetString() ?? "取消") : "取消";
            _nextCard.Visibility = string.IsNullOrEmpty(s) ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
        }
        if (p.TryGetProperty("streams", out var st) && st.ValueKind == JsonValueKind.Array)
        {
            _streams = new List<(int, string, bool)>();
            foreach (var item in st.EnumerateArray())
            {
                int idx = item.TryGetProperty("index", out var ip) ? ip.GetInt32() : 0;
                string name = item.TryGetProperty("name", out var np2) ? (np2.GetString() ?? "") : "";
                bool sel = item.TryGetProperty("selected", out var sp2) && sp2.GetBoolean();
                _streams.Add((idx, name, sel));
            }
            if (_streams.Count > 1)
            {
                _streamBtn.Content = _streams.FirstOrDefault(x => x.Selected).Name ?? "清晰度";
                _streamBtn.Visibility = _isMiniPip ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
            }
            else
            {
                _streamBtn.Visibility = Wpf.Visibility.Collapsed;
            }
        }
        if (p.TryGetProperty("audioTracks", out var at) && at.ValueKind == JsonValueKind.Array)
        {
            _audioTracks = new List<(string, string, bool)>();
            foreach (var item in at.EnumerateArray())
            {
                _audioTracks.Add((
                    item.TryGetProperty("id", out var idp) ? (idp.GetString() ?? "") : "",
                    item.TryGetProperty("label", out var lp) ? (lp.GetString() ?? "") : "",
                    item.TryGetProperty("selected", out var selp) && selp.GetBoolean()));
            }
        }
        if (p.TryGetProperty("subTracks", out var sbt) && sbt.ValueKind == JsonValueKind.Array)
        {
            _subTracks = new List<(string, string, bool)>();
            foreach (var item in sbt.EnumerateArray())
            {
                _subTracks.Add((
                    item.TryGetProperty("id", out var idp) ? (idp.GetString() ?? "") : "",
                    item.TryGetProperty("label", out var lp) ? (lp.GetString() ?? "") : "",
                    item.TryGetProperty("selected", out var selp) && selp.GetBoolean()));
            }
        }

        _curTimeText.Text = FmtTime(_timePosSec);
        _durTimeText.Text = _isLive && _durationSec <= 0 ? "LIVE" : FmtTime(_durationSec);
        RefreshProgressBars();
    }

    private void ApplyDynamicAccent(string? accentHex, string? accentTextHex)
    {
        try
        {
            if (!string.IsNullOrWhiteSpace(accentHex) && WpfMedia.ColorConverter.ConvertFromString(accentHex) is WpfMedia.Color c1)
                AccentBrush.Color = c1;
            if (!string.IsNullOrWhiteSpace(accentTextHex) && WpfMedia.ColorConverter.ConvertFromString(accentTextHex) is WpfMedia.Color c2)
                AccentTextBrush.Color = c2;
        }
        catch { }
    }

    private WpfControls.Border MakeMiniToggle(bool isOn)
    {
        var knob = new WpfControls.Border
        {
            Width = 14,
            Height = 14,
            CornerRadius = new Wpf.CornerRadius(7),
            Background = isOn ? AccentTextBrush : TextPrimaryBrush,
            HorizontalAlignment = isOn ? Wpf.HorizontalAlignment.Right : Wpf.HorizontalAlignment.Left,
            VerticalAlignment = Wpf.VerticalAlignment.Center
        };
        return new WpfControls.Border
        {
            Width = 34,
            Height = 18,
            CornerRadius = new Wpf.CornerRadius(9),
            Padding = new Wpf.Thickness(2),
            Background = isOn ? AccentBrush : new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(52, 255, 255, 255)),
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Child = knob
        };
    }

    private static WpfMedia.Brush CreatePopupGlassBg()
    {
        var g = new WpfMedia.LinearGradientBrush
        {
            StartPoint = new Wpf.Point(0, 0),
            EndPoint = new Wpf.Point(1, 1)
        };
        g.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(204, 34, 40, 56), 0.0));
        g.GradientStops.Add(new WpfMedia.GradientStop(WpfMedia.Color.FromArgb(218, 16, 19, 28), 1.0));
        g.Freeze();
        return g;
    }

    private static readonly WpfMedia.Brush PopupGlassBgBrush = CreatePopupGlassBg();
    private static readonly WpfMedia.Brush PopupGlassBorderBrush = CreateFrozenBrush(92, 255, 255, 255);

    private WpfControls.Border WrapPopupCard(Wpf.UIElement content, double radius, double padding)
    {
        var tg = new WpfMedia.TransformGroup();
        tg.Children.Add(new WpfMedia.ScaleTransform(1, 1));
        tg.Children.Add(new WpfMedia.TranslateTransform(0, 0));
        double appleRadius = Math.Max(radius, 16);
        var card = RegisterThemedBorder(new WpfControls.Border
        {
            Margin = new Wpf.Thickness(10),
            RenderTransformOrigin = new Wpf.Point(0.5, 1.0),
            RenderTransform = tg,
            Background = PopupGlassBgBrush,
            BorderBrush = PopupGlassBorderBrush,
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(_cinemaTheme == "netflix" ? 8 : appleRadius),
            Padding = new Wpf.Thickness(padding),
            Effect = new WpfMedia.Effects.DropShadowEffect
            {
                BlurRadius = 24,
                ShadowDepth = 8,
                Opacity = 0.58,
                Color = WpfMedia.Colors.Black
            },
            Child = content
        }, appleRadius, 8);
        card.PreviewMouseUp += (_, e) =>
        {
            if (e.ChangedButton == WpfInput.MouseButton.XButton1)
            {
                CloseAllPopups();
                e.Handled = true;
            }
        };
        return card;
    }

    private void WirePopupSpringOpen(WpfPrimitives.Popup popup, bool fromTop)
    {
        popup.Opened += (_, _) =>
        {
            if (popup.Child is not WpfControls.Border card) return;
            card.RenderTransformOrigin = new Wpf.Point(0.5, fromTop ? 0.0 : 1.0);
            if (card.RenderTransform is not WpfMedia.TransformGroup tg || tg.Children.Count < 2) return;
            if (tg.Children[0] is not WpfMedia.ScaleTransform st || tg.Children[1] is not WpfMedia.TranslateTransform tt) return;

            bool useSpring = _cinemaTheme == "appletv" && !_isPureTheme;
            card.Opacity = 0;
            st.ScaleX = useSpring ? 0.90 : 0.96;
            st.ScaleY = useSpring ? 0.90 : 0.96;
            tt.Y = fromTop ? (useSpring ? -10 : -5) : (useSpring ? 10 : 5);

            var opEase = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut };
            var scaleEase = useSpring
                ? (WpfAnim.IEasingFunction)new WpfAnim.BackEase { Amplitude = 0.35, EasingMode = WpfAnim.EasingMode.EaseOut }
                : opEase;
            int scaleMs = useSpring ? 280 : 170;

            card.BeginAnimation(Wpf.UIElement.OpacityProperty, new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(useSpring ? 180 : 140)) { EasingFunction = opEase });
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(scaleMs)) { EasingFunction = scaleEase });
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(scaleMs)) { EasingFunction = scaleEase });
            tt.BeginAnimation(WpfMedia.TranslateTransform.YProperty, new WpfAnim.DoubleAnimation(0.0, TimeSpan.FromMilliseconds(useSpring ? 260 : 170)) { EasingFunction = opEase });
        };
    }

    private void RefreshEnhanceButton()
    {
        bool anyOn = _lsActive || _enhancePreset != "raw" || _enhanceDeband || _enhanceRtxHdr || _enhanceInterpolation;
        string lbl = _lsActive
            ? "小黄鸭"
            : _enhancePreset switch
            {
                "anime_balanced" => "动漫",
                "anime_ultra" => "动漫+",
                "cinema_clear" => "影视",
                "rtx_vsr" => "RTX",
                _ => _enhanceInterpolation ? "补帧" : (_enhanceDeband ? "去色带" : "画质")
            };
        _enhanceBtn.Content = lbl;
        _enhanceBtn.Background = anyOn ? AccentBrush : WpfMedia.Brushes.Transparent;
        _enhanceBtn.Foreground = anyOn ? AccentTextBrush : TextPrimaryBrush;
    }

    private void RefreshAudioButton()
    {
        bool anyOn = _audioEnhanceMode != "off" || _audioBoost > 100;
        string modeLabel = _audioEnhanceMode switch
        {
            "loud" => "响度",
            "voice" => "人声",
            "bass" => "低音",
            _ => ""
        };
        string lbl = !string.IsNullOrEmpty(modeLabel)
            ? (_audioBoost > 100 ? $"{modeLabel}·{_audioBoost}%" : modeLabel)
            : (_audioBoost > 100 ? $"{_audioBoost}%" : "音效");
        _audioBtn.Content = lbl;
        _audioBtn.Background = anyOn ? AccentBrush : PillBgBrush;
        _audioBtn.Foreground = anyOn ? AccentTextBrush : TextPrimaryBrush;
    }

    public void ForceCloseDrawer()
    {
        _drawerOpen = false;
        _drawerExpandedMode = false;
        _epgAutoScrolled = false;
        _drawerBorder.BeginAnimation(Wpf.UIElement.OpacityProperty, null);
        _drawerTrans.BeginAnimation(WpfMedia.TranslateTransform.XProperty, null);
        _drawerScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, null);
        _drawerScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, null);
        _drawerBorder.Opacity = 0;
        _drawerTrans.X = 340;
        _drawerScale.ScaleX = 0.96;
        _drawerScale.ScaleY = 0.96;
        _drawerBorder.Visibility = Wpf.Visibility.Collapsed;
        _drawerBtn.Background = PillBgBrush;
        _drawerBtn.Foreground = TextPrimaryBrush;
        _switchSrcBtn.Background = PillBgBrush;
        _switchSrcBtn.Foreground = TextPrimaryBrush;
    }

    public void ResetSessionUi()
    {
        _mpvEpRangeIdx = -1;
        _mpvEpTotal = 0;
        ForceCloseDrawer();
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
        _enhancePopup.IsOpen = false;
        _aspectPopup.IsOpen = false;
        _danmakuPopup.IsOpen = false;
        _audioPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        _osdTimer.Stop();
        _unlockTimer.Stop();
        _rightHoldTimer.Stop();
        _leftHoldTimer.Stop();
        _leftRepeatTimer.Stop();
        _rightBoostActive = false;
        _leftHoldActive = false;
        _osdBorder.Visibility = Wpf.Visibility.Collapsed;
        _boostBadge.Visibility = Wpf.Visibility.Collapsed;
        _nextCard.Visibility = Wpf.Visibility.Collapsed;
        _nextConfirmBtn.Content = "立即播放";
        _nextCancelBtn.Content = "取消";
        _skipIntroCard.Visibility = Wpf.Visibility.Collapsed;
        _epgExpandedInited = false;
        _epgAutoScrolled = false;
        _expandedEpgDates.Clear();
        _drawerScrollOffsets.Clear();
        if (_screenLocked)
        {
            _screenLocked = false;
            _unlockFloatBtn.Content = MakeSvgIcon(SVG_UNLOCK, 17, false, TextPrimaryBrush);
            _unlockFloatBtn.Opacity = 0.85;
            _unlockFloatBtn.ToolTip = "锁屏防误触 (L)";
        }
        SetHudHidden(false);
    }

    public void RerenderLastDrawer()
    {
        if (string.IsNullOrEmpty(_lastDrawerJson)) return;
        try
        {
            using var doc = JsonDocument.Parse(_lastDrawerJson);
            UpdateDrawer(doc.RootElement, _drawerExpandedMode, true);
        }
        catch { }
    }

    public void UpdateDrawer(JsonElement p, bool expandedMode = false, bool force = false)
    {
        string rawJson = p.GetRawText();
        bool wasOpen = _drawerOpen;
        bool open = p.TryGetProperty("open", out var op) && op.GetBoolean();
        if (!force && rawJson == _lastDrawerJson && wasOpen == open)
            return;

        _lastDrawerJson = rawJson;
        _drawerOpen = open;
        _drawerExpandedMode = false;

        _drawerBorder.Effect = null;
        _topHud.Margin = new Wpf.Thickness(0);
        ApplyOverlayThemeLayout(force: true);

        _winBtnsPanel.Visibility = Wpf.Visibility.Visible;

        bool useSpringDrawer = _cinemaTheme == "appletv" && !_isPureTheme;
        WpfAnim.IEasingFunction drawerEase = useSpringDrawer
            ? new WpfMedia.Animation.ExponentialEase { Exponent = 5, EasingMode = WpfMedia.Animation.EasingMode.EaseOut }
            : new WpfMedia.Animation.CubicEase { EasingMode = WpfMedia.Animation.EasingMode.EaseOut };
        WpfAnim.IEasingFunction hideEase = useSpringDrawer
            ? new WpfMedia.Animation.ExponentialEase { Exponent = 4, EasingMode = WpfMedia.Animation.EasingMode.EaseOut }
            : new WpfMedia.Animation.CubicEase { EasingMode = WpfMedia.Animation.EasingMode.EaseOut };
        if (!open)
        {
            if (!string.IsNullOrEmpty(_lastRenderedDrawerTab))
                _drawerScrollOffsets[_lastRenderedDrawerTab] = _drawerScroll.VerticalOffset;
            _epgAutoScrolled = false;
            _drawerBtn.Background = WpfMedia.Brushes.Transparent;
            _drawerBtn.Foreground = TextPrimaryBrush;
            _switchSrcBtn.Background = WpfMedia.Brushes.Transparent;
            _switchSrcBtn.Foreground = TextPrimaryBrush;
            if (wasOpen)
            {
                var hideDur = TimeSpan.FromMilliseconds(useSpringDrawer ? 280 : 180);
                var hideOp = new WpfMedia.Animation.DoubleAnimation(0, hideDur) { EasingFunction = hideEase };
                hideOp.Completed += (_, _) => { if (!_drawerOpen) _drawerBorder.Visibility = Wpf.Visibility.Collapsed; };
                _drawerBorder.BeginAnimation(Wpf.UIElement.OpacityProperty, hideOp);
                _drawerTrans.BeginAnimation(WpfMedia.TranslateTransform.XProperty, new WpfMedia.Animation.DoubleAnimation(340, hideDur) { EasingFunction = hideEase });
                _drawerScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfMedia.Animation.DoubleAnimation(useSpringDrawer ? 0.96 : 1.0, hideDur) { EasingFunction = hideEase });
                _drawerScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfMedia.Animation.DoubleAnimation(useSpringDrawer ? 0.96 : 1.0, hideDur) { EasingFunction = hideEase });
            }
            else
            {
                _drawerBorder.Visibility = Wpf.Visibility.Collapsed;
            }
            return;
        }

        CloseAllPopups();
        _drawerBorder.Visibility = Wpf.Visibility.Visible;
        if (!wasOpen)
        {
            _drawerTrans.X = 340;
            _drawerScale.ScaleX = useSpringDrawer ? 0.96 : 1.0;
            _drawerScale.ScaleY = useSpringDrawer ? 0.96 : 1.0;
            _drawerBorder.Opacity = 0;
            var showDur = TimeSpan.FromMilliseconds(useSpringDrawer ? 420 : 210);
            _drawerTrans.BeginAnimation(WpfMedia.TranslateTransform.XProperty, new WpfMedia.Animation.DoubleAnimation(0, showDur) { EasingFunction = drawerEase });
            _drawerScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfMedia.Animation.DoubleAnimation(1.0, showDur) { EasingFunction = drawerEase });
            _drawerScale.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfMedia.Animation.DoubleAnimation(1.0, showDur) { EasingFunction = drawerEase });
            _drawerBorder.BeginAnimation(Wpf.UIElement.OpacityProperty, new WpfMedia.Animation.DoubleAnimation(1, showDur) { EasingFunction = drawerEase });
        }

        _drawerIsLive = p.TryGetProperty("isLive", out var lv) && lv.GetBoolean();
        _drawerTab = p.TryGetProperty("tab", out var tb) ? (tb.GetString() ?? (_drawerIsLive ? "epg" : "episodes")) : "episodes";
        bool isSecondTab = _drawerIsLive ? (_drawerTab == "channels") : (_drawerTab == "sources");

        if (!string.IsNullOrEmpty(_lastRenderedDrawerTab) && _lastRenderedDrawerTab != _drawerTab)
            _drawerScrollOffsets[_lastRenderedDrawerTab] = _drawerScroll.VerticalOffset;

        _drawerTabEpBtn.Content = _drawerIsLive ? "节目单" : "选集";
        _drawerTabEpBtn.Background = !isSecondTab ? AccentBrush : WpfMedia.Brushes.Transparent;
        _drawerTabEpBtn.Foreground = !isSecondTab ? AccentTextBrush : TextPrimaryBrush;
        _drawerTabSrcBtn.Content = _drawerIsLive ? "频道" : "换源";
        _drawerTabSrcBtn.Visibility = Wpf.Visibility.Visible;
        _drawerTabSrcBtn.Background = isSecondTab ? AccentBrush : WpfMedia.Brushes.Transparent;
        _drawerTabSrcBtn.Foreground = isSecondTab ? AccentTextBrush : TextPrimaryBrush;

        _drawerBtn.Background = AccentBrush;
        _drawerBtn.Foreground = AccentTextBrush;
        _switchSrcBtn.Background = PillBgBrush;
        _switchSrcBtn.Foreground = TextPrimaryBrush;

        _restoringDrawerScroll = true;
        _lastRenderedDrawerTab = _drawerTab;
        _drawerContent.Children.Clear();

        bool epgAutoScrollPending = RenderDrawerBody(p, isSecondTab);
        var contentEase = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut };
        _drawerContent.Opacity = 0;
        _drawerContentTrans.Y = 8;
        _drawerContent.BeginAnimation(Wpf.UIElement.OpacityProperty, new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(180)) { EasingFunction = contentEase });
        _drawerContentTrans.BeginAnimation(WpfMedia.TranslateTransform.YProperty, new WpfAnim.DoubleAnimation(0.0, TimeSpan.FromMilliseconds(180)) { EasingFunction = contentEase });
        if (!epgAutoScrollPending)
        {
            string restoreKey = _drawerTab;
            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() =>
            {
                try
                {
                    var targetOff = _drawerScrollOffsets.TryGetValue(restoreKey, out var saved) ? saved : 0;
                    _drawerScroll.ScrollToVerticalOffset(targetOff);
                }
                catch { }
                finally { _restoringDrawerScroll = false; }
            }));
        }
    }

    private bool RenderDrawerBody(JsonElement p, bool isSecondTab)
    {

        if (!_drawerIsLive && isSecondTab)
        {
            string cTitle = p.TryGetProperty("canonicalTitle", out var ct) ? (ct.GetString() ?? "") : "";
            int total = p.TryGetProperty("crossSources", out var csArr) && csArr.ValueKind == JsonValueKind.Array ? csArr.GetArrayLength() : 0;
            bool searching = p.TryGetProperty("crossSearching", out var csc) && csc.GetBoolean();
            string status = p.TryGetProperty("crossStatus", out var cst) ? (cst.GetString() ?? "") : "";
            int switchingIdx = p.TryGetProperty("switchingSourceIdx", out var swi) ? swi.GetInt32() : -1;

            _drawerSubTitle.Text = !string.IsNullOrEmpty(cTitle) ? $"匹配「{cTitle}」· {total} 条" : status;
            _drawerSubActionBtn.Content = searching ? "搜索中..." : "刷新";
            _drawerSubActionBtn.Visibility = Wpf.Visibility.Visible;
            _drawerSubActionName = "refreshSwitchSource";

            if (!string.IsNullOrEmpty(status) && (searching || total == 0))
            {
                _drawerContent.Children.Add(new WpfControls.TextBlock
                {
                    Text = status,
                    Foreground = TextMutedBrush,
                    FontSize = 12.5,
                    TextWrapping = Wpf.TextWrapping.Wrap,
                    Margin = new Wpf.Thickness(2, 6, 2, 10)
                });
            }

            if (p.TryGetProperty("crossSources", out var listEl) && listEl.ValueKind == JsonValueKind.Array)
            {
                int idx = 0;
                foreach (var it in listEl.EnumerateArray())
                {
                    int curIdx = idx++;
                    string sName = it.TryGetProperty("sourceName", out var sn) ? (sn.GetString() ?? "") : "";
                    string sub = it.TryGetProperty("sub", out var sb) ? (sb.GetString() ?? "") : "";
                    int ms = it.TryGetProperty("latencyMs", out var lm) ? lm.GetInt32() : 0;
                    bool isCur = it.TryGetProperty("isCurrent", out var ic) && ic.GetBoolean();
                    bool isSwitching = curIdx == switchingIdx;

                    var latBrush = ms <= 0 ? TextMutedBrush
                        : ms < 800 ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromRgb(0x4A, 0xDE, 0x80))
                        : ms < 1800 ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromRgb(0xFB, 0xBF, 0x24))
                        : new WpfMedia.SolidColorBrush(WpfMedia.Color.FromRgb(0xF8, 0x71, 0x71));

                    var cardGrid = new WpfControls.Grid();
                    cardGrid.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = new Wpf.GridLength(3) });
                    cardGrid.ColumnDefinitions.Add(new WpfControls.ColumnDefinition { Width = new Wpf.GridLength(1, Wpf.GridUnitType.Star) });

                    var stripe = new WpfControls.Border
                    {
                        Background = ms > 0 ? latBrush : (isCur ? AccentBrush : new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(60, 255, 255, 255))),
                        CornerRadius = new Wpf.CornerRadius(2),
                        Margin = new Wpf.Thickness(0, 2, 0, 2)
                    };
                    WpfControls.Grid.SetColumn(stripe, 0);
                    cardGrid.Children.Add(stripe);

                    var body = new WpfControls.StackPanel { Margin = new Wpf.Thickness(10, 0, 0, 0) };
                    var topRow = new WpfControls.DockPanel { LastChildFill = true };
                    var msTb = new WpfControls.TextBlock
                    {
                        Text = isSwitching ? "切换中..." : (isCur ? "当前播放" : (ms > 0 ? $"{ms}ms" : "")),
                        Foreground = isCur ? AccentBrush : latBrush,
                        FontSize = 11.5,
                        FontWeight = Wpf.FontWeights.SemiBold,
                        VerticalAlignment = Wpf.VerticalAlignment.Center
                    };
                    WpfControls.DockPanel.SetDock(msTb, WpfControls.Dock.Right);
                    topRow.Children.Add(msTb);
                    topRow.Children.Add(new WpfControls.TextBlock
                    {
                        Text = sName,
                        Foreground = isCur ? AccentBrush : TextPrimaryBrush,
                        FontSize = 13,
                        FontWeight = Wpf.FontWeights.SemiBold,
                        TextTrimming = Wpf.TextTrimming.CharacterEllipsis
                    });
                    body.Children.Add(topRow);
                    if (!string.IsNullOrEmpty(sub))
                    {
                        body.Children.Add(new WpfControls.TextBlock
                        {
                            Text = sub,
                            Foreground = TextMutedBrush,
                            FontSize = 11.5,
                            Margin = new Wpf.Thickness(0, 3, 0, 0),
                            TextTrimming = Wpf.TextTrimming.CharacterEllipsis
                        });
                    }
                    WpfControls.Grid.SetColumn(body, 1);
                    cardGrid.Children.Add(body);

                    var cardBtn = AttachSpringButtonAnim(new WpfControls.Button
                    {
                        Content = cardGrid,
                        Padding = new Wpf.Thickness(10, 9, 10, 9),
                        Margin = new Wpf.Thickness(0, 0, 0, 7),
                        HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                        Background = isCur ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(30, AccentBrush.Color.R, AccentBrush.Color.G, AccentBrush.Color.B)) : SecBgBrush,
                        BorderBrush = isCur ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(110, AccentBrush.Color.R, AccentBrush.Color.G, AccentBrush.Color.B)) : WpfMedia.Brushes.Transparent,
                        BorderThickness = new Wpf.Thickness(isCur ? 1 : 0),
                        FocusVisualStyle = null,
                        Cursor = WpfInput.Cursors.Hand,
                        Template = BuildRoundTemplate(ThemeRadius(10), PillHoverBrush)
                    }, 1.025);
                    cardBtn.Click += (_, _) => _onAction("pickSwitchSource", curIdx);
                    _drawerContent.Children.Add(cardBtn);
                }
            }
            return false;
        }

        if (_drawerIsLive && isSecondTab)
        {
            int chCount = p.TryGetProperty("liveChannels", out var chArr) && chArr.ValueKind == JsonValueKind.Array ? chArr.GetArrayLength() : 0;
            _drawerSubTitle.Text = $"电视频道 ({chCount})";
            _drawerSubActionBtn.Content = _channelCardMode ? "列表视图" : "卡片视图";
            _drawerSubActionBtn.Visibility = chCount > 0 ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
            _drawerSubActionName = "toggleChannelView";

            if (chCount > 0)
            {
                WpfControls.Panel container = _channelCardMode
                    ? new WpfPrimitives.UniformGrid { Columns = 2 }
                    : new WpfControls.StackPanel();
                foreach (var ch in chArr.EnumerateArray())
                {
                    int idx = ch.TryGetProperty("index", out var ip) ? ip.GetInt32() : 0;
                    string chTitle = ch.TryGetProperty("title", out var tp) ? (tp.GetString() ?? "") : "";
                    bool isCur = ch.TryGetProperty("isCurrent", out var icp) && icp.GetBoolean();
                    Wpf.UIElement btnContent;
                    if (_channelCardMode)
                    {
                        var st = new WpfControls.StackPanel();
                        var dotRow = new WpfControls.StackPanel { Orientation = WpfControls.Orientation.Horizontal };
                        dotRow.Children.Add(new WpfControls.Border
                        {
                            Width = 6,
                            Height = 6,
                            CornerRadius = new Wpf.CornerRadius(3),
                            Background = isCur ? AccentTextBrush : AccentBrush,
                            VerticalAlignment = Wpf.VerticalAlignment.Center,
                            Margin = new Wpf.Thickness(0, 0, 6, 0)
                        });
                        dotRow.Children.Add(new WpfControls.TextBlock
                        {
                            Text = isCur ? "直播中" : "频道",
                            Foreground = isCur ? AccentTextBrush : TextMutedBrush,
                            FontSize = 10.5
                        });
                        st.Children.Add(dotRow);
                        st.Children.Add(new WpfControls.TextBlock
                        {
                            Text = chTitle,
                            Foreground = isCur ? AccentTextBrush : TextPrimaryBrush,
                            FontSize = 12.5,
                            FontWeight = isCur ? Wpf.FontWeights.Bold : Wpf.FontWeights.Normal,
                            TextTrimming = Wpf.TextTrimming.CharacterEllipsis,
                            Margin = new Wpf.Thickness(0, 4, 0, 0)
                        });
                        btnContent = st;
                    }
                    else
                    {
                        var rowDock = new WpfControls.DockPanel { LastChildFill = true };
                        if (isCur)
                        {
                            var curBadge = new WpfControls.TextBlock
                            {
                                Text = "播放中",
                                Foreground = AccentTextBrush,
                                FontSize = 11,
                                FontWeight = Wpf.FontWeights.Bold,
                                VerticalAlignment = Wpf.VerticalAlignment.Center
                            };
                            WpfControls.DockPanel.SetDock(curBadge, WpfControls.Dock.Right);
                            rowDock.Children.Add(curBadge);
                        }
                        rowDock.Children.Add(new WpfControls.TextBlock
                        {
                            Text = chTitle,
                            Foreground = isCur ? AccentTextBrush : TextPrimaryBrush,
                            FontSize = 13,
                            FontWeight = isCur ? Wpf.FontWeights.Bold : Wpf.FontWeights.Normal,
                            TextTrimming = Wpf.TextTrimming.CharacterEllipsis
                        });
                        btnContent = rowDock;
                    }
                    var chBtn = AttachSpringButtonAnim(new WpfControls.Button
                    {
                        Content = btnContent,
                        Padding = _channelCardMode ? new Wpf.Thickness(10, 9, 10, 9) : new Wpf.Thickness(12, 9, 12, 9),
                        Margin = _channelCardMode ? new Wpf.Thickness(3) : new Wpf.Thickness(0, 0, 0, 5),
                        HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                        Background = isCur ? AccentBrush : SecBgBrush,
                        BorderThickness = new Wpf.Thickness(0),
                        FocusVisualStyle = null,
                        Cursor = WpfInput.Cursors.Hand,
                        Template = BuildRoundTemplate(ThemeRadius(10), isCur ? AccentBrush : PillHoverBrush)
                    }, 1.03);
                    int pickIdx = idx;
                    chBtn.Click += (_, _) => _onAction("pickLiveChannel", pickIdx);
                    container.Children.Add(chBtn);
                }
                _drawerContent.Children.Add(container);
            }
            else
            {
                _drawerContent.Children.Add(new WpfControls.TextBlock
                {
                    Text = "暂无更多频道，请从发现页进入",
                    Foreground = TextMutedBrush,
                    FontSize = 12.5,
                    Margin = new Wpf.Thickness(4, 12, 4, 4)
                });
            }
            return false;
        }

        if (_drawerIsLive)
        {
            bool inCatchup = p.TryGetProperty("inCatchup", out var icu) && icu.GetBoolean();
            _drawerSubTitle.Text = inCatchup ? "节目单 · 回看中" : "频道节目单";
            _drawerSubActionBtn.Content = "返回直播";
            _drawerSubActionBtn.Visibility = inCatchup ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
            _drawerSubActionName = inCatchup ? "pickEpg" : "";

            if (p.TryGetProperty("epgGroups", out var epgArr) && epgArr.ValueKind == JsonValueKind.Array && epgArr.GetArrayLength() > 0)
            {
                if (!_epgExpandedInited)
                {
                    foreach (var grp in epgArr.EnumerateArray())
                    {
                        string dKey = grp.TryGetProperty("dateKey", out var dkp) ? (dkp.GetString() ?? "") : "";
                        bool isToday = grp.TryGetProperty("isToday", out var itp) && itp.GetBoolean();
                        if (isToday && !string.IsNullOrEmpty(dKey)) _expandedEpgDates.Add(dKey);
                    }
                    if (_expandedEpgDates.Count == 0)
                    {
                        var first = epgArr.EnumerateArray().FirstOrDefault();
                        if (first.ValueKind == JsonValueKind.Object)
                        {
                            string dKey = first.TryGetProperty("dateKey", out var dkp) ? (dkp.GetString() ?? "") : "";
                            if (!string.IsNullOrEmpty(dKey)) _expandedEpgDates.Add(dKey);
                        }
                    }
                    _epgExpandedInited = true;
                }

                foreach (var grp in epgArr.EnumerateArray())
                {
                    string dateLbl = grp.TryGetProperty("date", out var dl) ? (dl.GetString() ?? "") : "";
                    string dateKey = grp.TryGetProperty("dateKey", out var dk) ? (dk.GetString() ?? dateLbl) : dateLbl;
                    bool isExp = _expandedEpgDates.Contains(dateKey);
                    int itemCount = grp.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array ? itemsEl.GetArrayLength() : 0;

                    var headerDock = new WpfControls.DockPanel { LastChildFill = true };
                    var arrowTb = new WpfControls.TextBlock
                    {
                        Text = isExp ? "▾" : "▸",
                        Foreground = TextMutedBrush,
                        FontSize = 12,
                        VerticalAlignment = Wpf.VerticalAlignment.Center
                    };
                    WpfControls.DockPanel.SetDock(arrowTb, WpfControls.Dock.Right);
                    headerDock.Children.Add(arrowTb);
                    headerDock.Children.Add(new WpfControls.TextBlock
                    {
                        Text = $"{dateLbl} ({itemCount})",
                        Foreground = isExp ? AccentBrush : TextPrimaryBrush,
                        FontSize = 12.5,
                        FontWeight = Wpf.FontWeights.SemiBold,
                        VerticalAlignment = Wpf.VerticalAlignment.Center
                    });
                    var dateBtn = AttachSpringButtonAnim(new WpfControls.Button
                    {
                        Content = headerDock,
                        Padding = new Wpf.Thickness(10, 8, 10, 8),
                        Margin = new Wpf.Thickness(0, 4, 0, 5),
                        HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                        Background = isExp ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(24, AccentBrush.Color.R, AccentBrush.Color.G, AccentBrush.Color.B)) : SecBgBrush,
                        BorderThickness = new Wpf.Thickness(0),
                        FocusVisualStyle = null,
                        Cursor = WpfInput.Cursors.Hand,
                        Template = BuildRoundTemplate(ThemeRadius(9), PillHoverBrush)
                    }, 1.02);
                    string toggleKey = dateKey;
                    dateBtn.Click += (_, _) =>
                    {
                        if (_expandedEpgDates.Contains(toggleKey)) _expandedEpgDates.Remove(toggleKey);
                        else _expandedEpgDates.Add(toggleKey);
                        RerenderLastDrawer();
                    };
                    _drawerContent.Children.Add(dateBtn);

                    if (isExp && itemsEl.ValueKind == JsonValueKind.Array)
                    {
                        Wpf.FrameworkElement? liveNowElement = null;
                        foreach (var prog in itemsEl.EnumerateArray())
                        {
                            string pTime = prog.TryGetProperty("time", out var pt) ? (pt.GetString() ?? "") : "";
                            string pTitle = prog.TryGetProperty("title", out var ptt) ? (ptt.GetString() ?? "") : "";
                            string pState = prog.TryGetProperty("state", out var ps) ? (ps.GetString() ?? "") : "";
                            string pCatchup = prog.TryGetProperty("catchupKey", out var pc) ? (pc.GetString() ?? "") : "";
                            bool isLiveNow = pState == "直播中";
                            bool canCatchup = !string.IsNullOrEmpty(pCatchup);

                            var rowDock = new WpfControls.DockPanel { LastChildFill = true };
                            if (isLiveNow || canCatchup)
                            {
                                var badge = new WpfControls.Border
                                {
                                    Background = isLiveNow
                                        ? AccentBrush
                                        : new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(24, 255, 255, 255)),
                                    CornerRadius = new Wpf.CornerRadius(10),
                                    Padding = new Wpf.Thickness(8, 2, 8, 2),
                                    Margin = new Wpf.Thickness(8, 0, 0, 0),
                                    VerticalAlignment = Wpf.VerticalAlignment.Center,
                                    Child = new WpfControls.TextBlock
                                    {
                                        Text = isLiveNow ? "● 直播中" : "回看",
                                        Foreground = isLiveNow ? AccentTextBrush : TextMutedBrush,
                                        FontSize = 10.5,
                                        FontWeight = isLiveNow ? Wpf.FontWeights.Bold : Wpf.FontWeights.Normal
                                    }
                                };
                                WpfControls.DockPanel.SetDock(badge, WpfControls.Dock.Right);
                                rowDock.Children.Add(badge);
                            }

                            var tmTb = new WpfControls.TextBlock
                            {
                                Text = pTime,
                                Foreground = isLiveNow ? AccentBrush : TextMutedBrush,
                                FontSize = 12,
                                VerticalAlignment = Wpf.VerticalAlignment.Center,
                                Margin = new Wpf.Thickness(0, 0, 10, 0),
                                MinWidth = 38
                            };
                            WpfControls.DockPanel.SetDock(tmTb, WpfControls.Dock.Left);
                            rowDock.Children.Add(tmTb);
                            rowDock.Children.Add(new WpfControls.TextBlock
                            {
                                Text = pTitle,
                                Foreground = isLiveNow ? TextPrimaryBrush : new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(220, 242, 244, 248)),
                                FontSize = 12.5,
                                FontWeight = isLiveNow ? Wpf.FontWeights.SemiBold : Wpf.FontWeights.Normal,
                                VerticalAlignment = Wpf.VerticalAlignment.Center,
                                TextTrimming = Wpf.TextTrimming.CharacterEllipsis
                            });

                            var rowBtn = new WpfControls.Button
                            {
                                Content = rowDock,
                                Padding = new Wpf.Thickness(10, 10, 10, 10),
                                Margin = isLiveNow ? new Wpf.Thickness(0, 4, 0, 4) : new Wpf.Thickness(0),
                                HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                                Background = isLiveNow
                                    ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(30, AccentBrush.Color.R, AccentBrush.Color.G, AccentBrush.Color.B))
                                    : WpfMedia.Brushes.Transparent,
                                BorderBrush = isLiveNow
                                    ? new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(95, AccentBrush.Color.R, AccentBrush.Color.G, AccentBrush.Color.B))
                                    : new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(14, 255, 255, 255)),
                                BorderThickness = isLiveNow ? new Wpf.Thickness(1) : new Wpf.Thickness(0, 0, 0, 1),
                                FocusVisualStyle = null,
                                Cursor = canCatchup ? WpfInput.Cursors.Hand : WpfInput.Cursors.Arrow,
                                Template = BuildRoundTemplate(ThemeRadius(isLiveNow ? 10 : 6), canCatchup ? PillHoverBrush : WpfMedia.Brushes.Transparent)
                            };
                            if (canCatchup)
                            {
                                AttachSpringButtonAnim(rowBtn, 1.02);
                                string key = pCatchup;
                                rowBtn.Click += (_, _) => _onAction("pickEpg", key);
                            }
                            if (isLiveNow) liveNowElement = rowBtn;
                            _drawerContent.Children.Add(rowBtn);
                        }
                        if (liveNowElement != null && !_epgAutoScrolled && !_drawerScrollOffsets.ContainsKey("epg"))
                        {
                            _epgAutoScrolled = true;
                            var targetEl = liveNowElement;
                            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() =>
                            {
                                try
                                {
                                    var pos = targetEl.TransformToAncestor(_drawerContent).Transform(new Wpf.Point(0, 0));
                                    _drawerScroll.ScrollToVerticalOffset(Math.Max(0, pos.Y - 110));
                                }
                                catch { }
                                finally { _restoringDrawerScroll = false; }
                            }));
                            return true;
                        }
                    }
                }
            }
            else
            {
                _drawerContent.Children.Add(new WpfControls.TextBlock
                {
                    Text = "当前频道暂无可用节目单",
                    Foreground = TextMutedBrush,
                    FontSize = 12.5,
                    Margin = new Wpf.Thickness(4, 12, 4, 4)
                });
            }
            return false;
        }

        // Episodes & Lines tab
        int lineCount = p.TryGetProperty("lines", out var linesEl) && linesEl.ValueKind == JsonValueKind.Array ? linesEl.GetArrayLength() : 0;
        int curLineIdx = p.TryGetProperty("lineIndex", out var liEl) ? liEl.GetInt32() : 0;
        int switchingLine = p.TryGetProperty("switchingLineIdx", out var sliEl) ? sliEl.GetInt32() : -1;
        _drawerSubTitle.Text = $"线路 ({lineCount})";
        _drawerSubActionBtn.Content = "测速选最快";
        _drawerSubActionBtn.Visibility = lineCount > 1 ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
        _drawerSubActionName = "speedTestLines";

        if (lineCount > 0)
        {
            var lineWrap = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 0, 0, 12) };
            int lIdx = 0;
            foreach (var ln in linesEl.EnumerateArray())
            {
                int idx = lIdx++;
                string lName = ln.TryGetProperty("name", out var lnp) ? (lnp.GetString() ?? $"线路 {idx + 1}") : $"线路 {idx + 1}";
                string lStatus = ln.TryGetProperty("statusText", out var lst) ? (lst.GetString() ?? "") : "";
                bool isCur = idx == curLineIdx;
                bool isSw = idx == switchingLine;
                string label = isSw ? $"{lName} · 切换中" : (!string.IsNullOrEmpty(lStatus) ? $"{lName} · {lStatus}" : lName);

                var btn = AttachSpringButtonAnim(new WpfControls.Button
                {
                    Content = label,
                    Height = 28,
                    Padding = new Wpf.Thickness(12, 0, 12, 0),
                    Margin = new Wpf.Thickness(0, 0, 6, 6),
                    FontSize = 12,
                    FontWeight = isCur ? Wpf.FontWeights.Bold : Wpf.FontWeights.Normal,
                    Foreground = isCur ? AccentTextBrush : TextPrimaryBrush,
                    Background = isCur ? AccentBrush : SecBgBrush,
                    BorderThickness = new Wpf.Thickness(0),
                    FocusVisualStyle = null,
                    Cursor = WpfInput.Cursors.Hand,
                    Template = BuildRoundTemplate(ThemeRadius(14), isCur ? AccentBrush : PillHoverBrush)
                }, 1.04);
                btn.Click += (_, _) => _onAction("pickLine", idx);
                lineWrap.Children.Add(btn);
            }
            _drawerContent.Children.Add(lineWrap);
        }

        if (p.TryGetProperty("episodes", out var epsEl) && epsEl.ValueKind == JsonValueKind.Array && epsEl.GetArrayLength() > 0)
        {
            int curEp = p.TryGetProperty("epIndex", out var epiEl) ? epiEl.GetInt32() : 0;
            var epList = new List<(int Index, string Title)>();
            int eIdx = 0;
            foreach (var ep in epsEl.EnumerateArray())
            {
                int idx = eIdx++;
                string epTitle = ep.TryGetProperty("title", out var etp) ? (etp.GetString() ?? $"{idx + 1}") : $"{idx + 1}";
                epList.Add((idx, epTitle));
            }
            int totalEps = epList.Count;
            _drawerContent.Children.Add(new WpfControls.TextBlock
            {
                Text = $"选集 ({totalEps})",
                Foreground = TextMutedBrush,
                FontSize = 11.5,
                FontWeight = Wpf.FontWeights.SemiBold,
                Margin = new Wpf.Thickness(2, 0, 2, 8)
            });

            var visibleEps = epList;
            if (totalEps > 30)
            {
                int chunkSize = totalEps > 300 ? 100 : 50;
                int rangeCount = (totalEps + chunkSize - 1) / chunkSize;
                if (_mpvEpRangeIdx < 0 || _mpvEpRangeIdx >= rangeCount || _mpvEpTotal != totalEps)
                {
                    _mpvEpTotal = totalEps;
                    _mpvEpRangeIdx = Math.Clamp(curEp / chunkSize, 0, rangeCount - 1);
                }
                var rangeWrap = new WpfControls.WrapPanel { Margin = new Wpf.Thickness(0, 0, 0, 8) };
                for (int rIdx = 0; rIdx < rangeCount; rIdx++)
                {
                    int captured = rIdx;
                    int startIdx = rIdx * chunkSize;
                    int endIdx = Math.Min(totalEps, (rIdx + 1) * chunkSize) - 1;
                    int sNum = startIdx + 1;
                    int eNum = endIdx + 1;
                    static int TryExtractEpNum(string title)
                    {
                        var m = System.Text.RegularExpressions.Regex.Match(title ?? "", @"(?:第\s*0*(\d+)|(?:EP?|E)\s*0*(\d+)|^0*(\d+)(?:\D|$))", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                        if (!m.Success) return 0;
                        string g = m.Groups[1].Success ? m.Groups[1].Value : (m.Groups[2].Success ? m.Groups[2].Value : m.Groups[3].Value);
                        return int.TryParse(g, out var n) ? n : 0;
                    }
                    int firstN = TryExtractEpNum(epList[startIdx].Title);
                    int lastN = TryExtractEpNum(epList[endIdx].Title);
                    string rangeLbl = (firstN > 0 && lastN > 0) ? $"{firstN}-{lastN}" : $"{sNum}-{eNum}";
                    bool isCurRange = rIdx == _mpvEpRangeIdx;
                    bool hasActive = curEp >= rIdx * chunkSize && curEp < (rIdx + 1) * chunkSize;
                    var rBtn = AttachSpringButtonAnim(new WpfControls.Button
                    {
                        Content = hasActive ? $"{rangeLbl} •" : rangeLbl,
                        Height = 26,
                        Padding = new Wpf.Thickness(10, 0, 10, 0),
                        Margin = new Wpf.Thickness(2),
                        FontSize = 11.5,
                        FontWeight = isCurRange ? Wpf.FontWeights.Bold : Wpf.FontWeights.Normal,
                        Foreground = isCurRange ? AccentTextBrush : TextPrimaryBrush,
                        Background = isCurRange ? AccentBrush : PillBgBrush,
                        BorderThickness = new Wpf.Thickness(0),
                        FocusVisualStyle = null,
                        Cursor = WpfInput.Cursors.Hand,
                        Template = BuildRoundTemplate(ThemeRadius(13), isCurRange ? AccentBrush : PillHoverBrush)
                    }, 1.05);
                    rBtn.Click += (_, _) =>
                    {
                        _mpvEpRangeIdx = captured;
                        RerenderLastDrawer();
                    };
                    rangeWrap.Children.Add(rBtn);
                }
                _drawerContent.Children.Add(rangeWrap);
                int start = _mpvEpRangeIdx * chunkSize;
                visibleEps = epList.GetRange(start, Math.Min(chunkSize, totalEps - start));
            }

            var epGrid = new WpfPrimitives.UniformGrid { Columns = visibleEps.Any(e => e.Title.Length > 10) ? 2 : 4 };
            foreach (var (idx, epTitle) in visibleEps)
            {
                bool isCur = idx == curEp;
                var btn = AttachSpringButtonAnim(new WpfControls.Button
                {
                    Content = new WpfControls.TextBlock
                    {
                        Text = epTitle,
                        TextTrimming = Wpf.TextTrimming.CharacterEllipsis
                    },
                    Height = 30,
                    Padding = new Wpf.Thickness(8, 0, 8, 0),
                    Margin = new Wpf.Thickness(3),
                    FontSize = 12,
                    FontWeight = isCur ? Wpf.FontWeights.Bold : Wpf.FontWeights.Normal,
                    Foreground = isCur ? AccentTextBrush : TextPrimaryBrush,
                    Background = isCur ? AccentBrush : SecBgBrush,
                    BorderThickness = new Wpf.Thickness(0),
                    FocusVisualStyle = null,
                    Cursor = WpfInput.Cursors.Hand,
                    Template = BuildRoundTemplate(ThemeRadius(15), isCur ? AccentBrush : PillHoverBrush)
                }, 1.05);
                btn.Click += (_, _) => _onAction("pickEpisode", idx);
                epGrid.Children.Add(btn);
            }
            _drawerContent.Children.Add(epGrid);
        }
        return false;
    }

    private void RefreshProgressBars()
    {
        double ratio = _durationSec > 0 ? Math.Clamp(_timePosSec / _durationSec, 0, 1) : 0;
        double bufRatio = _durationSec > 0 ? Math.Clamp(_bufferedEndSec / _durationSec, 0, 1) : 0;

        double w = _seekTrackGrid.ActualWidth;
        if (w > 0)
        {
            double fillW = w * ratio;
            _seekFillBar.Width = fillW;
            _seekBufBar.Width = w * bufRatio;
            _seekThumb.Margin = new Wpf.Thickness(Math.Max(0, fillW - 6), 0, 0, 0);
        }
        double mw = _miniBarGrid.ActualWidth;
        if (mw > 0)
        {
            _miniFillBar.Width = mw * ratio;
            _miniBufBar.Width = mw * bufRatio;
        }
    }

    private void ApplyGlobalOverlayStyles()
    {
        foreach (var t in new[] { typeof(WpfControls.Button), typeof(WpfControls.TextBox), typeof(WpfControls.ScrollViewer) })
        {
            var st = new Wpf.Style(t);
            st.Setters.Add(new Wpf.Setter(Wpf.FrameworkElement.FocusVisualStyleProperty, null));
            Resources[t] = st;
        }

        var tipTpl = new WpfControls.ControlTemplate(typeof(WpfControls.ToolTip));
        var bd = new Wpf.FrameworkElementFactory(typeof(WpfControls.Border));
        bd.SetValue(WpfControls.Border.BackgroundProperty, new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(236, 22, 25, 34)));
        bd.SetValue(WpfControls.Border.BorderBrushProperty, new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(46, 255, 255, 255)));
        bd.SetValue(WpfControls.Border.BorderThicknessProperty, new Wpf.Thickness(1));
        bd.SetValue(WpfControls.Border.CornerRadiusProperty, new Wpf.CornerRadius(8));
        bd.SetValue(WpfControls.Border.PaddingProperty, new Wpf.Thickness(9, 4, 9, 4));
        var cp = new Wpf.FrameworkElementFactory(typeof(WpfControls.ContentPresenter));
        bd.AppendChild(cp);
        tipTpl.VisualTree = bd;

        var tipStyle = new Wpf.Style(typeof(WpfControls.ToolTip));
        tipStyle.Setters.Add(new Wpf.Setter(WpfControls.Control.TemplateProperty, tipTpl));
        tipStyle.Setters.Add(new Wpf.Setter(WpfControls.Control.ForegroundProperty, TextPrimaryBrush));
        tipStyle.Setters.Add(new Wpf.Setter(WpfControls.Control.FontSizeProperty, 11.5));
        tipStyle.Setters.Add(new Wpf.Setter(WpfControls.ToolTip.HasDropShadowProperty, false));
        Resources[typeof(WpfControls.ToolTip)] = tipStyle;
    }

    private static string FmtTime(double sec)
    {
        var s = Math.Max(0, (int)Math.Floor(sec));
        return $"{s / 60:D2}:{s % 60:D2}";
    }

    private static WpfControls.Viewbox MakeSvgIcon(string pathData, double size, bool filled, WpfMedia.Brush brush)
    {
        var path = new WpfShapes.Path
        {
            Data = WpfMedia.Geometry.Parse(pathData),
            Stroke = filled ? null : brush,
            Fill = filled ? brush : null,
            StrokeThickness = filled ? 0 : 2.1,
            StrokeStartLineCap = WpfMedia.PenLineCap.Round,
            StrokeEndLineCap = WpfMedia.PenLineCap.Round,
            StrokeLineJoin = WpfMedia.PenLineJoin.Round,
            Width = 24,
            Height = 24
        };
        var canvas = new WpfControls.Canvas { Width = 24, Height = 24 };
        canvas.Children.Add(path);
        return new WpfControls.Viewbox
        {
            Width = size,
            Height = size,
            Stretch = WpfMedia.Stretch.Uniform,
            Child = canvas
        };
    }

    private static readonly WpfMedia.Brush GlassBorderNormalBrush = CreateFrozenBrush(56, 255, 255, 255);
    private static readonly WpfMedia.Brush GlassBorderHoverBrush = CreateFrozenBrush(128, 255, 255, 255);
    private static readonly WpfMedia.Brush GlassHoverOverlayBrush = CreateFrozenBrush(42, 255, 255, 255);

    private static WpfMedia.SolidColorBrush CreateFrozenBrush(byte a, byte r, byte g, byte b)
    {
        var br = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(a, r, g, b));
        br.Freeze();
        return br;
    }

    private WpfControls.Button AttachSpringButtonAnim(WpfControls.Button btn, double hoverScale = 1.08)
    {
        btn.RenderTransformOrigin = new Wpf.Point(0.5, 0.5);
        var st = new WpfMedia.ScaleTransform(1.0, 1.0);
        btn.RenderTransform = st;

        var backEase = new WpfAnim.BackEase { Amplitude = 0.38, EasingMode = WpfAnim.EasingMode.EaseOut };
        var leaveEase = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut };
        var gelEase = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut };

        btn.MouseEnter += (_, _) =>
        {
            if (_isPureTheme) return;
            if (_cinemaTheme != "appletv")
            {
                double nfScale = Math.Min(hoverScale, 1.03);
                var anim = new WpfAnim.DoubleAnimation(nfScale, TimeSpan.FromMilliseconds(140)) { EasingFunction = gelEase };
                st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, anim);
                st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, anim);
                return;
            }
            var kx = new WpfAnim.DoubleAnimationUsingKeyFrames();
            kx.KeyFrames.Add(new WpfAnim.EasingDoubleKeyFrame(hoverScale + 0.028, WpfAnim.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(115)), gelEase));
            kx.KeyFrames.Add(new WpfAnim.EasingDoubleKeyFrame(hoverScale - 0.014, WpfAnim.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(225)), gelEase));
            kx.KeyFrames.Add(new WpfAnim.EasingDoubleKeyFrame(hoverScale, WpfAnim.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(330)), gelEase));

            var ky = new WpfAnim.DoubleAnimationUsingKeyFrames();
            ky.KeyFrames.Add(new WpfAnim.EasingDoubleKeyFrame(0.958, WpfAnim.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(115)), gelEase));
            ky.KeyFrames.Add(new WpfAnim.EasingDoubleKeyFrame(hoverScale + 0.016, WpfAnim.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(225)), gelEase));
            ky.KeyFrames.Add(new WpfAnim.EasingDoubleKeyFrame(hoverScale, WpfAnim.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(330)), gelEase));

            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, kx);
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, ky);
        };
        btn.MouseLeave += (_, _) =>
        {
            var anim = new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(_cinemaTheme == "appletv" && !_isPureTheme ? 180 : 120)) { EasingFunction = leaveEase };
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, anim);
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, anim);
        };
        btn.PreviewMouseLeftButtonDown += (_, _) =>
        {
            if (_cinemaTheme == "appletv" && !_isPureTheme)
            {
                st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, new WpfAnim.DoubleAnimation(0.93, TimeSpan.FromMilliseconds(75)));
                st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, new WpfAnim.DoubleAnimation(1.04, TimeSpan.FromMilliseconds(75)));
            }
            else
            {
                var anim = new WpfAnim.DoubleAnimation(0.965, TimeSpan.FromMilliseconds(70));
                st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, anim);
                st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, anim);
            }
        };
        btn.PreviewMouseLeftButtonUp += (_, _) =>
        {
            bool useSpring = _cinemaTheme == "appletv" && !_isPureTheme;
            double target = btn.IsMouseOver && !_isPureTheme ? (useSpring ? hoverScale : Math.Min(hoverScale, 1.03)) : 1.0;
            var anim = new WpfAnim.DoubleAnimation(target, TimeSpan.FromMilliseconds(useSpring ? 190 : 120)) { EasingFunction = useSpring ? backEase : leaveEase };
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, anim);
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, anim);
        };
        return btn;
    }

    private static void AttachIconNudge(WpfControls.Button btn, double dx)
    {
        if (btn.Content is not Wpf.UIElement icon) return;
        var tt = new WpfMedia.TranslateTransform(0, 0);
        icon.RenderTransform = tt;
        var ease = new WpfAnim.BackEase { Amplitude = 0.4, EasingMode = WpfAnim.EasingMode.EaseOut };
        var leaveEase = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut };
        btn.MouseEnter += (_, _) => tt.BeginAnimation(WpfMedia.TranslateTransform.XProperty, new WpfAnim.DoubleAnimation(dx, TimeSpan.FromMilliseconds(200)) { EasingFunction = ease });
        btn.MouseLeave += (_, _) => tt.BeginAnimation(WpfMedia.TranslateTransform.XProperty, new WpfAnim.DoubleAnimation(0, TimeSpan.FromMilliseconds(160)) { EasingFunction = leaveEase });
    }

    private static void AttachIconScale(WpfControls.Button btn, double scale)
    {
        if (btn.Content is not Wpf.UIElement icon) return;
        icon.RenderTransformOrigin = new Wpf.Point(0.5, 0.5);
        var st = new WpfMedia.ScaleTransform(1, 1);
        icon.RenderTransform = st;
        var ease = new WpfAnim.BackEase { Amplitude = 0.4, EasingMode = WpfAnim.EasingMode.EaseOut };
        var leaveEase = new WpfAnim.CubicEase { EasingMode = WpfAnim.EasingMode.EaseOut };
        btn.MouseEnter += (_, _) =>
        {
            var a = new WpfAnim.DoubleAnimation(scale, TimeSpan.FromMilliseconds(200)) { EasingFunction = ease };
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, a);
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, a);
        };
        btn.MouseLeave += (_, _) =>
        {
            var a = new WpfAnim.DoubleAnimation(1.0, TimeSpan.FromMilliseconds(160)) { EasingFunction = leaveEase };
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleXProperty, a);
            st.BeginAnimation(WpfMedia.ScaleTransform.ScaleYProperty, a);
        };
    }

    private WpfControls.Button MakeSvgCircleBtn(string svgPath, double size, double iconSize, bool filled, WpfMedia.Brush? bg = null, WpfMedia.Brush? fg = null)
    {
        var b = bg ?? PillBgBrush;
        var f = fg ?? TextPrimaryBrush;
        var hoverBg = bg == AccentBrush ? AccentBrush : PillHoverBrush;
        return RegisterThemedBtn(AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = MakeSvgIcon(svgPath, iconSize, filled, f),
            Width = size,
            Height = size,
            Foreground = f,
            Background = b,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(ThemeRadius(size / 2), hoverBg)
        }, 1.09), size / 2, hoverBg);
    }

    private WpfControls.Button MakePillBtn(string text) => RegisterThemedBtn(AttachSpringButtonAnim(new WpfControls.Button
    {
        Content = text,
        Height = 30,
        Padding = new Wpf.Thickness(12, 0, 12, 0),
        FontSize = 12.5,
        FontWeight = Wpf.FontWeights.Normal,
        Foreground = TextPrimaryBrush,
        Background = PillBgBrush,
        BorderThickness = new Wpf.Thickness(0),
        FocusVisualStyle = null,
        Cursor = WpfInput.Cursors.Hand,
        Template = BuildRoundTemplate(ThemeRadius(15), PillHoverBrush)
    }, 1.05), 15, PillHoverBrush);

    private static readonly WpfMedia.Brush WinBtnHoverBrush = CreateFrozenBrush(58, 255, 255, 255);
    private static readonly WpfMedia.Brush WinCloseHoverBrush = CreateFrozenBrush(215, 232, 17, 35);

    private WpfControls.Button MakeSvgWinBtn(string svgPath, bool isClose = false)
    {
        var icon = MakeSvgIcon(svgPath, 12.5, false, TextPrimaryBrush);
        var btn = AttachSpringButtonAnim(new WpfControls.Button
        {
            Content = icon,
            Width = 30,
            Height = 28,
            Background = WpfMedia.Brushes.Transparent,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildWinBtnTemplate(isClose, ThemeRadius(14))
        }, 1.10);
        _themedWinButtons.Add((btn, isClose));
        if (isClose)
        {
            icon.RenderTransformOrigin = new Wpf.Point(0.5, 0.5);
            var rot = new WpfMedia.RotateTransform(0);
            icon.RenderTransform = rot;
            var ease = new WpfMedia.Animation.CubicEase { EasingMode = WpfMedia.Animation.EasingMode.EaseOut };
            btn.MouseEnter += (_, _) => rot.BeginAnimation(WpfMedia.RotateTransform.AngleProperty, new WpfMedia.Animation.DoubleAnimation(90, TimeSpan.FromMilliseconds(220)) { EasingFunction = ease });
            btn.MouseLeave += (_, _) => rot.BeginAnimation(WpfMedia.RotateTransform.AngleProperty, new WpfMedia.Animation.DoubleAnimation(0, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
        }
        return btn;
    }

    private static WpfControls.ControlTemplate BuildWinBtnTemplate(bool isClose, double radius = 14)
    {
        var tpl = new WpfControls.ControlTemplate(typeof(WpfControls.Button));
        var root = new Wpf.FrameworkElementFactory(typeof(WpfControls.Grid));
        root.SetValue(WpfControls.Panel.BackgroundProperty, WpfMedia.Brushes.Transparent);
        var hov = new Wpf.FrameworkElementFactory(typeof(WpfControls.Border));
        hov.Name = "hov";
        hov.SetValue(WpfControls.Border.CornerRadiusProperty, new Wpf.CornerRadius(radius));
        hov.SetValue(WpfControls.Border.BackgroundProperty, isClose ? WinCloseHoverBrush : WinBtnHoverBrush);
        hov.SetValue(Wpf.UIElement.OpacityProperty, 0.0);
        hov.SetValue(Wpf.UIElement.IsHitTestVisibleProperty, false);

        var cp = new Wpf.FrameworkElementFactory(typeof(WpfControls.ContentPresenter));
        cp.SetValue(WpfControls.ContentPresenter.HorizontalAlignmentProperty, Wpf.HorizontalAlignment.Center);
        cp.SetValue(WpfControls.ContentPresenter.VerticalAlignmentProperty, Wpf.VerticalAlignment.Center);

        root.AppendChild(hov);
        root.AppendChild(cp);
        tpl.VisualTree = root;

        var trig = new Wpf.Trigger { Property = Wpf.UIElement.IsMouseOverProperty, Value = true };
        trig.Setters.Add(new Wpf.Setter(Wpf.UIElement.OpacityProperty, 1.0, "hov"));
        tpl.Triggers.Add(trig);
        return tpl;
    }

    private static WpfControls.ControlTemplate BuildRoundTemplate(double radius, WpfMedia.Brush hoverBg)
    {
        var tpl = new WpfControls.ControlTemplate(typeof(WpfControls.Button));
        var border = new Wpf.FrameworkElementFactory(typeof(WpfControls.Border));
        border.Name = "bd";
        border.SetValue(WpfControls.Border.CornerRadiusProperty, new Wpf.CornerRadius(radius));
        border.SetValue(WpfControls.Border.BorderThicknessProperty, new Wpf.Thickness(1));
        border.SetValue(WpfControls.Border.BorderBrushProperty, hoverBg == WpfMedia.Brushes.Transparent ? WpfMedia.Brushes.Transparent : GlassBorderNormalBrush);
        border.SetBinding(WpfControls.Border.BackgroundProperty, new Wpf.Data.Binding("Background") { RelativeSource = new Wpf.Data.RelativeSource(Wpf.Data.RelativeSourceMode.TemplatedParent) });

        var grid = new Wpf.FrameworkElementFactory(typeof(WpfControls.Grid));
        var hov = new Wpf.FrameworkElementFactory(typeof(WpfControls.Border));
        hov.Name = "hov";
        hov.SetValue(WpfControls.Border.CornerRadiusProperty, new Wpf.CornerRadius(radius));
        hov.SetValue(WpfControls.Border.BorderThicknessProperty, new Wpf.Thickness(1));
        hov.SetValue(WpfControls.Border.BorderBrushProperty, GlassBorderHoverBrush);
        hov.SetValue(WpfControls.Border.BackgroundProperty, GlassHoverOverlayBrush);
        hov.SetValue(Wpf.UIElement.OpacityProperty, 0.0);
        hov.SetValue(Wpf.UIElement.IsHitTestVisibleProperty, false);

        var cp = new Wpf.FrameworkElementFactory(typeof(WpfControls.ContentPresenter));
        cp.SetBinding(WpfControls.ContentPresenter.MarginProperty, new Wpf.Data.Binding("Padding") { RelativeSource = new Wpf.Data.RelativeSource(Wpf.Data.RelativeSourceMode.TemplatedParent) });
        cp.SetBinding(WpfControls.ContentPresenter.HorizontalAlignmentProperty, new Wpf.Data.Binding("HorizontalContentAlignment") { RelativeSource = new Wpf.Data.RelativeSource(Wpf.Data.RelativeSourceMode.TemplatedParent) });
        cp.SetValue(WpfControls.ContentPresenter.VerticalAlignmentProperty, Wpf.VerticalAlignment.Center);

        grid.AppendChild(hov);
        grid.AppendChild(cp);
        border.AppendChild(grid);
        tpl.VisualTree = border;

        if (hoverBg != WpfMedia.Brushes.Transparent)
        {
            var trig = new Wpf.Trigger { Property = Wpf.UIElement.IsMouseOverProperty, Value = true };
            trig.Setters.Add(new Wpf.Setter(Wpf.UIElement.OpacityProperty, 1.0, "hov"));
            tpl.Triggers.Add(trig);
        }
        return tpl;
    }
}
