using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Interop;
using System.Windows.Threading;
using Wpf = System.Windows;
using WpfControls = System.Windows.Controls;
using WpfInput = System.Windows.Input;
using WpfMedia = System.Windows.Media;
using WpfPrimitives = System.Windows.Controls.Primitives;
using WpfShapes = System.Windows.Shapes;

namespace MeiHaoTime;

public sealed class MpvOverlayWindow : Wpf.Window
{
    private const int WM_NCLBUTTONDOWN = 0x00A1;
    private const int HTCAPTION = 2;

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    // Lucide-style 24x24 / 16x16 SVG paths
    private const string SVG_BACK = "M15 18 L9 12 L15 6";
    private const string SVG_PREV = "M19 20 L9 12 L19 4 Z M5 5 H7 V19 H5 Z";
    private const string SVG_NEXT = "M5 4 L15 12 L5 20 Z M17 5 H19 V19 H17 Z";
    private const string SVG_PLAY = "M7 4 L20 12 L7 20 Z";
    private const string SVG_PAUSE = "M6 4 H10 V20 H6 Z M14 4 H18 V20 H14 Z";
    private const string SVG_VOL = "M11 5 L6 9 H2 V15 H6 L11 19 Z M15.5 8.5 A5 5 0 0 1 15.5 15.5 M18.5 5.5 A9 9 0 0 1 18.5 18.5";
    private const string SVG_MUTE = "M11 5 L6 9 H2 V15 H6 L11 19 Z M22 9 L16 15 M16 9 L22 15";
    private const string SVG_PIP = "M3 5 H21 V18 H3 Z M12 10 H19 V15 H12 Z";
    private const string SVG_FULL = "M15 3 H21 V9 M9 21 H3 V15 M21 3 L14 10 M3 21 L10 14";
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
    private readonly WpfControls.StackPanel _winBtnsPanel;

    private readonly WpfControls.Border _osdBorder;
    private readonly WpfControls.TextBlock _osdText;
    private readonly WpfControls.Border _geekBorder;
    private readonly WpfControls.TextBlock _geekText;

    private readonly WpfControls.Border _nextCard;
    private readonly WpfControls.TextBlock _nextTitleText;

    private readonly WpfControls.TextBlock _curTimeText;
    private readonly WpfControls.TextBlock _durTimeText;
    private readonly WpfControls.Grid _seekTrackGrid;
    private readonly WpfControls.Border _seekBufBar;
    private readonly WpfControls.Border _seekFillBar;
    private readonly WpfControls.Border _seekThumb;
    private readonly WpfControls.Border _hoverTip;
    private readonly WpfControls.TextBlock _hoverTipText;

    private readonly WpfControls.Button _playPauseBtn;
    private readonly WpfControls.Button _muteBtn;
    private readonly WpfControls.Grid _volTrackGrid;
    private readonly WpfControls.Border _volFillBar;
    private readonly WpfControls.Border _volThumb;
    private readonly WpfControls.Button _streamBtn;
    private readonly WpfControls.Button _speedBtn;
    private readonly WpfControls.Button _aspectBtn;
    private readonly WpfControls.Button _danmakuBtn;
    private readonly WpfControls.Button _engineBtn;
    private readonly WpfControls.Button _drawerBtn;
    private readonly WpfControls.Button _topMostBtn;

    private readonly WpfPrimitives.Popup _listPopup;
    private readonly WpfControls.StackPanel _listPanel;
    private readonly WpfPrimitives.Popup _morePopup;
    private readonly WpfControls.StackPanel _morePanel;
    private readonly WpfPrimitives.Popup _switchPopup;
    private readonly WpfControls.TextBlock _switchStatusText;
    private readonly WpfControls.StackPanel _switchListPanel;
    private DateTime _lastMoreClosedAt = DateTime.MinValue;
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

