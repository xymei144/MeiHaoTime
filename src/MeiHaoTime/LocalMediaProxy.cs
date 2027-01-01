using System.Collections.Concurrent;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Web;

namespace MeiHaoTime;

public sealed class LocalMediaProxy : IDisposable
{
    private readonly StoragePaths _paths;
    private readonly ProxyCoreManager? _proxyCore;
    private readonly HttpListener _listener = new();
    private readonly HttpClient _http;
    private readonly HttpClient _streamHttp;
    private readonly CancellationTokenSource _cts = new();
    private readonly ConcurrentDictionary<string, (string Manifest, string BaseUrl, string? HeadersB64)> _memoryHls = new();
    private readonly string _iconCacheDir;
    private string? _proxyUrl;
    private DateTime _proxyCheckedAt = DateTime.MinValue;
    private HttpClient? _proxyHttp;
    private string? _proxyHttpUrl;
    private readonly object _proxyHttpLock = new();

    public int Port { get; }
    public string BaseUrl => $"http://127.0.0.1:{Port}";

    public LocalMediaProxy(StoragePaths paths, ProxyCoreManager? proxyCore = null)
    {
        _paths = paths;
        _proxyCore = proxyCore;
        _iconCacheDir = Path.Combine(_paths.DataRoot, "icon-cache");
        Directory.CreateDirectory(_iconCacheDir);
        Port = FindFreePort();
        _listener.Prefixes.Add($"{BaseUrl}/");

        var handler = new HttpClientHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            AllowAutoRedirect = true,
            UseCookies = false,
            MaxConnectionsPerServer = 64,
            ServerCertificateCustomValidationCallback = (_, _, _, _) => true
        };
        _http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(12) };
        _streamHttp = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
    }

    private HttpClient GetOrCreateProxyClient(string proxyUrl)
    {
        lock (_proxyHttpLock)
        {
            if (_proxyHttp != null && string.Equals(_proxyHttpUrl, proxyUrl, StringComparison.OrdinalIgnoreCase))
                return _proxyHttp;
            _proxyHttp?.Dispose();
            var h = new HttpClientHandler
            {
                AutomaticDecompression = DecompressionMethods.All,
                AllowAutoRedirect = true,
                UseCookies = false,
                MaxConnectionsPerServer = 64,
                Proxy = new WebProxy(proxyUrl),
                UseProxy = true,
                ServerCertificateCustomValidationCallback = (_, _, _, _) => true
            };
            _proxyHttp = new HttpClient(h) { Timeout = Timeout.InfiniteTimeSpan };
            _proxyHttpUrl = proxyUrl;
            return _proxyHttp;
        }
    }

    public void Start()
    {
        _listener.Start();
        _ = Task.Run(() => AcceptLoopAsync(_cts.Token));
    }

    private static int FindFreePort()
    {
        using var l = new TcpListener(IPAddress.Loopback, 0);
        l.Start();
        return ((IPEndPoint)l.LocalEndpoint).Port;
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var ctx = await _listener.GetContextAsync().ConfigureAwait(false);
                _ = Task.Run(() => HandleRequestAsync(ctx), ct);
            }
            catch (HttpListenerException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch
            {
                // Ignore transient accept errors
            }
        }
    }

    private async Task HandleRequestAsync(HttpListenerContext ctx)
    {
        var req = ctx.Request;
        var res = ctx.Response;
        res.Headers["Access-Control-Allow-Origin"] = "*";
        res.Headers["Access-Control-Allow-Headers"] = "*";
        res.Headers["Access-Control-Allow-Methods"] = "GET, POST, HEAD, OPTIONS";

        if (req.HttpMethod == "OPTIONS")
        {
            res.StatusCode = 204;
            res.Close();
            return;
        }

        try
        {
            var path = req.Url?.AbsolutePath ?? "/";
            if (path == "/native-sync")
            {
                await HandleNativeSyncAsync(req, res).ConfigureAwait(false);
                return;
            }
            if (path == "/memory-hls")
            {
                await HandleMemoryHlsAsync(req, res).ConfigureAwait(false);
                return;
            }
            if (path == "/proxy")
            {
                await HandleProxyAsync(req, res).ConfigureAwait(false);
                return;
            }
            if (path == "/localfile")
            {
                await HandleLocalFileAsync(req, res).ConfigureAwait(false);
                return;
            }

            await HandleStaticAsync(path, res).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            try
            {
                res.StatusCode = 500;
                var bytes = Encoding.UTF8.GetBytes(ex.Message);
                await res.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
            }
            catch { }
            finally
            {
                try { res.Close(); } catch { }
            }
        }
    }

    private async Task HandleNativeSyncAsync(HttpListenerRequest req, HttpListenerResponse res)
    {
        using var sr = new StreamReader(req.InputStream, Encoding.UTF8);
        var body = await sr.ReadToEndAsync().ConfigureAwait(false);
        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        var method = root.GetProperty("method").GetString() ?? "";
        var p = root.TryGetProperty("params", out var pEl) ? pEl : default;

        object? result = method switch
        {
            "crypto.gzip" => HandleCryptoGzip(p),
            "crypto.rsa" => HandleCryptoRsa(p),
            "crypto.aesGcm" => HandleCryptoAesGcm(p),
            _ => null
        };

        var json = JsonSerializer.Serialize(new { ok = true, result });
        var buf = Encoding.UTF8.GetBytes(json);
        res.ContentType = "application/json; charset=utf-8";
        res.ContentLength64 = buf.Length;
        await res.OutputStream.WriteAsync(buf).ConfigureAwait(false);
        res.Close();
    }

    private static string HandleCryptoAesGcm(JsonElement p)
    {
        var text = p.TryGetProperty("text", out var tEl) ? tEl.GetString() ?? "" : "";
        var keyStr = p.TryGetProperty("key", out var kEl) ? kEl.GetString() ?? "" : "";
        var ivStr = p.TryGetProperty("iv", out var ivEl) ? ivEl.GetString() ?? "" : "";
        var decrypt = p.TryGetProperty("decrypt", out var dEl) && dEl.GetBoolean();
        var keyEnc = (p.TryGetProperty("keyEncoding", out var ke) ? ke.GetString() ?? "utf8" : "utf8").ToLowerInvariant();
        var ivEnc = (p.TryGetProperty("ivEncoding", out var ive) ? ive.GetString() ?? "utf8" : "utf8").ToLowerInvariant();
        var inEnc = (p.TryGetProperty("inputEncoding", out var ie) ? ie.GetString() ?? (decrypt ? "base64" : "utf8") : (decrypt ? "base64" : "utf8")).ToLowerInvariant();
        var outEnc = (p.TryGetProperty("outputEncoding", out var oe) ? oe.GetString() ?? (decrypt ? "utf8" : "base64") : (decrypt ? "utf8" : "base64")).ToLowerInvariant();

        static byte[] DecodeBytes(string val, string enc) => enc switch
        {
            "hex" => Convert.FromHexString(val.Replace(" ", "")),
            "base64" => Convert.FromBase64String(val),
            "latin1" => Encoding.Latin1.GetBytes(val),
            _ => Encoding.UTF8.GetBytes(val)
        };

        static string EncodeBytes(byte[] raw, string enc) => enc switch
        {
            "hex" => Convert.ToHexString(raw).ToLowerInvariant(),
            "base64" => Convert.ToBase64String(raw),
            "latin1" => Encoding.Latin1.GetString(raw),
            _ => Encoding.UTF8.GetString(raw)
        };

        var keyBytes = DecodeBytes(keyStr, keyEnc);
        var ivBytes = string.IsNullOrEmpty(ivStr) ? new byte[12] : DecodeBytes(ivStr, ivEnc);
        byte[]? aadBytes = null;
        if (p.TryGetProperty("aad", out var aadEl) && aadEl.ValueKind == JsonValueKind.String)
        {
            var aadStr = aadEl.GetString() ?? "";
            var aadEnc = (p.TryGetProperty("aadEncoding", out var ae) ? ae.GetString() ?? "utf8" : "utf8").ToLowerInvariant();
            aadBytes = DecodeBytes(aadStr, aadEnc);
        }

        using var gcm = new AesGcm(keyBytes, 16);
        if (decrypt)
        {
            var input = DecodeBytes(text, inEnc);
            if (input.Length < 16) throw new ArgumentException("AES-GCM cipher too short");
            int cipherLen = input.Length - 16;
            var cipher = input.AsSpan(0, cipherLen);
            var tag = input.AsSpan(cipherLen, 16);
            var plain = new byte[cipherLen];
            gcm.Decrypt(ivBytes, cipher, tag, plain, aadBytes);
            return EncodeBytes(plain, outEnc);
        }
        else
        {
            var plain = DecodeBytes(text, inEnc);
            var combined = new byte[plain.Length + 16];
            var cipher = combined.AsSpan(0, plain.Length);
            var tag = combined.AsSpan(plain.Length, 16);
            gcm.Encrypt(ivBytes, plain, cipher, tag, aadBytes);
            return EncodeBytes(combined, outEnc);
        }
    }

    private static string HandleCryptoGzip(JsonElement p)
    {
        var text = p.TryGetProperty("text", out var tEl) ? tEl.GetString() ?? "" : "";
        var inEnc = (p.TryGetProperty("inputEncoding", out var ie) ? ie.GetString() ?? "utf8" : "utf8").ToLowerInvariant();
        var outEnc = (p.TryGetProperty("outputEncoding", out var oe) ? oe.GetString() ?? "base64" : "base64").ToLowerInvariant();

        byte[] raw = inEnc switch
        {
            "base64" => Convert.FromBase64String(text),
            "hex" => Convert.FromHexString(text.Replace(" ", "")),
            "latin1" => Encoding.Latin1.GetBytes(text),
            _ => Encoding.UTF8.GetBytes(text)
        };

        using var ms = new MemoryStream();
        using (var gz = new GZipStream(ms, CompressionLevel.Optimal, leaveOpen: true))
        {
            gz.Write(raw, 0, raw.Length);
        }
        var compressed = ms.ToArray();
        return outEnc == "hex" ? Convert.ToHexString(compressed).ToLowerInvariant() : Convert.ToBase64String(compressed);
    }

    private static string HandleCryptoRsa(JsonElement p)
    {
        var keyText = (p.TryGetProperty("key", out var kEl) ? kEl.GetString() ?? "" : "").Trim();
        var text = p.TryGetProperty("text", out var tEl) ? tEl.GetString() ?? "" : "";
        var decrypt = p.TryGetProperty("decrypt", out var dEl) && dEl.GetBoolean();
        var inEnc = (p.TryGetProperty("inputEncoding", out var ie) ? ie.GetString() ?? (decrypt ? "base64" : "utf8") : (decrypt ? "base64" : "utf8")).ToLowerInvariant();
        var outEnc = (p.TryGetProperty("outputEncoding", out var oe) ? oe.GetString() ?? (decrypt ? "utf8" : "base64") : (decrypt ? "utf8" : "base64")).ToLowerInvariant();

        using var rsa = RSA.Create();
        if (keyText.Contains("-----BEGIN"))
        {
            rsa.ImportFromPem(keyText);
        }
        else
        {
            var cleanKey = Convert.FromBase64String(string.Concat(keyText.Where(c => !char.IsWhiteSpace(c))));
            if (decrypt)
            {
                try { rsa.ImportPkcs8PrivateKey(cleanKey, out _); }
                catch { rsa.ImportRSAPrivateKey(cleanKey, out _); }
            }
            else
            {
                try { rsa.ImportSubjectPublicKeyInfo(cleanKey, out _); }
                catch { rsa.ImportRSAPublicKey(cleanKey, out _); }
            }
        }

        int keyBytes = rsa.KeySize / 8;
        if (decrypt)
        {
            var cipher = inEnc == "hex" ? Convert.FromHexString(text.Replace(" ", "")) : Convert.FromBase64String(text);
            using var ms = new MemoryStream();
            for (int off = 0; off < cipher.Length; off += keyBytes)
            {
                int len = Math.Min(keyBytes, cipher.Length - off);
                var block = rsa.Decrypt(cipher.AsSpan(off, len).ToArray(), RSAEncryptionPadding.Pkcs1);
                ms.Write(block, 0, block.Length);
            }
            var plain = ms.ToArray();
            return outEnc == "base64" ? Convert.ToBase64String(plain) : Encoding.UTF8.GetString(plain);
        }
        else
        {
            byte[] plain = inEnc switch
            {
                "base64" => Convert.FromBase64String(text),
                "hex" => Convert.FromHexString(text.Replace(" ", "")),
                _ => Encoding.UTF8.GetBytes(text)
            };
            int maxBlock = Math.Max(1, keyBytes - 11);
            using var ms = new MemoryStream();
            for (int off = 0; off < plain.Length; off += maxBlock)
            {
                int len = Math.Min(maxBlock, plain.Length - off);
                var block = rsa.Encrypt(plain.AsSpan(off, len).ToArray(), RSAEncryptionPadding.Pkcs1);
                ms.Write(block, 0, block.Length);
            }
            var cipher = ms.ToArray();
            return outEnc == "hex" ? Convert.ToHexString(cipher).ToLowerInvariant() : Convert.ToBase64String(cipher);
        }
    }

    private async Task HandleMemoryHlsAsync(HttpListenerRequest req, HttpListenerResponse res)
    {
        if (req.HttpMethod == "POST")
        {
            using var sr = new StreamReader(req.InputStream, Encoding.UTF8);
            var body = await sr.ReadToEndAsync().ConfigureAwait(false);
            using var doc = JsonDocument.Parse(body);
            var manifest = doc.RootElement.GetProperty("manifest").GetString() ?? "";
            var baseUrl = doc.RootElement.GetProperty("baseUrl").GetString() ?? "";
            var reqId = doc.RootElement.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.String
                ? (idEl.GetString() ?? "").Trim()
                : "";
            string? hdrB64 = null;
            if (doc.RootElement.TryGetProperty("headers", out var hEl) && hEl.ValueKind == JsonValueKind.Object)
                hdrB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(hEl.GetRawText()));

            var id = string.IsNullOrEmpty(reqId) ? Guid.NewGuid().ToString("N")[..12] : reqId;
            _memoryHls[id] = (manifest, baseUrl, hdrB64);
            var json = JsonSerializer.Serialize(new { id, url = $"{BaseUrl}/memory-hls?id={id}" });
            var outBytes = Encoding.UTF8.GetBytes(json);
            res.ContentType = "application/json; charset=utf-8";
            res.ContentLength64 = outBytes.Length;
            await res.OutputStream.WriteAsync(outBytes).ConfigureAwait(false);
            res.Close();
            return;
        }

        var query = HttpUtility.ParseQueryString(req.Url?.Query ?? "");
        var memId = query["id"] ?? "";
        if (!_memoryHls.TryGetValue(memId, out var entry))
        {
            res.StatusCode = 404;
            res.Close();
            return;
        }
        var rewritten = RewriteM3u8(entry.Manifest, entry.BaseUrl, entry.HeadersB64);
        var buf = Encoding.UTF8.GetBytes(rewritten);
        res.Headers["Cache-Control"] = "no-store, no-cache";
        res.ContentType = "application/vnd.apple.mpegurl; charset=utf-8";
        res.ContentLength64 = buf.Length;
        await res.OutputStream.WriteAsync(buf).ConfigureAwait(false);
        res.Close();
    }

    private async Task HandleStaticAsync(string reqPath, HttpListenerResponse res)
    {
        var rel = reqPath.TrimStart('/');
        if (string.IsNullOrEmpty(rel)) rel = "index.html";
        rel = rel.Replace('/', Path.DirectorySeparatorChar);
        var full = Path.GetFullPath(Path.Combine(_paths.WwwRoot, rel));

        if (!full.StartsWith(Path.GetFullPath(_paths.WwwRoot), StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            res.StatusCode = 404;
            res.Close();
            return;
        }

        res.ContentType = GetMimeType(full);
        res.Headers["Cache-Control"] = "no-store, no-cache, must-revalidate";
        res.Headers["Pragma"] = "no-cache";
        res.Headers["Expires"] = "0";
        var bytes = await File.ReadAllBytesAsync(full).ConfigureAwait(false);
        res.ContentLength64 = bytes.Length;
        await res.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
        res.Close();
    }

    private async Task<string?> GetLocalProxyAsync()
    {
        var sidecarUrl = _proxyCore?.ActiveProxyUrl;
        if (!string.IsNullOrWhiteSpace(sidecarUrl)) return sidecarUrl;
        if ((DateTime.UtcNow - _proxyCheckedAt).TotalSeconds < 60) return _proxyUrl;
        string? found = null;
        try
        {
            var sys = WebRequest.GetSystemWebProxy();
            var probe = new Uri("https://www.google.com");
            var pu = sys.GetProxy(probe);
            if (pu != null && !pu.Host.Equals(probe.Host, StringComparison.OrdinalIgnoreCase))
                found = pu.GetLeftPart(UriPartial.Authority);
        }
        catch { }

        if (string.IsNullOrEmpty(found))
        {
            foreach (var port in new[] { 7890, 7897, 10809, 10808, 1080, 20171 })
            {
                try
                {
                    using var tcp = new TcpClient();
                    using var cts = new CancellationTokenSource(180);
                    await tcp.ConnectAsync("127.0.0.1", port, cts.Token).ConfigureAwait(false);
                    if (tcp.Connected)
                    {
                        bool isSocks5 = false;
                        try
                        {
                            var stream = tcp.GetStream();
                            await stream.WriteAsync(new byte[] { 0x05, 0x01, 0x00 }, cts.Token).ConfigureAwait(false);
                            var buf = new byte[2];
                            var n = await stream.ReadAsync(buf, 0, 2, cts.Token).ConfigureAwait(false);
                            isSocks5 = n >= 2 && buf[0] == 0x05;
                        }
                        catch { }
                        found = isSocks5 ? $"socks5://127.0.0.1:{port}" : $"http://127.0.0.1:{port}";
                        break;
                    }
                }
                catch { }
            }
        }
        _proxyUrl = found;
        _proxyCheckedAt = DateTime.UtcNow;
        return found;
    }

    private async Task HandleProxyAsync(HttpListenerRequest req, HttpListenerResponse res)
    {
        var query = HttpUtility.ParseQueryString(req.Url?.Query ?? "");
        var targetUrl = query["url"];
        if (string.IsNullOrWhiteSpace(targetUrl))
        {
            res.StatusCode = 400;
            res.Close();
            return;
        }

        var headersJson = query["headers"];
        var decodeB64 = query["decode"];
        var forceDirect = query["direct"] == "1";
        var isIconCache = string.Equals(query["cache"], "icon", StringComparison.OrdinalIgnoreCase);
        string? iconBinPath = null;
        string? iconMetaPath = null;
        if (isIconCache)
        {
            var cacheKey = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{targetUrl}|{headersJson ?? ""}"))).Substring(0, 32).ToLowerInvariant();
            iconBinPath = Path.Combine(_iconCacheDir, cacheKey + ".bin");
            iconMetaPath = Path.Combine(_iconCacheDir, cacheKey + ".meta");
            if (File.Exists(iconBinPath))
            {
                try
                {
                    var fi = new FileInfo(iconBinPath);
                    if (fi.Length > 0)
                    {
                        var cachedBytes = await File.ReadAllBytesAsync(iconBinPath).ConfigureAwait(false);
                        var ct = File.Exists(iconMetaPath)
                            ? (await File.ReadAllTextAsync(iconMetaPath).ConfigureAwait(false)).Trim()
                            : "image/png";
                        res.StatusCode = 200;
                        res.ContentType = string.IsNullOrWhiteSpace(ct) ? "image/png" : ct;
                        res.Headers["Cache-Control"] = "public, max-age=2592000, immutable";
                        res.ContentLength64 = cachedBytes.Length;
                        await res.OutputStream.WriteAsync(cachedBytes).ConfigureAwait(false);
                        res.Close();
                        return;
                    }
                }
                catch { }
            }
        }
        HttpRequestMessage BuildMsg()
        {
            var m = new HttpRequestMessage(HttpMethod.Get, targetUrl);
            m.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
            if (!string.IsNullOrWhiteSpace(req.Headers["Range"]))
                m.Headers.TryAddWithoutValidation("Range", req.Headers["Range"]);
            if (!string.IsNullOrWhiteSpace(headersJson))
            {
                try
                {
                    var decoded = Encoding.UTF8.GetString(Convert.FromBase64String(headersJson));
                    var hdrs = JsonSerializer.Deserialize<Dictionary<string, string>>(decoded);
                    if (hdrs != null)
                    {
                        foreach (var kv in hdrs)
                        {
                            m.Headers.Remove(kv.Key);
                            m.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
                        }
                    }
                }
                catch { }
            }
            return m;
        }

        HttpResponseMessage? upstream = null;
        try
        {
            var sidecarUrl = _proxyCore?.ActiveProxyUrl;
            var forceSidecar = !forceDirect && !string.IsNullOrWhiteSpace(sidecarUrl) && string.Equals(_proxyCore?.RoutingMode, "global", StringComparison.OrdinalIgnoreCase);
            if (forceSidecar)
            {
                var pClient = GetOrCreateProxyClient(sidecarUrl!);
                using var msg = BuildMsg();
                using var headCts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                upstream = await pClient.SendAsync(msg, HttpCompletionOption.ResponseHeadersRead, headCts.Token).ConfigureAwait(false);
            }
            else
            {
                try
                {
                    using var msg = BuildMsg();
                    using var headCts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                    upstream = await _streamHttp.SendAsync(msg, HttpCompletionOption.ResponseHeadersRead, headCts.Token).ConfigureAwait(false);
                }
                catch { }
            }

            if (!forceDirect && (upstream == null || (!upstream.IsSuccessStatusCode && upstream.StatusCode != HttpStatusCode.NotFound)))
            {
                var lp = await GetLocalProxyAsync().ConfigureAwait(false);
                if (!string.IsNullOrWhiteSpace(lp))
                {
                    var pClient = GetOrCreateProxyClient(lp);
                    using var msg2 = BuildMsg();
                    using var headCts2 = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                    var pRes = await pClient.SendAsync(msg2, HttpCompletionOption.ResponseHeadersRead, headCts2.Token).ConfigureAwait(false);
                    if (pRes.IsSuccessStatusCode || upstream == null)
                    {
                        upstream?.Dispose();
                        upstream = pRes;
                    }
                    else
                    {
                        pRes.Dispose();
                    }
                }
            }

            if (upstream == null)
            {
                res.StatusCode = 502;
                res.Close();
                return;
            }

            res.StatusCode = (int)upstream.StatusCode;
            if (upstream.Content.Headers.ContentType != null)
                res.ContentType = upstream.Content.Headers.ContentType.ToString();
            if (upstream.Content.Headers.ContentRange != null)
                res.Headers["Content-Range"] = upstream.Content.Headers.ContentRange.ToString();
            if (upstream.Headers.AcceptRanges.Count > 0)
                res.Headers["Accept-Ranges"] = string.Join(", ", upstream.Headers.AcceptRanges);

            var contentType = res.ContentType ?? "";
            if (contentType.Contains("mpegurl", StringComparison.OrdinalIgnoreCase) ||
                targetUrl.Contains(".m3u8", StringComparison.OrdinalIgnoreCase))
            {
                var effectiveUrl = upstream.RequestMessage?.RequestUri?.ToString() ?? targetUrl;
                var text = await upstream.Content.ReadAsStringAsync().ConfigureAwait(false);
                var adFilter = query["adFilter"] == "1";
                var rewritten = RewriteM3u8(text, effectiveUrl, headersJson, adFilter, forceDirect);
                var buf = Encoding.UTF8.GetBytes(rewritten);
                res.Headers["Cache-Control"] = "no-store, no-cache";
                res.ContentType = "application/vnd.apple.mpegurl; charset=utf-8";
                res.ContentLength64 = buf.Length;
                await res.OutputStream.WriteAsync(buf).ConfigureAwait(false);
                res.Close();
                return;
            }

            if (!string.IsNullOrWhiteSpace(decodeB64) && upstream.IsSuccessStatusCode)
            {
                var rawBytes = await upstream.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                var outBytes = TryDecodeEncryptedImage(rawBytes, decodeB64);
                res.ContentType = DetectImageMime(outBytes) ?? (string.IsNullOrWhiteSpace(res.ContentType) ? "image/jpeg" : res.ContentType);
                res.Headers["Cache-Control"] = "public, max-age=86400";
                res.ContentLength64 = outBytes.Length;
                await res.OutputStream.WriteAsync(outBytes).ConfigureAwait(false);
                res.Close();
                return;
            }

            if (isIconCache && upstream.IsSuccessStatusCode &&
                !contentType.Contains("mpegurl", StringComparison.OrdinalIgnoreCase) &&
                !targetUrl.Contains(".m3u8", StringComparison.OrdinalIgnoreCase))
            {
                var bytes = await upstream.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                if (bytes.Length > 0 && bytes.Length <= 2 * 1024 * 1024 &&
                    !contentType.Contains("text/html", StringComparison.OrdinalIgnoreCase) &&
                    iconBinPath != null && iconMetaPath != null)
                {
                    try
                    {
                        await File.WriteAllBytesAsync(iconBinPath, bytes).ConfigureAwait(false);
                        await File.WriteAllTextAsync(iconMetaPath, string.IsNullOrWhiteSpace(res.ContentType) ? "image/png" : res.ContentType).ConfigureAwait(false);
                    }
                    catch { }
                }
                res.Headers["Cache-Control"] = "public, max-age=2592000, immutable";
                res.ContentLength64 = bytes.Length;
                await res.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
                res.Close();
                return;
            }

            if (upstream.Content.Headers.ContentLength.HasValue)
                res.ContentLength64 = upstream.Content.Headers.ContentLength.Value;

            await using var stream = await upstream.Content.ReadAsStreamAsync().ConfigureAwait(false);
            await stream.CopyToAsync(res.OutputStream).ConfigureAwait(false);
            res.Close();
        }
        finally
        {
            upstream?.Dispose();
        }
    }

    private string RewriteM3u8(string content, string baseUrl, string? headersJson, bool adFilter = false, bool forceDirect = false)
    {
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var baseUri))
            return content;

        var hdrPart = string.IsNullOrWhiteSpace(headersJson) ? "" : $"&headers={Uri.EscapeDataString(headersJson)}";
        if (forceDirect) hdrPart += "&direct=1";
        var lines = content.Replace("\r\n", "\n").Split('\n');
        var sb = new StringBuilder();
        bool inDiscontinuityBlock = false;
        var blockBuf = new List<string>();
        int segCountInBlock = 0;

        void FlushBlock()
        {
            foreach (var b in blockBuf) sb.AppendLine(b);
            blockBuf.Clear();
            segCountInBlock = 0;
        }

        foreach (var raw in lines)
        {
            var line = raw.Trim();
            if (adFilter && line == "#EXT-X-DISCONTINUITY")
            {
                if (!inDiscontinuityBlock)
                {
                    inDiscontinuityBlock = true;
                    blockBuf.Clear();
                    segCountInBlock = 0;
                    continue;
                }
                else
                {
                    // Short discontinuity block (<= 6 segments) is treated as inserted ad
                    if (segCountInBlock > 0 && segCountInBlock <= 6)
                    {
                        blockBuf.Clear();
                        segCountInBlock = 0;
                    }
                    else
                    {
                        sb.AppendLine("#EXT-X-DISCONTINUITY");
                        FlushBlock();
                    }
                    inDiscontinuityBlock = false;
                    continue;
                }
            }

            string outLine = line;
            if (!string.IsNullOrEmpty(line))
            {
                if (line.StartsWith("#"))
                {
                    if (line.Contains("URI=\""))
                    {
                        var idx = line.IndexOf("URI=\"", StringComparison.Ordinal);
                        var end = line.IndexOf('"', idx + 5);
                        if (end > idx + 5)
                        {
                            var relUri = line[(idx + 5)..end];
                            if (Uri.TryCreate(baseUri, relUri, out var absUri))
                            {
                                var proxied = $"{BaseUrl}/proxy?url={Uri.EscapeDataString(absUri.ToString())}{hdrPart}";
                                outLine = line[..(idx + 5)] + proxied + line[end..];
                            }
                        }
                    }
                }
                else
                {
                    if (inDiscontinuityBlock) segCountInBlock++;
                    if (Uri.TryCreate(baseUri, line, out var segUri))
                        outLine = $"{BaseUrl}/proxy?url={Uri.EscapeDataString(segUri.ToString())}{hdrPart}";
                }
            }

            if (inDiscontinuityBlock) blockBuf.Add(outLine);
            else sb.AppendLine(outLine);
        }
        if (blockBuf.Count > 0) FlushBlock();
        return sb.ToString();
    }

    private static async Task HandleLocalFileAsync(HttpListenerRequest req, HttpListenerResponse res)
    {
        var query = HttpUtility.ParseQueryString(req.Url?.Query ?? "");
        var filePath = query["path"];
        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
        {
            res.StatusCode = 404;
            res.Close();
            return;
        }

        var fi = new FileInfo(filePath);
        res.ContentType = GetMimeType(filePath);
        res.Headers["Accept-Ranges"] = "bytes";

        var rangeHeader = req.Headers["Range"];
        if (!string.IsNullOrWhiteSpace(rangeHeader) && rangeHeader.StartsWith("bytes="))
        {
            var parts = rangeHeader[6..].Split('-');
            long start = long.TryParse(parts[0], out var s) ? s : 0;
            long end = parts.Length > 1 && long.TryParse(parts[1], out var e) ? Math.Min(e, fi.Length - 1) : fi.Length - 1;
            long len = Math.Max(0, end - start + 1);

            res.StatusCode = 206;
            res.Headers["Content-Range"] = $"bytes {start}-{end}/{fi.Length}";
            res.ContentLength64 = len;

            await using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            fs.Seek(start, SeekOrigin.Begin);
            var buffer = new byte[65536];
            long remaining = len;
            while (remaining > 0)
            {
                int read = await fs.ReadAsync(buffer.AsMemory(0, (int)Math.Min(buffer.Length, remaining))).ConfigureAwait(false);
                if (read <= 0) break;
                await res.OutputStream.WriteAsync(buffer.AsMemory(0, read)).ConfigureAwait(false);
                remaining -= read;
            }
            res.Close();
            return;
        }

        res.ContentLength64 = fi.Length;
        await using var fullFs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        await fullFs.CopyToAsync(res.OutputStream).ConfigureAwait(false);
        res.Close();
    }

    private static string? DetectImageMime(byte[] data)
    {
        if (data.Length >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF) return "image/jpeg";
        if (data.Length >= 4 && data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47) return "image/png";
        if (data.Length >= 4 && data[0] == 0x47 && data[1] == 0x49 && data[2] == 0x46 && data[3] == 0x38) return "image/gif";
        if (data.Length >= 12 && data[0] == 0x52 && data[1] == 0x49 && data[2] == 0x46 && data[3] == 0x46
            && data[8] == 0x57 && data[9] == 0x45 && data[10] == 0x42 && data[11] == 0x50) return "image/webp";
        return null;
    }

    private static byte[] TryDecodeEncryptedImage(byte[] rawBytes, string decodeB64)
    {
        if (rawBytes.Length < 16 || DetectImageMime(rawBytes) != null) return rawBytes;
        try
        {
            var json = Encoding.UTF8.GetString(Convert.FromBase64String(decodeB64));
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            var alg = root.TryGetProperty("algorithm", out var aEl) ? aEl.GetString() : "";
            if (!string.Equals(alg, "aes-cbc", StringComparison.OrdinalIgnoreCase)) return rawBytes;
            var keyHex = root.TryGetProperty("key", out var kEl) ? (kEl.GetString() ?? "") : "";
            var ivHex = root.TryGetProperty("iv", out var iEl) ? (iEl.GetString() ?? "") : "";
            var pad = root.TryGetProperty("padding", out var pEl) ? (pEl.GetString() ?? "pkcs7") : "pkcs7";
            var key = Convert.FromHexString(keyHex);
            var iv = Convert.FromHexString(ivHex);

            using var aes = Aes.Create();
            aes.Key = key;
            aes.IV = iv;
            aes.Mode = CipherMode.CBC;

            if (string.Equals(pad, "none", StringComparison.OrdinalIgnoreCase))
            {
                aes.Padding = PaddingMode.None;
                int aligned = rawBytes.Length - (rawBytes.Length % 16);
                if (aligned <= 0) return rawBytes;
                using var dec = aes.CreateDecryptor();
                var decAligned = dec.TransformFinalBlock(rawBytes, 0, aligned);
                if (aligned == rawBytes.Length) return decAligned;
                var combined = new byte[rawBytes.Length];
                Buffer.BlockCopy(decAligned, 0, combined, 0, decAligned.Length);
                Buffer.BlockCopy(rawBytes, aligned, combined, aligned, rawBytes.Length - aligned);
                return combined;
            }
            aes.Padding = PaddingMode.PKCS7;
            using var decPkcs = aes.CreateDecryptor();
            return decPkcs.TransformFinalBlock(rawBytes, 0, rawBytes.Length);
        }
        catch
        {
            return rawBytes;
        }
    }

    private static string GetMimeType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".html" or ".htm" => "text/html; charset=utf-8",
        ".js" or ".mjs" => "application/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".webp" => "image/webp",
        ".ico" => "image/x-icon",
        ".woff2" => "font/woff2",
        ".mp4" => "video/mp4",
        ".webm" => "video/webm",
        ".mp3" => "audio/mpeg",
        ".m3u8" => "application/vnd.apple.mpegurl",
        ".txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream"
    };

    public void Dispose()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { }
        try { _listener.Close(); } catch { }
        _http.Dispose();
        _streamHttp.Dispose();
    }
}
