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

    /// <summary>
    /// 启动自愈：低版本旧更新器在覆盖 wwwroot 时会将其套娃复制到 wwwroot\wwwroot\。
    /// 启动时自动将最深层的新版 wwwroot 覆盖回顶层 wwwroot\ 并删除嵌套脏目录。
    /// </summary>
    private static void RepairNestedWwwroot()
    {
        try
        {
            var baseDir = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            var rootWww = Path.Combine(baseDir, "wwwroot");
            var nested = Path.Combine(rootWww, "wwwroot");
            if (!Directory.Exists(nested)) return;

            // 若经历多次旧版更新，逐层找到最深层的有效 wwwroot
            var newest = nested;
            while (true)
            {
                var deeper = Path.Combine(newest, "wwwroot");
                if (Directory.Exists(deeper) && File.Exists(Path.Combine(deeper, "index.html")))
                    newest = deeper;
                else
                    break;
            }

            if (File.Exists(Path.Combine(newest, "index.html")))
            {
                CopyDirectoryOverwrite(newest, rootWww, skipNestedWwwroot: true);
            }

            if (Directory.Exists(nested))
            {
                Directory.Delete(nested, true);
            }
        }
        catch { }
    }

    private static void CopyDirectoryOverwrite(string sourceDir, string targetDir, bool skipNestedWwwroot)
    {
        Directory.CreateDirectory(targetDir);
        foreach (var file in Directory.EnumerateFiles(sourceDir))
        {
            var destFile = Path.Combine(targetDir, Path.GetFileName(file));
            File.Copy(file, destFile, overwrite: true);
        }
        foreach (var dir in Directory.EnumerateDirectories(sourceDir))
        {
            var name = Path.GetFileName(dir);
            if (skipNestedWwwroot && string.Equals(name, "wwwroot", StringComparison.OrdinalIgnoreCase))
                continue;
            CopyDirectoryOverwrite(dir, Path.Combine(targetDir, name), skipNestedWwwroot: false);
        }
    }
}