    private bool _hudHidden;
    private bool _miniBarEnabled = true;
    private bool _isLive;
    private bool _isDraggingSeek;
    private bool _isDraggingVol;
    private bool _rightBoostActive;
    private DateTime _seekLockUntilUtc = DateTime.MinValue;
    private double _currentVol01 = 1.0;
    private double _durationSec;
    private double _timePosSec;
    private double _bufferedEndSec;
    private string _defaultSpeedLabel = "1x";
    private string _aspectMode = "fit";
    private string _engineId = "mpv_hw";
    private bool _geekOn;
    private int _skipIntroSec;
    private int _skipOutroSec;
    private int _danmakuOffsetSec;
    private int _danmakuCount;
    private string _openListTag = "";

    private List<(int Index, string Name, bool Selected)> _streams = new();
    private List<(string Id, string Label, bool Selected)> _audioTracks = new();
    private List<(string Id, string Label, bool Selected)> _subTracks = new();

    private static readonly WpfMedia.Color AccentColor = WpfMedia.Color.FromRgb(0xD4, 0xC2, 0xFF);
    private static readonly WpfMedia.SolidColorBrush AccentBrush = new(AccentColor);
    private static readonly WpfMedia.SolidColorBrush AccentTextBrush = new(WpfMedia.Color.FromRgb(0x14, 0x11, 0x1F));
    private static readonly WpfMedia.SolidColorBrush PillBgBrush = new(WpfMedia.Color.FromArgb(40, 255, 255, 255));
    private static readonly WpfMedia.SolidColorBrush PillHoverBrush = new(WpfMedia.Color.FromArgb(68, 255, 255, 255));
    private static readonly WpfMedia.SolidColorBrush CardBgBrush = new(WpfMedia.Color.FromArgb(242, 18, 21, 29));
    private static readonly WpfMedia.SolidColorBrush SecBgBrush = new(WpfMedia.Color.FromArgb(14, 255, 255, 255));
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
        Focusable = true;
        FocusVisualStyle = null;
        ApplyGlobalOverlayStyles();

        new WindowInteropHelper(this).Owner = _ownerHandle;

        _root = new WpfControls.Grid { ClipToBounds = true };
        WpfInput.KeyboardNavigation.SetDirectionalNavigation(_root, WpfInput.KeyboardNavigationMode.None);
        WpfInput.KeyboardNavigation.SetTabNavigation(_root, WpfInput.KeyboardNavigationMode.None);
        Content = _root;

        // 1. Top HUD
        _topHud = new WpfControls.Border
        {
            VerticalAlignment = Wpf.VerticalAlignment.Top,
            Height = 62,
            Padding = new Wpf.Thickness(18, 10, 14, 12),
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
        _titleText = new WpfControls.TextBlock
        {
            Foreground = TextPrimaryBrush,
            FontSize = 15,
            FontWeight = Wpf.FontWeights.Bold,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Margin = new Wpf.Thickness(10, 0, 8, 0),
            TextTrimming = Wpf.TextTrimming.CharacterEllipsis,
            MaxWidth = 520
        };
        _lineText = new WpfControls.TextBlock
        {
            Foreground = AccentBrush,
            FontSize = 11.5,
            FontWeight = Wpf.FontWeights.SemiBold
        };
        _lineTag = new WpfControls.Border
        {
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(46, 180, 197, 255)),
            CornerRadius = new Wpf.CornerRadius(7),
            Padding = new Wpf.Thickness(8, 3, 8, 3),
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Visibility = Wpf.Visibility.Collapsed,
            Child = _lineText
        };
        leftTop.Children.Add(backBtn);
        leftTop.Children.Add(_titleText);
        leftTop.Children.Add(_lineTag);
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
        _switchSrcBtn = MakePillBtn("换源");
        _switchSrcBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _switchSrcBtn.Click += (_, _) => _onAction("openSwitchDrawer", null);
        _moreBtn = MakePillBtn("更多");
        _moreBtn.Click += (_, _) => ToggleMorePopup();

