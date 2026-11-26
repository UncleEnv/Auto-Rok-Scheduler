<?php
declare(strict_types=1);

/*
 * Bot-site passwords must be readable by the worker (it signs in with them), so they are
 * encrypted, not hashed: AES-256-GCM with the key in config.json (outside the web root).
 * Format, shared with RokBotWorker: base64( nonce[12] || tag[16] || ciphertext ), no AAD.
 */

function secret_key(): string
{
    $k = base64_decode(config()['secret_key'] ?? '', true);
    if ($k === false || strlen($k) !== 32) throw new RuntimeException('secret_key in config.json must be 32 bytes, base64.');
    return $k;
}

function encrypt_secret(string $plain): string
{
    $nonce = random_bytes(12);
    $tag = '';
    $ct = openssl_encrypt($plain, 'aes-256-gcm', secret_key(), OPENSSL_RAW_DATA, $nonce, $tag, '', 16);
    if ($ct === false) throw new RuntimeException('Encryption failed.');
    return base64_encode($nonce . $tag . $ct);
}

function decrypt_secret(string $enc): ?string
{
    $raw = base64_decode($enc, true);
    if ($raw === false || strlen($raw) < 28) return null;
    $pt = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', secret_key(), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16));
    return $pt === false ? null : $pt;
}
