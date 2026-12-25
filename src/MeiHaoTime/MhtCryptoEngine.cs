using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;

namespace MeiHaoTime;

internal static class MhtCryptoEngine
{
    private const byte FormatVersion = 0x01;
    private const int HeaderSize = 93;
    private const int TagSize = 16;

    // 4-part obfuscated seed shards (byte-identical with MhtSourceTool)
    private static readonly byte[] P0 = [0x39, 0xA8, 0x71, 0xC4, 0x5E, 0x12, 0x8F, 0x67, 0xD3, 0x4B, 0x90, 0x26, 0xE1, 0x0D, 0x7A, 0xB5];
    private static readonly byte[] P1 = [0xC2, 0x19, 0x6E, 0x84, 0x37, 0xF0, 0x45, 0xA1, 0x9B, 0x2D, 0x58, 0xE7, 0x10, 0x63, 0xD8, 0x4C];
    private static readonly byte[] P2 = [0x77, 0xE3, 0x2A, 0x91, 0x48, 0x0F, 0xB6, 0x5C, 0x1E, 0x85, 0xC9, 0x34, 0x60, 0xFA, 0x23, 0x9D];
    private static readonly byte[] P3 = [0x8A, 0x51, 0xDF, 0x06, 0xB2, 0x79, 0x3E, 0xC8, 0x44, 0xF1, 0x17, 0x6B, 0x95, 0x0A, 0xE4, 0x32];

    private static void DeriveMasterKey(Span<byte> masterKey)
    {
        Span<byte> seed = stackalloc byte[32];
        try
        {
            for (int i = 0; i < 16; i++)
            {
                seed[i] = (byte)((P0[i] ^ 0x5A) ^ (P2[(i * 7 + 3) & 15] ^ (byte)(i * 19)));
                seed[i + 16] = (byte)((P1[i] ^ 0xA3) ^ (P3[(i * 5 + 11) & 15] + (byte)(i * 13)));
            }
            Rfc2898DeriveBytes.Pbkdf2(
                seed,
                "MeiHaoTime.MHT3.MasterSalt"u8,
                masterKey,
                10000,
                HashAlgorithmName.SHA256);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(seed);
        }
    }

    public static string DecryptV3(byte[] src)
    {
        if (src.Length < HeaderSize + TagSize + 1)
            throw new InvalidDataException("加密模块格式或长度无效");
        if (src[0] != 0x4D || src[1] != 0x48 || src[2] != 0x54 || src[3] != 0x33 || src[4] != FormatVersion)
            throw new InvalidDataException("不是有效的 MHT3 加密模块");

        var salt = src.AsSpan(5, 16);
        var wrapNonce = src.AsSpan(21, 12);
        var wrappedKey = src.AsSpan(33, 32);
        var wrapTag = src.AsSpan(65, 16);
        var dataNonce = src.AsSpan(81, 12);
        var dataCipher = src.AsSpan(HeaderSize, src.Length - HeaderSize - TagSize);
        var dataTag = src.AsSpan(src.Length - TagSize, TagSize);

        Span<byte> masterKey = stackalloc byte[32];
        Span<byte> wrapKey = stackalloc byte[32];
        Span<byte> fileKey = stackalloc byte[32];
        Span<byte> wrapAad = stackalloc byte[21];
        Span<byte> dataAad = stackalloc byte[5];
        var compressed = new byte[dataCipher.Length];

        try
        {
            DeriveMasterKey(masterKey);
            HKDF.DeriveKey(HashAlgorithmName.SHA256, masterKey, wrapKey, salt, "MHTJS3-WRAP-V1"u8);

            wrapAad[0] = 0x4D; wrapAad[1] = 0x48; wrapAad[2] = 0x54; wrapAad[3] = 0x33; wrapAad[4] = FormatVersion;
            salt.CopyTo(wrapAad[5..]);

            using (var wrapGcm = new AesGcm(wrapKey, TagSize))
                wrapGcm.Decrypt(wrapNonce, wrappedKey, wrapTag, fileKey, wrapAad);

            dataAad[0] = 0x4D; dataAad[1] = 0x48; dataAad[2] = 0x54; dataAad[3] = 0x33; dataAad[4] = FormatVersion;
            using (var dataGcm = new AesGcm(fileKey, TagSize))
                dataGcm.Decrypt(dataNonce, dataCipher, dataTag, compressed, dataAad);

            using var msIn = new MemoryStream(compressed, writable: false);
            using var gz = new GZipStream(msIn, CompressionMode.Decompress);
            using var msOut = new MemoryStream();
            gz.CopyTo(msOut);
            return Encoding.UTF8.GetString(msOut.ToArray());
        }
        finally
        {
            CryptographicOperations.ZeroMemory(masterKey);
            CryptographicOperations.ZeroMemory(wrapKey);
            CryptographicOperations.ZeroMemory(fileKey);
            CryptographicOperations.ZeroMemory(compressed);
        }
    }
}
