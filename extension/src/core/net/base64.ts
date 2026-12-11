/**
 * Base64 for the request net: strict decoding of standard and URL-safe
 * base64, with or without padding, to bytes.
 */

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** A whole value that may be base64 (standard or URL-safe, 16+ chars). */
export const BASE64_VALUE = /^[A-Za-z0-9+/_-]{16,}={0,2}$/;

/** Strict base64 / base64url decoding to bytes; null if malformed. */
export function decodeBase64(token: string): Uint8Array | null {
  const text = token.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (text.length % 4 === 1) return null;
  const bytes = new Uint8Array(Math.floor((text.length * 6) / 8));
  let length = 0;
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) return null;
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[length] = (buffer >> bits) & 0xff;
      length += 1;
    }
  }
  return bytes.subarray(0, length);
}