        _winBtnsPanel = new WpfControls.StackPanel
        {
            Orientation = WpfControls.Orientation.Horizontal,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Margin = new Wpf.Thickness(10, 0, 0, 0)
        };
        var minBtn = MakeSvgWinBtn(SVG_MIN);
        minBtn.ToolTip = "最小化";
        minBtn.Click += (_, _) => _onAction("winMin", null);
        var maxBtn = MakeSvgWinBtn(SVG_MAX);
        maxBtn.ToolTip = "最大化";
        maxBtn.Click += (_, _) => _onAction("winMax", null);
        var closeBtn = MakeSvgWinBtn(SVG_CLOSE);
        closeBtn.ToolTip = "关闭";
        closeBtn.Click += (_, _) => _onAction("winClose", null);
        _winBtnsPanel.Children.Add(minBtn);
        _winBtnsPanel.Children.Add(maxBtn);
        _winBtnsPanel.Children.Add(closeBtn);

        rightTop.Children.Add(_clockText);
        rightTop.Children.Add(_switchSrcBtn);
        rightTop.Children.Add(_moreBtn);
        rightTop.Children.Add(_winBtnsPanel);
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

        // 2. Center OSD & Geek Overlay
        _osdText = new WpfControls.TextBlock
        {
            Foreground = WpfMedia.Brushes.White,
            FontSize = 14,
            FontWeight = Wpf.FontWeights.SemiBold
        };
        _osdBorder = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Center,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(215, 14, 17, 24)),
            BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(40, 255, 255, 255)),
            BorderThickness = new Wpf.Thickness(1),
            CornerRadius = new Wpf.CornerRadius(18),
            Padding = new Wpf.Thickness(18, 9, 18, 9),
            Visibility = Wpf.Visibility.Collapsed,
            IsHitTestVisible = false,
            Child = _osdText
        };
        _root.Children.Add(_osdBorder);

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
        var nextPlayBtn = MakePillBtn("立即播放");
        nextPlayBtn.Background = AccentBrush;
        nextPlayBtn.Foreground = AccentTextBrush;
        nextPlayBtn.FontWeight = Wpf.FontWeights.Bold;
        nextPlayBtn.Margin = new Wpf.Thickness(0, 0, 6, 0);
        nextPlayBtn.Click += (_, _) => _onAction("nextConfirm", null);
        var nextCancelBtn = MakePillBtn("取消");
        nextCancelBtn.Click += (_, _) => _onAction("nextCancel", null);
        nextPanel.Children.Add(_nextTitleText);
        nextPanel.Children.Add(nextPlayBtn);
        nextPanel.Children.Add(nextCancelBtn);
        _nextCard = new WpfControls.Border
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
        };
        _root.Children.Add(_nextCard);

        // 4. Bottom HUD
        _bottomHud = new WpfControls.Border
        {
            VerticalAlignment = Wpf.VerticalAlignment.Bottom,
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
        var railBg = new WpfControls.Border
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

        _seekTrackGrid.Children.Add(railBg);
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
        var prevBtn = MakeSvgCircleBtn(SVG_PREV, 34, 15, true);
        prevBtn.ToolTip = "上一集";
        prevBtn.Click += (_, _) => _onAction("prev", null);

        _playPauseBtn = MakeSvgCircleBtn(SVG_PAUSE, 40, 17, true, AccentBrush, AccentTextBrush);
        _playPauseBtn.Margin = new Wpf.Thickness(8, 0, 8, 0);
        _playPauseBtn.ToolTip = "播放 / 暂停";
        _playPauseBtn.Click += (_, _) => _onAction("toggle", null);

        var nextBtn = MakeSvgCircleBtn(SVG_NEXT, 34, 15, true);
        nextBtn.ToolTip = "下一集";
        nextBtn.Click += (_, _) => _onAction("next", null);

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
        var volBg = new WpfControls.Border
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
            Margin = new Wpf.Thickness(67, 0, 0, 0)
        };
        _volTrackGrid.Children.Add(volBg);
        _volTrackGrid.Children.Add(_volFillBar);
        _volTrackGrid.Children.Add(_volThumb);
        AttachVolumeHandlers();

        leftCtrls.Children.Add(prevBtn);
        leftCtrls.Children.Add(_playPauseBtn);
        leftCtrls.Children.Add(nextBtn);
        leftCtrls.Children.Add(_muteBtn);
        leftCtrls.Children.Add(_volTrackGrid);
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

        _aspectBtn = MakePillBtn("适应");
        _aspectBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _aspectBtn.Click += (_, _) => OpenListPopup("aspect", _aspectBtn);

        _danmakuBtn = MakePillBtn("弹幕");
        _danmakuBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _danmakuBtn.Click += (_, _) => _onAction("danmaku", null);

        _engineBtn = MakePillBtn("MPV 硬解");
        _engineBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _engineBtn.Click += (_, _) => OpenListPopup("engine", _engineBtn);

        _drawerBtn = MakePillBtn("选集");
        _drawerBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _drawerBtn.Click += (_, _) => _onAction("drawer", null);

        _topMostBtn = MakeSvgCircleBtn(SVG_PIP, 32, 15, false);
        _topMostBtn.Margin = new Wpf.Thickness(0, 0, 8, 0);
        _topMostBtn.ToolTip = "置顶小窗";
        _topMostBtn.Click += (_, _) => _onAction("topMost", null);

        var fullBtn = MakeSvgCircleBtn(SVG_FULL, 32, 15, false);
        fullBtn.ToolTip = "全屏";
        fullBtn.Click += (_, _) => _onAction("fullscreen", null);

        rightCtrls.Children.Add(_streamBtn);
        rightCtrls.Children.Add(_speedBtn);
        rightCtrls.Children.Add(_aspectBtn);
        rightCtrls.Children.Add(_danmakuBtn);
        rightCtrls.Children.Add(_engineBtn);
        rightCtrls.Children.Add(_drawerBtn);
        rightCtrls.Children.Add(_topMostBtn);
        rightCtrls.Children.Add(fullBtn);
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
            VerticalOffset = -8,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = new WpfControls.Border
            {
                Background = CardBgBrush,
                BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(42, 255, 255, 255)),
                BorderThickness = new Wpf.Thickness(1),
                CornerRadius = new Wpf.CornerRadius(12),
                Padding = new Wpf.Thickness(6),
                Child = listScroll
            }
        };
        _listPopup.Closed += (_, _) => { _lastClosedListTag = _openListTag; _lastListClosedAt = DateTime.UtcNow; _openListTag = ""; BumpHud(); };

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
            VerticalOffset = 8,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = new WpfControls.Border
            {
                Background = CardBgBrush,
                BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(42, 255, 255, 255)),
                BorderThickness = new Wpf.Thickness(1),
                CornerRadius = new Wpf.CornerRadius(14),
                Padding = new Wpf.Thickness(10),
                Child = moreScroll
            }
        };
        _morePopup.Closed += (_, _) => { _lastMoreClosedAt = DateTime.UtcNow; BumpHud(); };

        _switchStatusText = new WpfControls.TextBlock
        {
            Text = "正在搜索其他启用内容源...",
            Foreground = TextMutedBrush,
            FontSize = 12,
            VerticalAlignment = Wpf.VerticalAlignment.Center,
            TextTrimming = Wpf.TextTrimming.CharacterEllipsis
        };
        var switchRefreshBtn = new WpfControls.Button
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
            Template = BuildRoundTemplate(8, PillHoverBrush)
        };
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

        _switchListPanel = new WpfControls.StackPanel { Width = 304 };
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
            VerticalOffset = 8,
            AllowsTransparency = true,
            StaysOpen = false,
            Child = new WpfControls.Border
            {
                Background = CardBgBrush,
                BorderBrush = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(42, 255, 255, 255)),
                BorderThickness = new Wpf.Thickness(1),
                CornerRadius = new Wpf.CornerRadius(14),
                Padding = new Wpf.Thickness(10),
                Child = switchContainer
            }
        };
        _switchPopup.Closed += (_, _) => { _lastSwitchClosedAt = DateTime.UtcNow; BumpHud(); };

        // 5. Bottom 2px mini progress bar when HUD is hidden
        _miniBarGrid = new WpfControls.Grid
        {
            Height = 2,
            VerticalAlignment = Wpf.VerticalAlignment.Bottom,
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(45, 255, 255, 255)),
            Visibility = Wpf.Visibility.Collapsed,
            IsHitTestVisible = false
        };
        _miniBufBar = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            Background = new WpfMedia.SolidColorBrush(WpfMedia.Color.FromArgb(135, 255, 255, 255)),
            Width = 0
        };
        _miniFillBar = new WpfControls.Border
        {
            HorizontalAlignment = Wpf.HorizontalAlignment.Left,
            Background = AccentBrush,
            Width = 0
        };
        _miniBarGrid.Children.Add(_miniBufBar);
        _miniBarGrid.Children.Add(_miniFillBar);
        _root.Children.Add(_miniBarGrid);

        // Timers
        _hudTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(2500) };
        _hudTimer.Tick += (_, _) =>
        {
            _hudTimer.Stop();
            if (!_listPopup.IsOpen && !_morePopup.IsOpen && !_switchPopup.IsOpen && !_isDraggingSeek && !_isDraggingVol) SetHudHidden(true);
        };
        _osdTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(950) };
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
            ShowOsd("2.0x 倍速播放中");
        };

        AttachSeekHandlers();
        HookStageInput();
    }

    private void AttachSeekHandlers()
    {
        _seekTrackGrid.MouseEnter += (_, _) =>
        {
            _seekThumb.Visibility = Wpf.Visibility.Visible;
            _hoverTip.Visibility = Wpf.Visibility.Visible;
        };
        _seekTrackGrid.MouseLeave += (_, _) =>
        {
            if (!_isDraggingSeek) _seekThumb.Visibility = Wpf.Visibility.Collapsed;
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
            if (Math.Abs(pt.X - lastPt.X) > 1 || Math.Abs(pt.Y - lastPt.Y) > 1)
            {
                lastPt = pt;
                BumpHud();
            }
        };
        MouseWheel += (_, e) =>
        {
            if (_listPopup.IsOpen || _morePopup.IsOpen || _switchPopup.IsOpen) return;
            BumpHud();
            _onAction("volumeDelta", e.Delta > 0 ? 0.05 : -0.05);
            e.Handled = true;
        };
        MouseLeftButtonDown += (_, e) =>
        {
            if (e.OriginalSource is Wpf.DependencyObject d && IsInsideInteractiveHud(d)) return;
            Focus();
            BumpHud();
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
    }

    public bool IsTextInputFocused() => WpfInput.Keyboard.FocusedElement is WpfPrimitives.TextBoxBase;

    public bool HandleWin32Key(int msg, int vk, bool isRepeat)
    {
        const int WM_KEYDOWN = 0x0100;
        const int WM_KEYUP = 0x0101;
        if (msg != WM_KEYDOWN && msg != WM_KEYUP) return false;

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
            switch (vk)
            {
                case 0x20: // VK_SPACE
                    _onAction("toggle", null);
                    return true;
                case 0x25: // VK_LEFT
                    _seekLockUntilUtc = DateTime.UtcNow.AddMilliseconds(600);
                    _timePosSec = Math.Max(0, _timePosSec - 5.0);
                    _curTimeText.Text = FmtTime(_timePosSec);
                    RefreshProgressBars();
                    _onAction("seekDelta", -5.0);
                    return true;
                case 0x27: // VK_RIGHT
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
                    else if (_switchPopup.IsOpen) _switchPopup.IsOpen = false;
                    else _onAction("back", null);
                    return true;
            }
            return false;
        }

        // WM_KEYUP
        if (vk == 0x27) // VK_RIGHT
        {
            _rightHoldTimer.Stop();
            if (_rightBoostActive)
            {
                _rightBoostActive = false;
                _onAction("setRateTemp", 0);
                ShowOsd($"恢复 {_defaultSpeedLabel}");
            }
            else
            {
                _seekLockUntilUtc = DateTime.UtcNow.AddMilliseconds(600);
                double maxDur = _durationSec > 0 ? _durationSec : double.MaxValue;
                _timePosSec = Math.Clamp(_timePosSec + 5.0, 0, maxDur);
                _curTimeText.Text = FmtTime(_timePosSec);
                RefreshProgressBars();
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
            if (cur == _topHud || cur == _bottomHud || cur == _nextCard) return true;
            cur = WpfMedia.VisualTreeHelper.GetParent(cur);
        }
        return false;
    }

    private void OpenListPopup(string tag, WpfControls.Button target)
    {
        if (_listPopup.IsOpen && _openListTag == tag)
        {
            _listPopup.IsOpen = false;
            return;
        }
        if (_lastClosedListTag == tag && (DateTime.UtcNow - _lastListClosedAt).TotalMilliseconds < 250) return;
        _morePopup.IsOpen = false;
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
            var btn = new WpfControls.Button
            {
                Content = rowGrid,
                Background = itemBg,
                BorderThickness = new Wpf.Thickness(0),
                Padding = new Wpf.Thickness(10, 7, 10, 7),
                HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                FocusVisualStyle = null,
                Cursor = WpfInput.Cursors.Hand,
                Template = BuildRoundTemplate(8, it.Selected ? itemBg : PillHoverBrush)
            };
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
        _listPopup.IsOpen = false;
        _switchPopup.IsOpen = false;
        if (_morePopup.IsOpen) { _morePopup.IsOpen = false; return; }
        if ((DateTime.UtcNow - _lastMoreClosedAt).TotalMilliseconds < 250) return;
        RebuildMoreMenu();
        _morePopup.IsOpen = true;
        _hudTimer.Stop();
    }

    private void ToggleSwitchPopup()
    {
        _listPopup.IsOpen = false;
        _morePopup.IsOpen = false;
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

            var btn = new WpfControls.Button
            {
                Content = rowGrid,
                Background = SecBgBrush,
                BorderThickness = new Wpf.Thickness(0),
                Padding = new Wpf.Thickness(10, 8, 10, 8),
                Margin = new Wpf.Thickness(0, 0, 0, 6),
                HorizontalContentAlignment = Wpf.HorizontalAlignment.Stretch,
                FocusVisualStyle = null,
                Cursor = WpfInput.Cursors.Hand,
                Template = BuildRoundTemplate(10, PillHoverBrush)
            };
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

        // Section 3: Danmaku
        var dmBox = MakeMenuSection($"弹幕（已加载 {_danmakuCount} 条 · 偏移 {_danmakuOffsetSec}s）");
        var dmRow = new WpfControls.StackPanel { Orientation = WpfControls.Orientation.Horizontal };
        foreach (var off in new[] { -5, -1, 1, 5 })
        {
            int val = off;
            var b = MakeSmallChip(off > 0 ? $"+{off}s" : $"{off}s", false);
            b.Margin = new Wpf.Thickness(0, 0, 6, 0);
            b.Click += (_, _) => { _onAction("dmOffset", val); _danmakuOffsetSec += val; RebuildMoreMenu(); };
            dmRow.Children.Add(b);
        }
        var dmPickBtn = MakeSmallChip("搜索匹配", true);
        dmPickBtn.Click += (_, _) => { _morePopup.IsOpen = false; _onAction("dmSearch", null); };
        dmRow.Children.Add(dmPickBtn);
        dmBox.Children.Add(dmRow);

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

    private static WpfControls.Button MakeSmallChip(string text, bool active) => new()
    {
        Content = text,
        Height = 25,
        Padding = new Wpf.Thickness(9, 0, 9, 0),
        FontSize = 11.5,
        FontWeight = active ? Wpf.FontWeights.Bold : Wpf.FontWeights.Normal,
        Foreground = active ? AccentTextBrush : TextPrimaryBrush,
        Background = active ? AccentBrush : PillBgBrush,
        BorderThickness = new Wpf.Thickness(0),
        FocusVisualStyle = null,
        Cursor = WpfInput.Cursors.Hand,
        Template = BuildRoundTemplate(12, active ? AccentBrush : PillHoverBrush)
    };

    private void AttachVolumeHandlers()
    {
        void ApplyVolAt(double x)
        {
            double w = _volTrackGrid.ActualWidth > 0 ? _volTrackGrid.ActualWidth : 78;
            double v = Math.Clamp(x / w, 0, 1);
            RefreshVolumeBar(v);
            _onAction("setVolume", v);
        }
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
    }

    public void BumpHud()
    {
        SetHudHidden(false);
        _hudTimer.Stop();
        _hudTimer.Start();
    }

    private void SetHudHidden(bool hidden)
    {
        _hudHidden = hidden;
        _topHud.Visibility = hidden ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
        _bottomHud.Visibility = hidden ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
        Cursor = hidden ? WpfInput.Cursors.None : WpfInput.Cursors.Arrow;
        _miniBarGrid.Visibility = (hidden && _miniBarEnabled && !_isLive) ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
    }

    public void ShowOsd(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return;
        _osdText.Text = text;
        _osdBorder.Visibility = Wpf.Visibility.Visible;
        _osdTimer.Stop();
        _osdTimer.Start();
    }

    public void SyncToTarget(System.Windows.Forms.Control target, bool visible)
    {
        if (!visible || !target.Visible || target.Width <= 0 || target.Height <= 0)
        {
            if (IsVisible) Hide();
            return;
        }
        var pt = target.PointToScreen(System.Drawing.Point.Empty);
        var source = Wpf.PresentationSource.FromVisual(this);
        double scaleX = source?.CompositionTarget?.TransformFromDevice.M11 ?? (96.0 / target.DeviceDpi);
        double scaleY = source?.CompositionTarget?.TransformFromDevice.M22 ?? (96.0 / target.DeviceDpi);
        Left = pt.X * scaleX;
        Top = pt.Y * scaleY;
        Width = target.Width * scaleX;
        Height = target.Height * scaleY;
        if (!IsVisible)
        {
            Show();
            BumpHud();
            Focus();
        }
    }

    public void UpdateState(JsonElement p)
    {
        if (p.TryGetProperty("title", out var t)) _titleText.Text = t.GetString() ?? "";
        if (p.TryGetProperty("lineName", out var ln))
        {
            var s = ln.GetString() ?? "";
            _lineText.Text = s;
            _lineTag.Visibility = string.IsNullOrEmpty(s) ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
        }
        if (p.TryGetProperty("isLive", out var lv)) _isLive = lv.GetBoolean();
        if (p.TryGetProperty("showSwitchSource", out var ss)) _switchSrcBtn.Visibility = ss.GetBoolean() ? Wpf.Visibility.Visible : Wpf.Visibility.Collapsed;
        if (p.TryGetProperty("drawerOpen", out var dr))
        {
            bool open = dr.GetBoolean();
            _winBtnsPanel.Visibility = open ? Wpf.Visibility.Collapsed : Wpf.Visibility.Visible;
            _drawerBtn.Background = open ? AccentBrush : PillBgBrush;
            _drawerBtn.Foreground = open ? AccentTextBrush : TextPrimaryBrush;
        }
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
        if (p.TryGetProperty("aspectLabel", out var al)) _aspectBtn.Content = al.GetString() ?? "适应";
        if (p.TryGetProperty("engineId", out var ei)) _engineId = ei.GetString() ?? "mpv_hw";
        if (p.TryGetProperty("danmakuOn", out var dm))
        {
            bool on = dm.GetBoolean();
            _danmakuBtn.Background = on ? AccentBrush : PillBgBrush;
            _danmakuBtn.Foreground = on ? AccentTextBrush : TextPrimaryBrush;
        }
        if (p.TryGetProperty("engineLabel", out var el)) _engineBtn.Content = el.GetString() ?? "MPV 硬解";
        if (p.TryGetProperty("topMost", out var tm))
        {
            bool on = tm.GetBoolean();
            _topMostBtn.Background = on ? AccentBrush : PillBgBrush;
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
                _streamBtn.Visibility = Wpf.Visibility.Visible;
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

    private static WpfControls.Button MakeSvgCircleBtn(string svgPath, double size, double iconSize, bool filled, WpfMedia.Brush? bg = null, WpfMedia.Brush? fg = null)
    {
        var b = bg ?? PillBgBrush;
        var f = fg ?? TextPrimaryBrush;
        return new WpfControls.Button
        {
            Content = MakeSvgIcon(svgPath, iconSize, filled, f),
            Width = size,
            Height = size,
            Foreground = f,
            Background = b,
            BorderThickness = new Wpf.Thickness(0),
            FocusVisualStyle = null,
            Cursor = WpfInput.Cursors.Hand,
            Template = BuildRoundTemplate(size / 2, bg == AccentBrush ? AccentBrush : PillHoverBrush)
        };
    }

    private static WpfControls.Button MakePillBtn(string text) => new()
    {
        Content = text,
        Height = 32,
        Padding = new Wpf.Thickness(12, 0, 12, 0),
        FontSize = 12.5,
        Foreground = TextPrimaryBrush,
        Background = PillBgBrush,
        BorderThickness = new Wpf.Thickness(0),
        FocusVisualStyle = null,
        Cursor = WpfInput.Cursors.Hand,
        Template = BuildRoundTemplate(16, PillHoverBrush)
    };

    private static WpfControls.Button MakeSvgWinBtn(string svgPath) => new()
    {
        Content = MakeSvgIcon(svgPath, 13, false, TextMutedBrush),
        Width = 32,
        Height = 32,
        Background = WpfMedia.Brushes.Transparent,
        BorderThickness = new Wpf.Thickness(0),
        FocusVisualStyle = null,
        Cursor = WpfInput.Cursors.Hand,
        Template = BuildRoundTemplate(8, PillBgBrush)
    };

    private static WpfControls.ControlTemplate BuildRoundTemplate(double radius, WpfMedia.Brush hoverBg)
    {
        var tpl = new WpfControls.ControlTemplate(typeof(WpfControls.Button));
        var border = new Wpf.FrameworkElementFactory(typeof(WpfControls.Border));
        border.Name = "bd";
        border.SetValue(WpfControls.Border.CornerRadiusProperty, new Wpf.CornerRadius(radius));
        border.SetBinding(WpfControls.Border.BackgroundProperty, new Wpf.Data.Binding("Background") { RelativeSource = new Wpf.Data.RelativeSource(Wpf.Data.RelativeSourceMode.TemplatedParent) });
        border.SetBinding(WpfControls.Border.PaddingProperty, new Wpf.Data.Binding("Padding") { RelativeSource = new Wpf.Data.RelativeSource(Wpf.Data.RelativeSourceMode.TemplatedParent) });
        var cp = new Wpf.FrameworkElementFactory(typeof(WpfControls.ContentPresenter));
        cp.SetBinding(WpfControls.ContentPresenter.HorizontalAlignmentProperty, new Wpf.Data.Binding("HorizontalContentAlignment") { RelativeSource = new Wpf.Data.RelativeSource(Wpf.Data.RelativeSourceMode.TemplatedParent) });
        cp.SetValue(WpfControls.ContentPresenter.VerticalAlignmentProperty, Wpf.VerticalAlignment.Center);
        border.AppendChild(cp);
        tpl.VisualTree = border;

        var trig = new Wpf.Trigger { Property = Wpf.UIElement.IsMouseOverProperty, Value = true };
        trig.Setters.Add(new Wpf.Setter(WpfControls.Border.BackgroundProperty, hoverBg, "bd"));
        tpl.Triggers.Add(trig);
        return tpl;
    }
}
