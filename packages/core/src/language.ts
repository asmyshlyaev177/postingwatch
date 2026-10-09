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

// Longest sample either detector needs — both are accurate well within this.
const MAX_SAMPLE_CHARS = 1200;

let cldPromise: Promise<LanguageIdentifier> | null = null;
function getCld(): Promise<LanguageIdentifier> {
  // Forces a prediction on short text, since the default 140-byte floor answers
  // 'und' for the short CJK postings this path exists to catch.
  cldPromise ??= loadModule().then((factory) => factory.create(0, MAX_SAMPLE_CHARS));
  return cldPromise;
}

// franc: trigram model. Accurate on long prose, unreliable below ~1000 chars.
export function classifyLanguage(
  text: string,
  url: string,
): { language: string; code: string } | null {
  const code = franc(text);
  if (code === 'und') {
    log(`[lang] franc undetermined ${url} (len=${text.length})`, 'debug');
    return null;
  }
  const language = ISO3_TO_NAME[code] ?? 'other';
  log(`[lang] franc ${url}: ${code} → ${language}`, 'debug');
  return { language, code: ISO3_TO_ISO1[code] ?? code };
}

// cld3: neural model. Stays accurate on short samples (a few hundred chars) and
// reports whether the prediction is reliable, so we can trust it or fail open.
async function classifyLanguageCld3(
  text: string,
  url: string,
): Promise<{ language: string; code: string } | null> {
  const cld = await getCld();
  const r = cld.findLanguage(text);
  if (!r.is_reliable || r.language === 'und') {
    log(`[lang] cld3 unreliable ${url} (${r.language} p=${r.probability.toFixed(2)})`, 'debug');
    return null;
  }
  // cld3 can suffix a script tag (e.g. "bg-Latn"); the base code is the language.
  const base = r.language.split('-')[0];
  const language = ISO1_TO_NAME[base] ?? 'other';
  log(`[lang] cld3 ${url}: ${r.language} → ${language} (p=${r.probability.toFixed(2)})`, 'debug');
  return { language, code: base };
}

// False only when a detector is confident of a non-allowed language; short or
// unsure fails open. `code` is set whenever one committed, for the drop badge.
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
  const text = sample.slice(0, MAX_SAMPLE_CHARS);
  const result =
    sample.length < config.languageMinChars
      ? await classifyLanguageCld3(text, url)
      : classifyLanguage(text, url);

  if (result === null) return { ok: true }; // undetermined / unreliable → fail open
  if (!result.language) return { ok: true };

  log(`[language] check response=${JSON.stringify(result)}`, 'debug');

  const allowedLc = new Set(allowed.map((s) => s.toLowerCase()));
  return { ok: allowedLc.has(result.language), code: result.code };
}
