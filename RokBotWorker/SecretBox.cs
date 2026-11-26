using System.Security.Cryptography;
using System.Text;

namespace RokBotWorker;

/// <summary>
/// Bot passwords as the site stores them: base64( nonce[12] || tag[16] || ciphertext ),
/// AES-256-GCM, no associated data. PHP: openssl_encrypt('aes-256-gcm', ..., OPENSSL_RAW_DATA).
/// </summary>
public sealed class SecretBox(byte[] key)
{
    private const int NonceLen = 12, TagLen = 16;

    public string Decrypt(string blob)
    {
        var raw = Convert.FromBase64String(blob);
        if (raw.Length < NonceLen + TagLen) throw new CryptographicException("Ciphertext too short.");
        var nonce = raw.AsSpan(0, NonceLen);
        var tag = raw.AsSpan(NonceLen, TagLen);
        var cipher = raw.AsSpan(NonceLen + TagLen);
        var plain = new byte[cipher.Length];
        using var gcm = new AesGcm(key, TagLen);
        gcm.Decrypt(nonce, cipher, tag, plain);
        return Encoding.UTF8.GetString(plain);
    }

    /// <summary>Same format; used only by tests to prove the round trip.</summary>
    public string Encrypt(string plain)
    {
        var nonce = RandomNumberGenerator.GetBytes(NonceLen);
        var data = Encoding.UTF8.GetBytes(plain);
        var cipher = new byte[data.Length];
        var tag = new byte[TagLen];
        using var gcm = new AesGcm(key, TagLen);
        gcm.Encrypt(nonce, data, cipher, tag);
        return Convert.ToBase64String([.. nonce, .. tag, .. cipher]);
    }
}
