using System.Text.RegularExpressions;

namespace MeiHaoTime;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        RepairNestedWwwroot();
        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm());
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
