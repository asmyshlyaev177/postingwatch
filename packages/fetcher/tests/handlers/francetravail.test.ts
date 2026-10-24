import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { pageParseOf } from '#src/handler-health.js';
import { getHandler } from '#src/handlers/index.js';
import { francetravailHandler } from '#src/handlers/francetravail.js';
import { DETAIL_SOURCE, type CachedPosting } from '#src/handlers/types.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so employer names are mocks. The list is the search below; the
// posting is one page (its served shell) and one offer JSON, the two requests a read makes.
const SEARCH =
  'https://candidat.francetravail.fr/offres/recherche?motsCles=frontend&offresPartenaires=true&tri=1';
const POSTING = 'https://candidat.francetravail.fr/offres/recherche/detail/74213672';
const OFFER_API = 'https://candidat.francetravail.fr/api-descriptifoffre/offre/74213672';
const offer = (): Record<string, unknown> => JSON.parse(fixture('francetravail-offer.json'));

const describedPage = (description: string) =>
  `<html><head><meta content="${description}" name="description"></head><body></body></html>`;

type Answer = { status: number; body: string };

function serve(answers: Record<string, Answer>): void {
  vi.stubGlobal('fetch', async (url: string) => {
    const answer = answers[url];
    if (!answer) throw new Error(`unexpected fetch ${url}`);
    return new Response(answer.status === 204 ? null : answer.body, { status: answer.status });
  });
}

const read = async (url: string): Promise<CachedPosting | null> => {
  const source = francetravailHandler.detailSource;
  if (source?.kind !== DETAIL_SOURCE.cached) throw new Error('not a cached source');
  return source.read(url);
};

afterEach(() => vi.unstubAllGlobals());

describe('francetravail read when the posting page fails', () => {
  it('still answers from the offer JSON, with no work type', async () => {
    const offer = fixture('francetravail-offer.json');
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('/api-descriptifoffre/offre/')) return new Response(offer, { status: 200 });
      throw new Error('connection refused');
    });
    const posting = await read(POSTING);
    expect(posting).not.toBeNull();
    expect(posting?.workTypes).toBeUndefined();
  });
});

