using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace MeiHaoTime;

public sealed class StoragePaths
{
    public string AppRoot { get; }
    public string WwwRoot { get; }
    public string DataRoot { get; }
    public string WebViewUserData { get; }
    public bool IsPortable { get; }
    public string ProxyCoreDir { get; }
    public string BundledProxyCorePath { get; }
    public string ActiveSpace { get; private set; } = "primary";

    public StoragePaths()
    {
        AppRoot = AppContext.BaseDirectory;
        WwwRoot = Path.Combine(AppRoot, "wwwroot");

        var hasPortableFlag = File.Exists(Path.Combine(AppRoot, "portable.flag"));
        var pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        var inProgramFiles = (!string.IsNullOrEmpty(pf) && AppRoot.StartsWith(pf, StringComparison.OrdinalIgnoreCase))
            || (!string.IsNullOrEmpty(pf86) && AppRoot.StartsWith(pf86, StringComparison.OrdinalIgnoreCase));

        if (hasPortableFlag || (!inProgramFiles && IsDirectoryWritable(AppRoot)))
        {
            IsPortable = true;
            DataRoot = Path.Combine(AppRoot, "data");
        }
        else
        {
            IsPortable = false;
            DataRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MeiHaoTime");
        }

        WebViewUserData = Path.Combine(DataRoot, "webview2");
        ProxyCoreDir = Path.Combine(DataRoot, "proxy-core");
        BundledProxyCorePath = Path.Combine(AppRoot, "proxy-core", "sing-box.exe");

        Directory.CreateDirectory(DataRoot);
        Directory.CreateDirectory(GetSpaceDir("primary"));
        Directory.CreateDirectory(GetSpaceDir("second"));
        Directory.CreateDirectory(GetDownloadsDir("primary"));
        Directory.CreateDirectory(GetDownloadsDir("second"));
        Directory.CreateDirectory(WebViewUserData);
        Directory.CreateDirectory(ProxyCoreDir);
    }

    private static bool IsDirectoryWritable(string dir)
    {
        try
        {
            var probe = Path.Combine(dir, $".write_probe_{Guid.NewGuid():N}.tmp");
            using (File.Create(probe, 1, FileOptions.DeleteOnClose)) { }
            return true;
        }
        catch
        {
            return false;
        }
    }

    public string GetSpaceDir(string? space = null)
    {
        var s = NormalizeSpace(space ?? ActiveSpace);
        var dir = Path.Combine(DataRoot, s);
        Directory.CreateDirectory(dir);
        return dir;
    }

    public string GetDownloadsDir(string? space = null)
    {
        var custom = ReadGlobalMeta("downloadDir_" + NormalizeSpace(space ?? ActiveSpace));
        if (!string.IsNullOrWhiteSpace(custom) && Directory.Exists(custom))
            return custom;
        var dir = Path.Combine(GetSpaceDir(space), "downloads");
        Directory.CreateDirectory(dir);
        return dir;
    }

    public void SetDownloadsDir(string path, string? space = null)
    {
        Directory.CreateDirectory(path);
        WriteGlobalMeta("downloadDir_" + NormalizeSpace(space ?? ActiveSpace), path);
    }

    public void SwitchSpace(string space)
    {
        ActiveSpace = NormalizeSpace(space);
        GetSpaceDir(ActiveSpace);
    }

    public string GetKeyFilePath(string key, string? space = null)
    {
        var safe = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key))).ToLowerInvariant()[..24];
        var clean = new string(key.Where(c => char.IsLetterOrDigit(c) || c == '_' || c == '-').Take(24).ToArray());
        var name = string.IsNullOrEmpty(clean) ? safe : $"{clean}_{safe[..8]}";
        return Path.Combine(GetSpaceDir(space), $"{name}.json");
    }

    public string? ReadKey(string key, string? space = null)
    {
        var file = GetKeyFilePath(key, space);
        return File.Exists(file) ? File.ReadAllText(file, Encoding.UTF8) : null;
    }

    public void WriteKey(string key, string jsonValue, string? space = null)
    {
        var file = GetKeyFilePath(key, space);
        File.WriteAllText(file, jsonValue, Encoding.UTF8);
    }

    public void RemoveKey(string key, string? space = null)
    {
        var file = GetKeyFilePath(key, space);
        if (File.Exists(file)) File.Delete(file);
    }

    private string MetaPath => Path.Combine(DataRoot, "host_meta.json");

    public string? ReadGlobalMeta(string key)
    {
        if (!File.Exists(MetaPath)) return null;
        try
        {
            var dict = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(MetaPath));
            return dict != null && dict.TryGetValue(key, out var val) ? val : null;
        }
        catch
        {
            return null;
        }
    }

    public void WriteGlobalMeta(string key, string value)
    {
        Dictionary<string, string> dict = new();
        if (File.Exists(MetaPath))
        {
            try
            {
                dict = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(MetaPath)) ?? new();
            }
            catch { }
        }
        dict[key] = value;
        File.WriteAllText(MetaPath, JsonSerializer.Serialize(dict, new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
    }

    public static string NormalizeSpace(string space)
        => string.Equals(space, "second", StringComparison.OrdinalIgnoreCase) ? "second" : "primary";
}
