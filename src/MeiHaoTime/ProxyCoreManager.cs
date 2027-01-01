using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace MeiHaoTime;

public sealed class ProxyCoreManager : IDisposable
{
    private readonly StoragePaths _paths;
    private readonly object _lock = new();
    private readonly ConcurrentQueue<string> _logs = new();
    private Process? _proc;
    private IntPtr _jobHandle = IntPtr.Zero;
    private int _port = 17890;
    private string _mode = "off"; // smart | global | off
    private bool _running;
    private string? _lastError;

    public string RoutingMode => _mode;
    public int Port => _port;
    public string? ActiveProxyUrl => (_running && _mode != "off" && _proc is { HasExited: false })
        ? $"http://127.0.0.1:{_port}"
        : null;

    public ProxyCoreManager(StoragePaths paths)
    {
        _paths = paths;
        InitJobObject();
    }

    public string? ResolveCoreExePath()
    {
        var userCore = Path.Combine(_paths.ProxyCoreDir, "sing-box.exe");
        if (File.Exists(userCore)) return userCore;
        if (File.Exists(_paths.BundledProxyCorePath)) return _paths.BundledProxyCorePath;
        return null;
    }

    public object GetStatus()
    {
        var corePath = ResolveCoreExePath();
        var alive = _running && _proc is { HasExited: false };
        if (_running && !alive) _running = false;
        return new
        {
            installed = !string.IsNullOrEmpty(corePath),
            corePath = corePath ?? Path.Combine(_paths.ProxyCoreDir, "sing-box.exe"),
            running = alive,
            port = _port,
            mode = _mode,
            proxyUrl = alive ? $"http://127.0.0.1:{_port}" : null,
            lastError = _lastError,
            isPortable = _paths.IsPortable,
            dataRoot = _paths.DataRoot,
            logs = _logs.ToArray()
        };
    }

    public async Task<object> StartAsync(string configJson, int port, string mode)
    {
        var coreExe = ResolveCoreExePath();
        if (string.IsNullOrEmpty(coreExe) || !File.Exists(coreExe))
        {
            _lastError = "未安装 sing-box 内核，请先一键下载或导入本地内核";
            _running = false;
            return GetStatus();
        }

        Stop();
        _port = Math.Clamp(port, 1024, 65535);
        _mode = string.IsNullOrWhiteSpace(mode) ? "smart" : mode.Trim().ToLowerInvariant();
        _lastError = null;
        while (_logs.TryDequeue(out _)) { }

        var cfgPath = Path.Combine(_paths.ProxyCoreDir, "config.json");
        await File.WriteAllTextAsync(cfgPath, configJson, new UTF8Encoding(false)).ConfigureAwait(false);

        var psi = new ProcessStartInfo
        {
            FileName = coreExe,
            Arguments = $"run -c \"{cfgPath}\"",
            WorkingDirectory = _paths.ProxyCoreDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };

        var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
        proc.OutputDataReceived += (_, e) => { if (!string.IsNullOrEmpty(e.Data)) AppendLog(e.Data); };
        proc.ErrorDataReceived += (_, e) => { if (!string.IsNullOrEmpty(e.Data)) AppendLog(e.Data); };

        try
        {
            if (!proc.Start())
            {
                _lastError = "无法启动 sing-box 进程";
                return GetStatus();
            }
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
            if (_jobHandle != IntPtr.Zero)
                AssignProcessToJobObject(_jobHandle, proc.Handle);

            lock (_lock)
            {
                _proc = proc;
            }

            // 轮询等待本地端口就绪
            var sw = Stopwatch.StartNew();
            bool ready = false;
            while (sw.ElapsedMilliseconds < 4000)
            {
                if (proc.HasExited)
                {
                    _lastError = $"sing-box 启动失败（退出码 {proc.ExitCode}）：" + string.Join(" | ", _logs.TakeLast(3));
                    _running = false;
                    return GetStatus();
                }
                try
                {
                    using var tcp = new TcpClient();
                    using var cts = new CancellationTokenSource(200);
                    await tcp.ConnectAsync("127.0.0.1", _port, cts.Token).ConfigureAwait(false);
                    if (tcp.Connected)
                    {
                        ready = true;
                        break;
                    }
                }
                catch { }
                await Task.Delay(120).ConfigureAwait(false);
            }

            _running = ready && !proc.HasExited;
            if (!_running && string.IsNullOrEmpty(_lastError))
                _lastError = "sing-box 启动超时，本地端口未就绪";
        }
        catch (Exception ex)
        {
            _lastError = ex.Message;
            _running = false;
        }

        return GetStatus();
    }

    public void Stop()
    {
        lock (_lock)
        {
            _running = false;
            if (_proc != null)
            {
                try
                {
                    if (!_proc.HasExited)
                        _proc.Kill(true);
                }
                catch { }
                try { _proc.Dispose(); } catch { }
                _proc = null;
            }
        }
    }

    public void ImportLocalCore(string sourcePath)
    {
        if (string.IsNullOrWhiteSpace(sourcePath) || !File.Exists(sourcePath))
            throw new FileNotFoundException("所选内核文件不存在", sourcePath);
        Stop();
        var dst = Path.Combine(_paths.ProxyCoreDir, "sing-box.exe");
        File.Copy(sourcePath, dst, overwrite: true);
        _lastError = null;
    }

    public async Task<object> DownloadCoreAsync(string? proxyUrl, CancellationToken ct)
    {
        Stop();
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

        using var http = new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(3) };
        http.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", "MeiHaoTime-CoreInstaller/1.0");

