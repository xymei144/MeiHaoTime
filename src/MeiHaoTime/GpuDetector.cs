using Microsoft.Win32;

namespace MeiHaoTime;

public sealed record GpuInfo(
    string[] Gpus,
    bool HasNvidiaRtx,
    string NvidiaAdapterName,
    bool HasDedicatedGpu,
    string Summary);

public static class GpuDetector
{
    private static GpuInfo? _cached;
    private static readonly object _lock = new();

    public static GpuInfo Detect()
    {
        if (_cached != null) return _cached;
        lock (_lock)
        {
            if (_cached != null) return _cached;

            var list = new List<string>();
            string nvidiaName = "";
            bool hasRtx = false;
            bool hasDedicated = false;

            try
            {
                const string videoClassKey = @"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
                using var root = Registry.LocalMachine.OpenSubKey(videoClassKey);
                if (root != null)
                {
                    foreach (var subName in root.GetSubKeyNames())
                    {
                        if (subName.Equals("Properties", StringComparison.OrdinalIgnoreCase)) continue;
                        try
                        {
                            using var sub = root.OpenSubKey(subName);
                            var desc = sub?.GetValue("DriverDesc") as string;
                            if (string.IsNullOrWhiteSpace(desc)) continue;
                            if (desc.Contains("Virtual", StringComparison.OrdinalIgnoreCase) ||
                                desc.Contains("Remote", StringComparison.OrdinalIgnoreCase) ||
                                desc.Contains("Basic Display", StringComparison.OrdinalIgnoreCase))
                            {
                                continue;
                            }
                            if (!list.Contains(desc, StringComparer.OrdinalIgnoreCase))
                                list.Add(desc);

                            if (desc.Contains("NVIDIA", StringComparison.OrdinalIgnoreCase))
                            {
                                hasDedicated = true;
                                if (string.IsNullOrEmpty(nvidiaName))
                                    nvidiaName = desc;
                                if (desc.Contains("RTX", StringComparison.OrdinalIgnoreCase))
                                    hasRtx = true;
                            }
                            else if (desc.Contains("Radeon RX", StringComparison.OrdinalIgnoreCase) ||
                                     desc.Contains("Arc", StringComparison.OrdinalIgnoreCase))
                            {
                                hasDedicated = true;
                            }
                        }
                        catch { }
                    }
                }
            }
            catch { }

            string summary;
            if (hasRtx && !string.IsNullOrEmpty(nvidiaName))
                summary = $"{nvidiaName} · 支持 RTX 超分与视频 HDR";
            else if (list.Count > 0)
                summary = $"{string.Join(" / ", list)} · 通用着色器加速已就绪";
            else
                summary = "通用显卡渲染 · 内置轻量着色器已就绪";

            _cached = new GpuInfo(list.ToArray(), hasRtx, nvidiaName, hasDedicated, summary);
            return _cached;
        }
    }
}
