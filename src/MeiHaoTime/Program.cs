using System.IO.Pipes;
using System.Text;
using System.Text.RegularExpressions;

namespace MeiHaoTime;

internal static class Program
{
    private const string SingleInstanceMutexName = @"Local\MeiHaoTime_SingleInstance_v1";
    private const string WakeupPipeName = "MeiHaoTime_Wakeup_Pipe_v1";

    [STAThread]
    private static void Main(string[] args)
    {
        bool allowMulti = args.Any(a => string.Equals(a, "--allow-multi", StringComparison.OrdinalIgnoreCase));
        Mutex? instanceMutex = null;
        if (!allowMulti)
        {
            instanceMutex = new Mutex(true, SingleInstanceMutexName, out bool createdNew);
            if (!createdNew)
            {
                instanceMutex.Dispose();
                TryWakeExistingInstance();
                return;
            }
        }

        try
        {
            RepairNestedWwwroot();
            ApplicationConfiguration.Initialize();
            var mainForm = new MainForm();
            using var pipeCts = new CancellationTokenSource();
            StartWakeupPipeListener(mainForm, pipeCts.Token);
            Application.Run(mainForm);
            pipeCts.Cancel();
        }
        finally
        {
            if (instanceMutex != null)
            {
                try { instanceMutex.ReleaseMutex(); } catch { }
                instanceMutex.Dispose();
            }
        }
    }

    private static void TryWakeExistingInstance()
    {
        try
        {
            using var client = new NamedPipeClientStream(".", WakeupPipeName, PipeDirection.Out);
            client.Connect(1500);
            var bytes = Encoding.UTF8.GetBytes("WAKEUP\n");
            client.Write(bytes, 0, bytes.Length);
            client.Flush();
        }
        catch { }
    }

    private static void StartWakeupPipeListener(MainForm form, CancellationToken ct)
    {
        _ = Task.Run(async () =>
        {
            while (!ct.IsCancellationRequested)
            {
                try
                {
                    using var server = new NamedPipeServerStream(
                        WakeupPipeName,
                        PipeDirection.In,
                        1,
                        PipeTransmissionMode.Byte,
                        PipeOptions.Asynchronous);
                    await server.WaitForConnectionAsync(ct).ConfigureAwait(false);
                    var buf = new byte[64];
                    _ = await server.ReadAsync(buf, 0, buf.Length, ct).ConfigureAwait(false);
                    if (!form.IsDisposed && form.IsHandleCreated)
                    {
                        form.BeginInvoke(() => form.BringToFrontFromTray());
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch
                {
                    await Task.Delay(200, ct).ConfigureAwait(false);
                }
            }
        }, ct);
    }

    private sealed record WwwCandidate(string Dir, Version Ver, DateTime MtimeUtc);

    /// <summary>
    /// 启动自愈：低版本旧更新器覆盖 wwwroot 时会将其套娃复制到 wwwroot\wwwroot\（甚至多层套娃）。
    /// 启动时扫描所有层级的 app\core\state.js 版本号，选出最新版本覆盖回顶层 wwwroot\ 并清除嵌套脏目录。
    /// </summary>
    private static void RepairNestedWwwroot()
    {
        var baseDir = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var rootWww = Path.Combine(baseDir, "wwwroot");
        var nested = Path.Combine(rootWww, "wwwroot");
        if (!Directory.Exists(nested)) return;

        var logs = new List<string> { $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] 检测到嵌套目录: {nested}" };
        try
        {
            var candidates = new List<WwwCandidate>();
            var cur = rootWww;
            for (int depth = 0; depth < 8 && Directory.Exists(cur); depth++)
            {
                if (File.Exists(Path.Combine(cur, "index.html")))
                {
                    var (ver, mtime) = ReadFrontendVersion(cur);
                    candidates.Add(new WwwCandidate(cur, ver, mtime));
                    logs.Add($"  layer[{depth}] dir={cur} ver={ver} mtime={mtime:O}");
                }
                cur = Path.Combine(cur, "wwwroot");
            }

            if (candidates.Count > 0)
            {
                var best = candidates
                    .OrderByDescending(c => c.Ver)
                    .ThenByDescending(c => c.MtimeUtc)
                    .First();
                logs.Add($"  选中最优层: dir={best.Dir} ver={best.Ver}");

                if (!string.Equals(best.Dir, rootWww, StringComparison.OrdinalIgnoreCase))
                {
                    CopyDirectoryOverwriteWithRetry(best.Dir, rootWww, skipNestedWwwroot: true);
                    logs.Add("  已覆盖扶正至顶层 wwwroot");
                }
            }

            DeleteDirectoryWithRetry(nested);
            logs.Add($"  已清理嵌套目录: existsAfter={!Directory.Exists(nested)}");
        }
        catch (Exception ex)
        {
            logs.Add($"  自愈异常: {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            try
            {
                var dataDir = Path.Combine(baseDir, "data");
                Directory.CreateDirectory(dataDir);
                File.AppendAllLines(Path.Combine(dataDir, "update_repair.log"), logs);
            }
            catch { }
        }
    }

    private static (Version Ver, DateTime MtimeUtc) ReadFrontendVersion(string wwwDir)
    {
        try
        {
            var statePath = Path.Combine(wwwDir, "app", "core", "state.js");
            if (!File.Exists(statePath)) return (new Version(0, 0, 0), DateTime.MinValue);
            var text = File.ReadAllText(statePath);
            var m = Regex.Match(text, @"version\s*:\s*['""](\d+\.\d+\.\d+)['""]");
            var ver = m.Success && Version.TryParse(m.Groups[1].Value, out var parsed)
                ? parsed
                : new Version(0, 0, 0);
            return (ver, File.GetLastWriteTimeUtc(statePath));
        }
        catch
        {
            return (new Version(0, 0, 0), DateTime.MinValue);
        }
    }

    private static void CopyDirectoryOverwriteWithRetry(string sourceDir, string targetDir, bool skipNestedWwwroot)
    {
        Directory.CreateDirectory(targetDir);
        foreach (var file in Directory.EnumerateFiles(sourceDir))
        {
            var destFile = Path.Combine(targetDir, Path.GetFileName(file));
            for (int attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    File.Copy(file, destFile, overwrite: true);
                    break;
                }
                catch when (attempt < 2)
                {
                    Thread.Sleep(150);
                }
            }
        }
        foreach (var dir in Directory.EnumerateDirectories(sourceDir))
        {
            var name = Path.GetFileName(dir);
            if (skipNestedWwwroot && string.Equals(name, "wwwroot", StringComparison.OrdinalIgnoreCase))
                continue;
            CopyDirectoryOverwriteWithRetry(dir, Path.Combine(targetDir, name), skipNestedWwwroot: false);
        }
    }

    private static void DeleteDirectoryWithRetry(string dir)
    {
        for (int attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                if (Directory.Exists(dir)) Directory.Delete(dir, true);
                return;
            }
            catch when (attempt < 2)
            {
                Thread.Sleep(150);
            }
        }
    }
}