        string? releaseJson = null;
        string[] metaUrls =
        {
            "https://api.github.com/repos/SagerNet/sing-box/releases/latest",
            "https://gh-proxy.com/https://api.github.com/repos/SagerNet/sing-box/releases/latest"
        };

        foreach (var mu in metaUrls)
        {
            try
            {
                releaseJson = await http.GetStringAsync(mu, ct).ConfigureAwait(false);
                if (!string.IsNullOrWhiteSpace(releaseJson)) break;
            }
            catch { }
        }

        if (string.IsNullOrWhiteSpace(releaseJson))
            throw new InvalidOperationException("无法获取 sing-box 最新版本信息，请检查网络或使用「导入本地内核」");

        string? assetUrl = null;
        using (var doc = JsonDocument.Parse(releaseJson))
        {
            if (doc.RootElement.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
            {
                foreach (var a in assets.EnumerateArray())
                {
                    var name = a.TryGetProperty("name", out var nEl) ? nEl.GetString() ?? "" : "";
                    if (name.EndsWith("-windows-amd64.zip", StringComparison.OrdinalIgnoreCase) &&
                        !name.Contains("fips", StringComparison.OrdinalIgnoreCase))
                    {
                        assetUrl = a.TryGetProperty("browser_download_url", out var uEl) ? uEl.GetString() : null;
                        if (!string.IsNullOrWhiteSpace(assetUrl)) break;
                    }
                }
            }
        }

        if (string.IsNullOrWhiteSpace(assetUrl))
            throw new InvalidOperationException("未在官方 Release 中找到 windows-amd64.zip 安装包");

        var tmpZip = Path.Combine(_paths.ProxyCoreDir, $"sing-box-dl-{Guid.NewGuid():N}.zip");
        try
        {
            string[] dlCandidates = string.IsNullOrWhiteSpace(proxyUrl)
                ? new[] { $"https://gh-proxy.com/{assetUrl}", assetUrl }
                : new[] { assetUrl, $"https://gh-proxy.com/{assetUrl}" };

            bool downloaded = false;
            Exception? lastEx = null;
            foreach (var dlUrl in dlCandidates)
            {
                try
                {
                    using var res = await http.GetAsync(dlUrl, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
                    res.EnsureSuccessStatusCode();
                    await using var fs = File.Create(tmpZip);
                    await res.Content.CopyToAsync(fs, ct).ConfigureAwait(false);
                    downloaded = new FileInfo(tmpZip).Length > 1024 * 1024;
                    if (downloaded) break;
                }
                catch (Exception ex) { lastEx = ex; }
            }

            if (!downloaded)
                throw lastEx ?? new InvalidOperationException("sing-box 内核下载失败");

            using var archive = ZipFile.OpenRead(tmpZip);
            var exeEntry = archive.Entries.FirstOrDefault(e =>
                e.Name.Equals("sing-box.exe", StringComparison.OrdinalIgnoreCase));
            if (exeEntry == null)
                throw new InvalidOperationException("压缩包内未找到 sing-box.exe");

            var targetExe = Path.Combine(_paths.ProxyCoreDir, "sing-box.exe");
            exeEntry.ExtractToFile(targetExe, overwrite: true);
            _lastError = null;
        }
        finally
        {
            try { if (File.Exists(tmpZip)) File.Delete(tmpZip); } catch { }
        }

        return GetStatus();
    }

    public async Task<Dictionary<string, int>> TestNodesTcpAsync(List<(string Id, string Server, int Port)> nodes, int timeoutMs = 2500)
    {
        var results = new ConcurrentDictionary<string, int>();
        using var sem = new SemaphoreSlim(10, 10);
        var tasks = nodes.Select(async n =>
        {
            await sem.WaitAsync().ConfigureAwait(false);
            try
            {
                if (string.IsNullOrWhiteSpace(n.Server) || n.Port <= 0 || n.Port > 65535)
                {
                    results[n.Id] = -1;
                    return;
                }
                var sw = Stopwatch.StartNew();
                using var tcp = new TcpClient();
                using var cts = new CancellationTokenSource(timeoutMs);
                await tcp.ConnectAsync(n.Server.Trim(), n.Port, cts.Token).ConfigureAwait(false);
                sw.Stop();
                results[n.Id] = tcp.Connected ? Math.Max(1, (int)sw.ElapsedMilliseconds) : -1;
            }
            catch
            {
                results[n.Id] = -1;
            }
            finally
            {
                sem.Release();
            }
        });
        await Task.WhenAll(tasks).ConfigureAwait(false);
        return new Dictionary<string, int>(results);
    }

    private void AppendLog(string line)
    {
        _logs.Enqueue(line);
        while (_logs.Count > 30) _logs.TryDequeue(out _);
    }

    private void InitJobObject()
    {
        try
        {
            _jobHandle = CreateJobObject(IntPtr.Zero, null);
            if (_jobHandle == IntPtr.Zero) return;
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION
            {
                BasicLimitInformation = new JOBOBJECT_BASIC_LIMIT_INFORMATION
                {
                    LimitFlags = 0x2000 // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                }
            };
            int len = Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>();
            IntPtr ptr = Marshal.AllocHGlobal(len);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                SetInformationJobObject(_jobHandle, 9, ptr, (uint)len);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }
        catch
        {
            _jobHandle = IntPtr.Zero;
        }
    }

    public void Dispose()
    {
        Stop();
        if (_jobHandle != IntPtr.Zero)
        {
            try { CloseHandle(_jobHandle); } catch { }
            _jobHandle = IntPtr.Zero;
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string? lpName);

    [DllImport("kernel32.dll")]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll")]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr hObject);

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }
}
