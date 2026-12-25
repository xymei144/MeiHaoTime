using System.Diagnostics;
using System.Runtime.InteropServices;

namespace MeiHaoTime;

public static class LosslessScalingService
{
    private static readonly object _sync = new();
    private static bool _isActive;
    private static string _activeHotkey = "Ctrl+Alt+S";

    private const uint INPUT_KEYBOARD = 1;
    private const uint KEYEVENTF_KEYUP = 0x0002;

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    public static bool IsActive
    {
        get { lock (_sync) return _isActive; }
    }

    public static object Detect(string? configuredPath = null)
    {
        var path = ResolveExePath(configuredPath);
        bool running = false;
        try { running = Process.GetProcessesByName("LosslessScaling").Length > 0; } catch { }
        return new
        {
            found = !string.IsNullOrEmpty(path),
            path = path ?? "",
            running,
            active = IsActive
        };
    }

    public static string? ResolveExePath(string? configuredPath)
    {
        if (!string.IsNullOrWhiteSpace(configuredPath) && File.Exists(configuredPath))
            return configuredPath;

        try
        {
            foreach (var proc in Process.GetProcessesByName("LosslessScaling"))
            {
                try
                {
                    var fn = proc.MainModule?.FileName;
                    if (!string.IsNullOrEmpty(fn) && File.Exists(fn)) return fn;
                }
                catch { }
            }
        }
        catch { }

        var directCandidates = new List<string>
        {
            @"D:\Games\Lossless Scaling 3.2.2\LosslessScaling.exe",
            @"D:\Games\Lossless Scaling\LosslessScaling.exe",
            @"C:\Program Files (x86)\Steam\steamapps\common\Lossless Scaling\LosslessScaling.exe",
            @"D:\SteamLibrary\steamapps\common\Lossless Scaling\LosslessScaling.exe",
            @"E:\SteamLibrary\steamapps\common\Lossless Scaling\LosslessScaling.exe"
        };
        foreach (var c in directCandidates)
        {
            if (File.Exists(c)) return c;
        }

        try
        {
            foreach (var drive in DriveInfo.GetDrives())
            {
                if (!drive.IsReady || drive.DriveType != DriveType.Fixed) continue;
                var gamesDir = Path.Combine(drive.RootDirectory.FullName, "Games");
                if (Directory.Exists(gamesDir))
                {
                    foreach (var dir in Directory.GetDirectories(gamesDir, "Lossless Scaling*"))
                    {
                        var exe = Path.Combine(dir, "LosslessScaling.exe");
                        if (File.Exists(exe)) return exe;
                    }
                }
                var steamExe = Path.Combine(drive.RootDirectory.FullName, "SteamLibrary", "steamapps", "common", "Lossless Scaling", "LosslessScaling.exe");
                if (File.Exists(steamExe)) return steamExe;
            }
        }
        catch { }

        return null;
    }

    public static async Task<object> ToggleAsync(Form ownerForm, string? configuredPath, string? hotkey, bool enable)
    {
        var hk = string.IsNullOrWhiteSpace(hotkey) ? "Ctrl+Alt+S" : hotkey.Trim();

        if (!enable)
        {
            bool wasActive;
            string prevHk;
            lock (_sync)
            {
                wasActive = _isActive;
                prevHk = _activeHotkey;
                _isActive = false;
            }
            if (wasActive)
            {
                ActivateAndSendHotkey(ownerForm, prevHk);
            }
            return new { ok = true, active = false, path = ResolveExePath(configuredPath) ?? "" };
        }

        var exePath = ResolveExePath(configuredPath);
        if (string.IsNullOrEmpty(exePath))
        {
            return new
            {
                ok = false,
                active = false,
                needConfig = true,
                message = "未检测到 Lossless Scaling，请在设置中选择 LosslessScaling.exe"
            };
        }

        bool isRunning = false;
        try { isRunning = Process.GetProcessesByName("LosslessScaling").Length > 0; } catch { }
        if (!isRunning)
        {
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = exePath,
                    WorkingDirectory = Path.GetDirectoryName(exePath) ?? "",
                    UseShellExecute = true,
                    WindowStyle = ProcessWindowStyle.Minimized
                });
                await Task.Delay(1200).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                return new { ok = false, active = false, message = $"启动小黄鸭失败：{ex.Message}" };
            }
        }

        await Task.Delay(150).ConfigureAwait(false);
        ActivateAndSendHotkey(ownerForm, hk);

        lock (_sync)
        {
            _isActive = true;
            _activeHotkey = hk;
        }
        return new { ok = true, active = true, path = exePath };
    }

    public static void StopIfActive(Form? ownerForm)
    {
        bool wasActive;
        string prevHk;
        lock (_sync)
        {
            wasActive = _isActive;
            prevHk = _activeHotkey;
            _isActive = false;
        }
        if (wasActive && ownerForm != null && !ownerForm.IsDisposed)
        {
            ActivateAndSendHotkey(ownerForm, prevHk);
        }
    }

    private static void ActivateAndSendHotkey(Form ownerForm, string hotkey)
    {
        try
        {
            if (ownerForm.IsDisposed) return;
            if (ownerForm.InvokeRequired)
            {
                ownerForm.Invoke(() =>
                {
                    if (!ownerForm.IsDisposed)
                    {
                        ownerForm.Activate();
                        SetForegroundWindow(ownerForm.Handle);
                    }
                });
            }
            else
            {
                ownerForm.Activate();
                SetForegroundWindow(ownerForm.Handle);
            }
        }
        catch { }

        var keys = ParseHotkey(hotkey);
        if (keys.Count == 0) return;

        var inputs = new List<INPUT>(keys.Count * 2);
        foreach (var vk in keys)
            inputs.Add(MakeKeyInput(vk, false));
        for (int i = keys.Count - 1; i >= 0; i--)
            inputs.Add(MakeKeyInput(keys[i], true));

        SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf<INPUT>());
    }

    private static INPUT MakeKeyInput(ushort vk, bool keyUp) => new()
    {
        type = INPUT_KEYBOARD,
        u = new InputUnion
        {
            ki = new KEYBDINPUT
            {
                wVk = vk,
                wScan = 0,
                dwFlags = keyUp ? KEYEVENTF_KEYUP : 0,
                time = 0,
                dwExtraInfo = IntPtr.Zero
            }
        }
    };

    private static List<ushort> ParseHotkey(string hotkey)
    {
        var result = new List<ushort>();
        foreach (var raw in hotkey.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var token = raw.ToUpperInvariant();
            switch (token)
            {
                case "CTRL":
                case "CONTROL":
                    result.Add(0x11); break; // VK_CONTROL
                case "ALT":
                case "MENU":
                    result.Add(0x12); break; // VK_MENU
                case "SHIFT":
                    result.Add(0x10); break; // VK_SHIFT
                case "WIN":
                    result.Add(0x5B); break; // VK_LWIN
                default:
                    if (token.Length == 1 && char.IsLetterOrDigit(token[0]))
                    {
                        result.Add((ushort)token[0]);
                    }
                    else if (token.StartsWith("F") && int.TryParse(token[1..], out int fNum) && fNum is >= 1 and <= 12)
                    {
                        result.Add((ushort)(0x70 + fNum - 1));
                    }
                    break;
            }
        }
        if (result.Count == 0)
        {
            result.Add(0x11);
            result.Add(0x12);
            result.Add((ushort)'S');
        }
        return result;
    }
}
