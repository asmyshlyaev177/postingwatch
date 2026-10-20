import { loadModule, type LanguageIdentifier } from 'cld3-asm';
import { franc } from 'franc';
import { data as francData } from 'franc/data.js';
import { expressions as francExpressions } from 'franc/expressions.js';
import { iso6393 } from 'iso-639-3';
import { config } from './config.js';
import { log } from './debug.js';

const ISO3_TO_NAME: Record<string, string> = Object.fromEntries(
  iso6393.map((l) => [l.iso6393, l.name.toLowerCase()]),
);
// franc uses 'cmn' for Mandarin; iso-639-3 lists it as 'zho', so alias both
ISO3_TO_NAME['cmn'] = 'chinese';

// cld3 reports ISO-639-1 (2-letter) codes; map those to the same lowercase
// language names the allow-list uses. Only entries that have a 2-letter code.
const ISO1_TO_NAME: Record<string, string> = Object.fromEntries(
  iso6393.filter((l) => l.iso6391).map((l) => [l.iso6391 as string, l.name.toLowerCase()]),
);

// cld3 reports Hebrew as 'iw', the code ISO 639-1 retired for 'he'.
ISO1_TO_NAME['iw'] = ISO1_TO_NAME['he'];

// Short code for the drop badge. Languages with no 2-letter code keep franc's.
const ISO3_TO_ISO1: Record<string, string> = Object.fromEntries(
  iso6393.filter((l) => l.iso6391).map((l) => [l.iso6393, l.iso6391 as string]),
);
ISO3_TO_ISO1['cmn'] = 'zh';

/**
 * Every language a detector here can name, for the settings allow-list: franc's
 * trigram models and its single-language scripts, plus what cld3 can report.
 */
export function supportedLanguages(): string[] {
  const codes = new Set(Object.values(francData).flatMap((group) => Object.keys(group)));
  // The rest of the keys are script names ('Latin', 'Cyrillic'), not languages.
  for (const key of Object.keys(francExpressions)) {
    if (/^[a-z]{3}$/.test(key)) codes.add(key);
  }
  const names = iso6393
    .filter((l) => codes.has(l.iso6393) || l.iso6391)
    .map((l) => l.name)
    .filter((name) => !name.includes('('));
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

// Below this no detector is trustworthy: cld3 calls "Frontend Engineer" Dutch
// with reliable=true. A real sample is a description, so this guards the absurd.
const MIN_SAMPLE_CHARS = 40;

// Longest sample cld3 needs; it only sees text under languageMinChars anyway.
const CLD3_MAX_CHARS = 1200;

// franc reads only its first 2048 chars, so an English site template outvoted the
// posting below it; 1024 is its reliability floor, and finer windows bound a template closer.
const FRANC_WINDOW_CHARS = 1024;
// ~2 ms per window, sync: bounds the event-loop stall on a long page-text fallback.
const FRANC_MAX_CHARS = 10_000;

let cldPromise: Promise<LanguageIdentifier> | null = null;
function getCld(): Promise<LanguageIdentifier> {
  // Forces a prediction on short text, since the default 140-byte floor answers
  // 'und' for the short CJK postings this path exists to catch.
  cldPromise ??= loadModule().then((factory) => factory.create(0, CLD3_MAX_CHARS));
  return cldPromise;
}

type LanguageShare = { language: string; code: string; chars: number };

// franc: trigram model. Accurate on long prose, unreliable below ~1000 chars.
// Characters per language across the windows, largest first; empty when undetermined.
export function classifyLanguage(text: string, url: string): LanguageShare[] {
  const sample = text.slice(0, FRANC_MAX_CHARS);
  const charsByCode = new Map<string, number>();
  for (let start = 0; start < sample.length; start += FRANC_WINDOW_CHARS) {
    const window = sample.slice(start, start + FRANC_WINDOW_CHARS);
    const code = franc(window);
    if (code !== 'und') charsByCode.set(code, (charsByCode.get(code) ?? 0) + window.length);
  }
  const shares = [...charsByCode]
    .sort((a, b) => b[1] - a[1])
    .map(([code, chars]) => ({
      language: ISO3_TO_NAME[code] ?? 'other',
      code: ISO3_TO_ISO1[code] ?? code,
      chars,
    }));
  const summary = shares.map((s) => `${s.code}:${s.chars}`).join(' ') || 'undetermined';
  log(`[lang] franc ${url} (len=${text.length}): ${summary}`, 'debug');
  return shares;
}

// cld3: neural model. Stays accurate on short samples (a few hundred chars) and
// reports whether the prediction is reliable, so we can trust it or fail open.
async function classifyLanguageCld3(text: string, url: string): Promise<LanguageShare[]> {
  const cld = await getCld();
  const r = cld.findLanguage(text);
  if (!r.is_reliable || r.language === 'und') {
    log(`[lang] cld3 unreliable ${url} (${r.language} p=${r.probability.toFixed(2)})`, 'debug');
    return [];
  }
  // cld3 can suffix a script tag (e.g. "bg-Latn"); the base code is the language.
  const base = r.language.split('-')[0];
  const language = ISO1_TO_NAME[base] ?? 'other';
  log(`[lang] cld3 ${url}: ${r.language} → ${language} (p=${r.probability.toFixed(2)})`, 'debug');
  return [{ language, code: base, chars: text.length }];
}

// A bilingual posting is readable, so only text mostly outside the allow-list drops.
// Stored postings 2026-10-20: EN/FR bilinguals ~0.4 English, English site templates ~0.2.
const MIN_ALLOWED_SHARE = 1 / 3;

// False when allowed languages cover under a third of what a detector committed to;
// short or unsure fails open. `code` is set whenever one committed, for the drop badge.
export async function isAllowedLanguage(
  raw: string,
  url: string,
): Promise<{ ok: boolean; code?: string }> {
  const allowed = config.allowedLanguages;
  if (allowed.length === 0) return { ok: true };

  const sample = raw.trim();
  if (sample.length < MIN_SAMPLE_CHARS) return { ok: true };

  log(`[language] check lang=${allowed.join(',')} len=${sample.length}`, 'debug');

  // Short samples go to cld3 (accurate on short text); longer samples to franc
  // (accurate on long prose and synchronous, so no WASM for the common case).
  const shares =
    sample.length < config.languageMinChars
      ? await classifyLanguageCld3(sample.slice(0, CLD3_MAX_CHARS), url)
      : classifyLanguage(sample, url);
  if (shares.length === 0) return { ok: true }; // undetermined / unreliable → fail open

  const allowedLc = new Set(allowed.map((s) => s.toLowerCase()));
  const isAllowedShare = (s: LanguageShare) => allowedLc.has(s.language);
  const total = shares.reduce((sum, s) => sum + s.chars, 0);
  const allowedChars = shares.filter(isAllowedShare).reduce((sum, s) => sum + s.chars, 0);
  const ok = allowedChars / total >= MIN_ALLOWED_SHARE;
  const badge = ok ? shares[0] : shares.find((s) => !isAllowedShare(s));
  return { ok, code: badge?.code };
}
