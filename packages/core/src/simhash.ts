import { hammingDistance as _hammingDistance } from '@nlptools/distance';

// Salted FNV-1a, for independent 32-bit hashes of one token. The library's
// SimHasher({ bits: 128 }) emits four copies of a 32-bit hash: JS `<<` wraps.
function fnv1aSalted(str: string, salt: number): number {
  let hash = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

// Produces a 128-bit hash by combining 4 independent salted FNV-1a hashes.
function hash128(token: string): bigint {
  const h0 = BigInt(fnv1aSalted(token, 0x00000000));
  const h1 = BigInt(fnv1aSalted(token, 0x9e3779b9));
  const h2 = BigInt(fnv1aSalted(token, 0x6c62272e));
  const h3 = BigInt(fnv1aSalted(token, 0x811c9dc5));
  return h0 | (h1 << 32n) | (h2 << 64n) | (h3 << 96n);
}

// Raw tokens make a board's re-typesetting (curly quotes, CAPS headings, inlined
// hrefs) read as new words — one posting scored 12/128 against its own copy.
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * A 128-bit SimHash as 32 hex chars. Word-level tokens keep a reposted job with
 * minor wording changes within Hamming distance 6 of 128.
 */
export function computeSimhash(text: string): string {
  const tokens = tokenize(text);
  if (tokens.length === 0) return '0'.repeat(32);

  const v = new Float64Array(128);
  for (const token of tokens) {
    const h = hash128(token);
    for (let i = 0; i < 128; i++) {
      if (h & (1n << BigInt(i))) v[i] += 1;
      else v[i] -= 1;
    }
  }

  let fingerprint = 0n;
  for (let i = 0; i < 128; i++) {
    if (v[i] > 0) fingerprint |= 1n << BigInt(i);
  }
  return fingerprint.toString(16).padStart(32, '0');
}

/** Count differing bits between two 32-char hex SimHash strings (0–128). */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== 32 || b.length !== 32) return 128;
  return Number(_hammingDistance(BigInt('0x' + a), BigInt('0x' + b)));
}