describe('the France Travail registry entry', () => {
  it('takes the search and the postings, partner and own ids alike', () => {
    expect(getHandler(SEARCH)).toBe(francetravailHandler);
    expect(getHandler(POSTING)).toBe(francetravailHandler);
    expect(getHandler('https://candidat.francetravail.fr/offres/recherche/detail/992YDHP')).toBe(
      francetravailHandler,
    );
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://candidat.francetravail.fr/offres/emploi/paris/d75',
      'https://www.francetravail.fr/accueil/',
      'https://example.com/redirect?to=candidat.francetravail.fr/offres/recherche/detail/74213672',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('francetravailHandler.parseListPageLinks', () => {
  const parse = (html: string) => francetravailHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 20 result cards in listing order", () => {
    const links = parse(fixture('francetravail-list.html'));
    expect(links).toHaveLength(20);
    expect(links[0]).toBe('https://candidat.francetravail.fr/offres/recherche/detail/18270511');
    expect(links).toContain('https://candidat.francetravail.fr/offres/recherche/detail/992YDHP');
    for (const link of links) {
      expect(link).toMatch(
        /^https:\/\/candidat\.francetravail\.fr\/offres\/recherche\/detail\/\w+$/,
      );
    }
  });

  it('keys a posting by its id, once, and skips the favourite, pager and category links', () => {
    const html = [
      '/offres/recherche/detail/74213672',
      'https://candidat.francetravail.fr/offres/recherche/detail/74213672?t:ac=74213672',
      '/offres/recherche.rechercheoffre.elementoffredelaliste:demandeauthentajouteralaselectiondepuisliste/74213672',
      '/offres/recherche.rechercheoffre:afficherplusderesultats/20-39/1?motsCles=frontend',
      '/offres/emploi/paris/d75',
      'https://example.com/offres/recherche/detail/1234567',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([POSTING]);
  });
});

describe('francetravailHandler reading a posting', () => {
  const fixtures = () =>
    serve({
      [POSTING]: { status: 200, body: fixture('francetravail-detail.html') },
      [OFFER_API]: { status: 200, body: fixture('francetravail-offer.json') },
    });

  it('reads title, company, date, location and the whole description off the offer JSON', async () => {
    fixtures();
    const posting = await read(POSTING);
    expect(posting?.title).toBe('Développeur Frontend H/F');
    expect(posting?.company).toBe('Cedar Canyon');
    expect(posting?.posted).toBe('2026-10-23');
    expect(posting?.location).toBe('Lyon 3e Arrondissement (69)');
    const text = markdownToText(posting!.description!);
    expect(text).toMatch(/^POSTE : Développeur Frontend H\/F/);
    expect(text).toMatch(/vous avez un bon niveau d'anglais\.$/);
  });

  it('reads the work type the page states beside the hours, and gives the classifier all of it', async () => {
    fixtures();
    const posting = await read(POSTING);
    expect(posting?.workTypes).toEqual(['remote']);
    expect(posting?.text).toContain('Développeur Frontend H/F');
    expect(posting?.text).toContain('Cedar Canyon');
    expect(posting?.text).toContain('Annuel de 40000.0 Euros à 60000.0 Euros');
    expect(posting?.text).toContain('Le poste est accessible en full remote.');
  });

  it('finds every field it requires', async () => {
    fixtures();
    const posting = await read(POSTING);
    const parse = pageParseOf(francetravailHandler, { url: POSTING, site: 'test', ...posting! });
    expect(parse?.required.length).toBeGreaterThan(0);
    expect(parse?.missed.filter((f) => parse.required.includes(f))).toEqual([]);
  });

  it('reads a partner posting with no employer named as no company', async () => {
    const partner = { ...offer(), etablissement: { libelleEnseigne: 'Enseigne non disponible' } };
    serve({
      [POSTING]: { status: 200, body: fixture('francetravail-detail.html') },
      [OFFER_API]: { status: 200, body: JSON.stringify(partner) },
    });
    const posting = await read(POSTING);
    expect(posting?.title).toBe('Développeur Frontend H/F');
    expect(posting?.company).toBeUndefined();
    expect(posting?.text).not.toContain('Enseigne non disponible');
  });

  it('reads a withdrawn posting, which the offer API answers 204, as nothing', async () => {
    serve({
      [POSTING]: { status: 404, body: '<title>Offre indisponible | France Travail</title>' },
      [OFFER_API]: { status: 204, body: '' },
    });
    expect(await read(POSTING)).toBeNull();
  });

  it('reads nothing for a URL that is not a posting', async () => {
    serve({});
    expect(await read(SEARCH)).toBeNull();
  });
});

describe('the France Travail work type', () => {
  const workTypesOf = async (description: string) => {
    serve({
      [POSTING]: { status: 200, body: describedPage(description) },
      [OFFER_API]: { status: 200, body: fixture('francetravail-offer.json') },
    });
    return (await read(POSTING))?.workTypes;
  };

  it('maps full and partial télétravail', async () => {
    expect(
      await workTypesOf(
        'Offre publiée hier - CDI - 35H/semaine - Temps complet, télétravail complet - Paris',
      ),
    ).toEqual(['remote']);
    expect(
      await workTypesOf(
        'Offre publiée il y a 3 jours - CDI - Temps complet, télétravail partiel - Suisse',
      ),
    ).toEqual(['hybrid']);
  });

  // The employer's own prose ("Télétravail : full remote") is not read: a guess is worse than unknown.
  it('reads a page stating no télétravail term as unknown, whatever the description says', async () => {
    expect(
      await workTypesOf('Offre publiée hier - CDI - Temps plein - 75 - Paris'),
    ).toBeUndefined();
  });
});
