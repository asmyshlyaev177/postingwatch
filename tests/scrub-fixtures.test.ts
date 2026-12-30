/**
 * Saved pages are slices of real sessions: the signed-in account, recruiters,
 * founders and every company on the page. These pin what the scrubber removes;
 * the last block fails when a committed fixture still holds any of it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MOCK_IMAGE,
  findJobIds,
  listFixtures,
  parseNamesFile,
  scrubFixture,
} from '../scripts/scrub-fixtures.js';

const scrub = (text: string, names = '') => scrubFixture(text, parseNamesFile(names)).text;

// The names below are invented stand-ins for real ones; the mocks come from fixed pools.
const JSON_LD = (org: string) =>
  `<script type="application/ld+json">{"@type":"JobPosting","hiringOrganization":{"@type":"Organization","name":"${org}"}}</script>`;

describe('scrubFixture — people', () => {
  it('replaces the signed-in account in entity-encoded state and everywhere else it is named', () => {
    const html =
      '<div data-page="{&quot;full_name&quot;:&quot;Jane Realperson&quot;,&quot;hnid&quot;:&quot;jrealperson9&quot;}"></div>' +
      '<a>Log Out (jrealperson9)</a><span class="me">Jane Realperson</span>' +
      '<a href="https://github.com/jrealperson9">GitHub</a>';
    const out = scrub(html);

    expect(out).not.toMatch(/Realperson|jrealperson9/i);
    const name = /&quot;full_name&quot;:&quot;([^&]+)&quot;/.exec(out)![1];
    expect(out).toContain(`<span class="me">${name}</span>`);
    const handle = /&quot;hnid&quot;:&quot;([^&]+)&quot;/.exec(out)![1];
    expect(out).toContain(`Log Out (${handle})`);
    expect(out).toContain(`https://github.com/${handle}`);
  });

  it('replaces a name held in backslash-escaped JSON, as a streamed React payload carries it', () => {
    const html =
      '<button aria-label="Jane Realperson"></button>' +
      '<script>self.__next_f.push([1,"{\\"userName\\":\\"Jane Realperson\\",\\"messageCount\\":0}"])</script>';

    expect(scrub(html)).not.toContain('Realperson');
  });

  it('swaps first and last name fields in place without touching the same word elsewhere', () => {
    const html = '{"first_name":"Will","last_name":"Realsurname"} <p>Will you join?</p>';
    const out = scrub(html);

    expect(out).not.toContain('Realsurname');
    expect(out).not.toContain('"first_name":"Will"');
    // A first name alone is too common a word to replace across the page.
    expect(out).toContain('<p>Will you join?</p>');
  });

  it('keeps a lowercase name lowercase, the way the page wrote it', () => {
    const out = scrub('{"full_name":"jane realperson"} <b>jane realperson</b>');
    const name = /"full_name":"([^"]+)"/.exec(out)![1];

    expect(name).toBe(name.toLowerCase());
    expect(out).toContain(`<b>${name}</b>`);
  });

  it('replaces a member linked from the page, by profile slug and by the name on the link', () => {
    const html =
      '<a href="https://www.linkedin.com/in/jane-realperson-2866/"><img alt="Jane Realperson"></a>' +
      '<a href="https://www.linkedin.com/in/jane-realperson-2866/">Jane Realperson</a>' +
      '{"linkedin_url":"https://www.linkedin.com/in/jane-realperson-2866"}';
    const out = scrub(html);

    expect(out).not.toMatch(/realperson/i);
    const slugs = [...out.matchAll(/linkedin\.com\/in\/([\w-]+)/g)].map((m) => m[1]);
    expect(new Set(slugs).size).toBe(1);
  });

  it('treats a JSON escape before a name as a word break, as bench bodies write paragraphs', () => {
    const out = scrub(
      '{"body":"Intro.\\n\\nJane Realperson (presenter): hi\\tJane Realperson"}',
      'person Jane Realperson',
    );

    expect(out).not.toContain('Realperson');
    expect(JSON.parse(out).body).toMatch(/^Intro\.\n\n\S+ \S+ \(presenter\): hi\t\S+ \S+$/);
  });

  it('treats a unicode escape before a name as a word break, as escaped markup writes tags', () => {
    const out = scrub(
      '{"html":"\\u003cp\\u003eRealcorp is hiring\\u003c/p\\u003e"}',
      'company Realcorp',
    );

    expect(out).not.toContain('Realcorp');
    expect(JSON.parse(out).html).toMatch(/^<p>[A-Z][a-z]+ [A-Z][a-z]+ is hiring<\/p>$/);
  });

  it('replaces people and handles listed in a names file, which is how unstructured mentions go', () => {
    const out = scrub(
      '<p>Hi, Janeth! Signed in as jr_sunny.</p>',
      'person Janeth\nhandle jr_sunny',
    );

    expect(out).not.toMatch(/Janeth|jr_sunny/);
  });
});

describe('scrubFixture — companies', () => {
  const page =
    JSON_LD('Realcorp, LLC') +
    '<title>Engineer – Realcorp | Board</title>' +
    '<p>At Realcorp we value Realcorp&#39;s people. Realcorpx is another word.</p>' +
    '<a href="https://jobs.lever.co/realcorp/123">apply</a>' +
    '<a href="https://realcorp.io/careers">site</a>' +
    '<!-- source: https://www.linkedin.com/jobs/view/engineer-at-realcorp-4412345678 -->';

  it('keeps the legal suffix and replaces the name in prose, links and the source comment', () => {
    const out = scrub(page);
    const mock = /"name":"(.+), LLC"/.exec(out)![1];

    expect(out).not.toMatch(/realcorp\b/i);
    expect(out).toContain(`<title>Engineer – ${mock} | Board</title>`);
    expect(out).toContain('Realcorpx is another word.');
    expect(out).not.toContain('jobs.lever.co/realcorp/');
    expect(out).toMatch(/engineer-at-[a-z-]+-(?!4412345678)[1-9]\d{9} -->/);
  });

  it('replaces the name shouted in a heading and written as a bare domain', () => {
    const out = scrub(
      `${JSON_LD('Realcorp')}<h2>ABOUT REALCORP</h2><p>See www.Realcorp.com/careers</p>`,
    );

    expect(out).not.toMatch(/realcorp/i);
    expect(out).toMatch(/<h2>ABOUT [A-Z]+ [A-Z]+<\/h2>/);
    expect(out).toMatch(/www\.[a-z]+-[a-z]+\.com\/careers/);
  });

  it('reads the employer from JSON-LD whose strings hold raw tabs, as net-empregos serves it', () => {
    const html = `<script type="application/ld+json">{"@type":"JobPosting","description":"a\tb","hiringOrganization":{"name":"Realcorp"}}</script><li>Realcorp</li>`;

    expect(scrub(html)).not.toContain('Realcorp');
  });

  it('takes a shouted pool name for a mock, as a names-file swap of a shouted employer writes it', () => {
    const html = `${JSON_LD('FLINT ZEPHYR')}<li>FLINT ZEPHYR</li>`;

    expect(scrub(html)).toBe(html);
  });

  it('gives a company the same mock in every document', () => {
    const mockIn = (html: string) => /"name":"([^"]+)"/.exec(scrub(html))![1];

    expect(mockIn(JSON_LD('Realcorp'))).toBe(mockIn(`<p>x</p>${JSON_LD('Realcorp')}`));
  });

  it('replaces an ampersand name whether the page encodes it or not', () => {
    const html =
      JSON_LD('Real Freight & Analytics') +
      '<title>Real Freight &amp; Analytics | LinkedIn</title>' +
      '{"company":"Real Freight \\u0026 Analytics"}';

    expect(scrub(html)).not.toContain('Real Freight');
  });

  it('replaces the companies a list page names in its embedded results', () => {
    const html =
      '{"companyName":"Realvendor Inc"} {"company_name":"Otherreal"} <li>Realvendor</li><li>Otherreal</li>';

    expect(scrub(html)).not.toMatch(/Realvendor|Otherreal/);
  });

  it('replaces a company slug held in a data field, not only in a link', () => {
    const out = scrub(
      '{"company_name":"Realcorp Labs","slug":"realcorp-labs-2","companySlug":"realcorp-labs"}',
    );

    expect(out).not.toContain('realcorp');
    expect(out).toMatch(/"slug":"[a-z]+-[a-z]+-2"/);
  });

  it('replaces the slug in unquoted attributes, percent-encoded links and relative JSON paths', () => {
    const html =
      '{"company_name":"Realcorp"}<a href=/companies/realcorp>x</a><img src=/logos/realcorp.png alt=logo>' +
      '<a href="https://x.com/share?u=https%3a%2f%2fboard.co%2fjobs%2frealcorp-engineer">share</a>' +
      '{"url":"/companies/realcorp/jobs/1","pathname":"/companies/realcorp"}' +
      '{"location":"/companies/x/jobs/engineer-realcorp-platform","url":"frontend-engineer-realcorp-remote"}' +
      '<p>https://jobs.x.com/view/1/engineer-(react-native)-at-realcorp</p>';
    const out = scrub(html);

    expect(out).not.toContain('realcorp');
    expect(out).toContain(`<img src=${MOCK_IMAGE} alt=logo>`);
    expect(out).toMatch(/href=\/companies\/[a-z]+-[a-z]+>/);
  });

  it('writes a lowercase brand in a path as a slug, never as a name with a space', () => {
    const out = scrub(
      '{"company_name":"realglue"} <a href="/companies/realglue/jobs">realglue</a>',
    );

    expect(out).toMatch(/href="\/companies\/[a-z]+-[a-z]+\/jobs"/);
    expect(out).not.toContain('realglue');
  });

  it('leaves a company named with digits only, which would rewrite CSS colours', () => {
    const html = '{"company_name":"222"} <style>a{color:#222}</style>';

    expect(scrub(html)).toBe(html);
  });

  it('leaves a company named after a work type alone rather than rewrite every badge', () => {
    const html = `${JSON_LD('Remote')}<span>Remote</span>`;

    expect(scrub(html)).toBe(html);
  });

  it('prefers the mock a names file gives', () => {
    const out = scrub(JSON_LD('Realcorp'), 'company Realcorp => Amber Anchor');

    expect(out).toContain('"name":"Amber Anchor"');
  });
});

describe('scrubFixture — contact details, images and session data', () => {
  it('moves every address to example.com, keeping only role mailboxes', () => {
    const out = scrub(
      'jane.realperson@realcorp.com careers@realcorp.io you@example.com logo@2x.png',
    );

    expect(out).not.toMatch(/realperson|realcorp/);
    expect(out).toContain('careers@example.com');
    expect(out).toContain('you@example.com');
    expect(out).toContain('logo@2x.png');
  });

  it('replaces an address that runs straight into punctuation', () => {
    expect(scrub('contact press@realcorp.com---\\n')).toBe('contact press@example.com---\\n');
  });

  it('leaves the escape before an address intact, so a JSON body still parses', () => {
    const out = scrub('{"body":"Questions?\\npress@realcorp.com"}');

    expect(JSON.parse(out).body).toBe('Questions?\npress@example.com');
  });

  it('points every image at the placeholder, leaving inline data alone', () => {
    const html =
      '<img src="https://cdn.real/avatar.jpg" srcset="https://cdn.real/a.jpg 1x, https://cdn.real/b.jpg 2x">' +
      '<img data-src="/logos/real.png" src="data:image/gif;base64,R0lGOD">' +
      '<source srcset="https://cdn.real/c.webp">' +
      '<meta property="og:image" content="https://cdn.real/og.png">' +
      '<div style="background-image: url(https://cdn.real/logo.gif)"></div>' +
      '{"companyLogoUrl":"https://cdn.real/l.png","avatar_thumb":"/avatars/thumb/real.png"}';
    const out = scrub(html);

    expect(out).not.toContain('cdn.real');
    expect(out).not.toContain('/logos/real.png');
    expect(out).not.toContain('/avatars/thumb/real.png');
    expect(out).toContain('src="data:image/gif;base64,R0lGOD"');
    expect(out.split(MOCK_IMAGE).length - 1).toBe(8);
  });

  it('points an image path at the placeholder whatever field holds it', () => {
    const out = scrub(
      '{"original":"companies/logos/original/logo_realcorp_2022.jpg","caption":"Upload a .png file"}',
    );

    expect(out).toBe(`{"original":"${MOCK_IMAGE}","caption":"Upload a .png file"}`);
  });

  it('drops presigned URLs, which carry temporary cloud credentials', () => {
    const html =
      '{"src":"https://bucket.s3.amazonaws.com/x.jpg?X-Amz-Credential=ASIAREAL%2F2026\\u0026X-Amz-Security-Token=IQoReal"}';

    expect(scrub(html)).not.toMatch(/ASIAREAL|IQoReal/);
  });

  it('empties session tokens and blanks account ids', () => {
    const html =
      '<meta name="csrf-token" content="realToken123" />' +
      '<input type="hidden" name="csrfmiddlewaretoken" value="realToken456">' +
      '{\\"candidateId\\":\\"2e9bb533-df11-410e-93bf-d74be7e1aae4\\"}';
    const out = scrub(html);

    expect(out).not.toMatch(/realToken|2e9bb533/);
    expect(out).toContain('content=""');
    expect(out).toContain('value=""');
  });

  it('zeroes the signed-in account id wherever it appears, and no other number', () => {
    const html =
      '{&quot;currentUser&quot;:{&quot;id&quot;:1974977,&quot;admin&quot;:false}} ' +
      '{"owner_id":1974977,"company":{"id":22829},"count":19749770}';

    expect(scrub(html)).toBe(
      '{&quot;currentUser&quot;:{&quot;id&quot;:0,&quot;admin&quot;:false}} ' +
        '{"owner_id":0,"company":{"id":22829},"count":19749770}',
    );
  });
});

// What a signed-in capture carries beyond names: the account's own record and its live credentials.
describe('scrubFixture — a signed-in session', () => {
  const segment = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const JWT = `${segment({ alg: 'RS256' })}.${segment({ sub: 'member-1', exp: 1 })}.c2lnbmF0dXJlLXZhbHVl`;
  const ACCOUNT = {
    id: 4417,
    data: {
      email: 'jane@realmail.com',
      phone_number: { phone_country_code: '+99', phone_number: '5550142377' },
      salary_min: 91000,
      city_current: 'Realville {north}',
      short_phrase: 'I said "hire me"',
      us_authorized: false,
      positions: [{ employer_name_other: 'Realcorp', title: 'Lead' }],
    },
  };
  const PRIVATE = /5550142377|91000|Realville|hire me|Realcorp|4417/;
  const json = JSON.stringify({ profile: ACCOUNT, company: { name: 'kept', size: 12 } });

  it.each([
    ['raw JSON', json, (s: string) => s],
    [
      'an entity-encoded attribute',
      json.replaceAll('"', '&quot;'),
      (s: string) => s.replaceAll('&quot;', '"'),
    ],
    [
      'a backslash-escaped script string',
      JSON.stringify(json).slice(1, -1),
      (s: string) => JSON.parse(`"${s}"`) as string,
    ],
  ])('blanks the account record in %s, keeping its shape', (_, page, decode) => {
    const out = scrub(page);

    expect(out).not.toMatch(PRIVATE);
    expect(JSON.parse(decode(out))).toEqual({
      profile: {
        id: 0,
        data: {
          email: '',
          phone_number: { phone_country_code: '', phone_number: '' },
          salary_min: 0,
          city_current: '',
          short_phrase: '',
          us_authorized: false,
          positions: [{ employer_name_other: '', title: '' }],
        },
      },
      company: { name: 'kept', size: 12 },
    });
  });

  it('leaves a profile that describes no person', () => {
    const page = '{"profile":{"title":"Profile","size":12}}';

    expect(scrub(page)).toBe(page);
  });

  it('masks a JWT wherever it stands, at its own length, since a streamed payload counts it', () => {
    const page = `<script>f("3f:T6af,");f("${JWT}")</script> access_jwt: '${JWT}' Bearer ${JWT}`;
    const out = scrub(page);

    expect(out).not.toContain('eyJ');
    expect(out).toHaveLength(page.length);
  });

  it.each([
    ['a JSON field', '{"clientToken":"pub4f9a27c1d08e35b6"}'],
    ['a script variable', "window.apiKey = 'a81f0c5be27d4936'"],
    ['an attribute', '<div data-api-key="Zx81f0c5be27d4936">'],
    [
      'a provider key under any name',
      `<script src="https://maps/js?key=AIza${'Sy4fQ9kL2'.repeat(4).slice(0, 35)}">`,
    ],
  ])('masks a secret in %s', (_, page) => {
    expect(scrub(page)).not.toMatch(/pub4f9a|a81f0c5b|x81f0c5b|AIza/);
  });

  it('leaves a field that only sounds secret', () => {
    const page = '{"token":"companyslug","tokenType":"bearer-token-type-2","api_key":""}';

    expect(scrub(page)).toBe(page);
  });

  it('masks phone numbers in fields and call links, keeping how they are written', () => {
    expect(scrub('<a href="tel:+44 20 7946 0958">x</a>{"telephone":"(020) 7946-0958"}')).toBe(
      '<a href="tel:+00 00 0000 0000">x</a>{"telephone":"(000) 0000-0000"}',
    );
  });
});

// A job id is a pointer back to the real posting, company and all.
describe('scrubFixture — job ids', () => {
  // Digits stay digits and letters keep their case, so every handler still parses the id.
  const shapeOf = (id: string) =>
    id.replace(/[0-9]/g, '9').replace(/[a-z]/g, 'a').replace(/[A-Z]/g, 'A');
  const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  it('gives a posting one new id wherever the page carries it', () => {
    const html =
      '<a href="https://www.linkedin.com/jobs/view/frontend-at-x-4412345678?position=1">x</a>' +
      '<div data-job-id="4412345678" componentkey="job-card-component-ref-4412345678"></div>' +
      '{"entityUrn":"urn:li:jobPosting:4412345678"}';
    const out = scrub(html);
    const ids = [...out.matchAll(/\d{10}/g)].map(([id]) => id);

    expect(out).not.toContain('4412345678');
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^[1-9]\d{9}$/);
  });

  it('keeps each board’s id shape', () => {
    const uuid = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    const html =
      `<a href="https://www.dice.com/job-detail/${uuid}">d</a><i>${uuid.toUpperCase()}</i>` +
      '<a href="https://www.indeed.com/viewjob?jk=0a1b2c3d4e5f6a7b">i</a>' +
      '<a href="https://jobs.workable.com/view/9xYzAbCdEfGhIjKlMnOpQr/frontend">w</a>' +
      '<a href="https://www.ycombinator.com/companies/x/jobs/xQzkPwe-frontend-engineer">y</a>';
    const out = scrub(html);
    const dice = /job-detail\/([^"]+)"/.exec(out)![1];

    expect(dice).not.toBe(uuid);
    expect(dice).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(out).toContain(`<i>${dice.toUpperCase()}</i>`);
    expect(out).toMatch(/jk=(?!0a1b2c3d4e5f6a7b)[0-9a-f]{16}"/);
    const workable = /view\/([^/]+)\/frontend/.exec(out)![1];
    expect(workable).not.toBe('9xYzAbCdEfGhIjKlMnOpQr');
    expect(shapeOf(workable)).toBe(shapeOf('9xYzAbCdEfGhIjKlMnOpQr'));
    const yc = /jobs\/([A-Za-z]{7})-frontend-engineer/.exec(out)![1];
    expect(yc).not.toBe('xQzkPwe');
    expect(shapeOf(yc)).toBe(shapeOf('xQzkPwe'));
  });

  it('swaps an APEC offer number in its link and in the "Ref. Apec" line beside it', () => {
    const html =
      '<a href="/candidat/recherche-emploi.html/emploi/detail-offre/179576464W?page=0">a</a>' +
      '<div class="ref-offre">Ref. Apec : 179576464W</div>';
    const out = scrub(html);
    const id = /detail-offre\/(\w+)\?/.exec(out)![1];

    expect(out).not.toContain('179576464W');
    expect(shapeOf(id)).toBe(shapeOf('179576464W'));
    expect(out).toContain(`Ref. Apec : ${id}<`);
  });

  it('keeps the word a StepStone board glues to its numeric id, and only the digits change', () => {
    const html =
      '<a href="https://www.totaljobs.com/job/frontend-engineer/acme-job108228842">t</a>' +
      '<a href="/jobs/108228842">a</a>';
    const out = scrub(html);
    const id = /acme-job(\d+)"/.exec(out)?.[1];

    expect(out).not.toContain('108228842');
    expect(id).toMatch(/^[1-9]\d{8}$/);
    expect(out).toContain(`/jobs/${id}"`);
    expect(scrub(out)).toBe(out);
  });

  it('reads a net-empregos /<id>/<slug>/ card link as a posting, quoted or not', () => {
    const html =
      '<a href=/16164605/frontend-developer-react/>t</a><a href="/16164605/frontend-developer-react/">v</a>';
    const out = scrub(html);

    expect(out).not.toContain('16164605');
    expect(out).toMatch(/href=\/(\d{8})\/frontend-developer-react\/>t<\/a><a href="\/\1\//);
  });

  it('reads a jobs.cz /rpd/<id>/ card link as a posting, and its id in the card attributes too', () => {
    const html =
      '<a data-jobad-id="2001495307" href="https://www.jobs.cz/rpd/2001495307/?searchId=x">t</a>';
    const out = scrub(html);

    expect(out).not.toContain('2001495307');
    expect(out).toMatch(/data-jobad-id="(\d{10})" href="https:\/\/www\.jobs\.cz\/rpd\/\1\/\?/);
  });

  it('reads a startupjobs.cz /nabidka/<id>/<slug> card link as a posting, growing its short id', () => {
    const out = scrub('<a href="/nabidka/108711/digital-solutions-developer">t</a>');

    expect(out).not.toContain('108711');
    expect(out).toMatch(/href="\/nabidka\/\d{8}\/digital-solutions-developer"/);
    expect(scrub(out)).toBe(out);
  });

  it('reads a HelloWork /emplois/<id>.html card link as a posting, and its id in the card attributes too', () => {
    const html =
      '<li data-id-storage-item-id="84766957"><input name="offerId" value="84766957">' +
      '<a href="/fr-fr/emplois/84766957.html">t</a></li>';
    const out = scrub(html);

    expect(out).not.toContain('84766957');
    expect(out).toMatch(
      /item-id="(\d{8})"><input name="offerId" value="\1"><a href="\/fr-fr\/emplois\/\1\.html"/,
    );
    expect(scrub(out)).toBe(out);
  });

  // [board, posting link, its real id, the shape the board's handler reads]
  const POSTING_LINKS: Array<[string, string, string, RegExp]> = [
    [
      'jobindex',
      'https://www.jobindex.dk/jobannonce/h1709681/full-stack',
      'h1709681',
      /^[a-z]\d{7}$/,
    ],
    ['jobindex click-wrapper', '/c?t=h1709681&amp;ctx=w', 'h1709681', /^[a-z]\d{7}$/],
    [
      'pracuj',
      'https://www.pracuj.pl/praca/dev-warszawa,oferta,9892548851?apid=x',
      '9892548851',
      /^\d{10}$/,
    ],
    [
      'theprotocol',
      'https://theprotocol.it/szczegoly/praca/dev-krakow,oferta,01a00000-0234-4966-9858-08df30ef9631',
      '01a00000-0234-4966-9858-08df30ef9631',
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-9[\da-f]{3}-[\da-f]{12}$/,
    ],
    [
      'infojobs',
      'https://www.infojobs.net/madrid/dev-DevOps/of-i397b07896a4e7e9e6aa7585ef092a1',
      'i397b07896a4e7e9e6aa7585ef092a1',
      /^i[0-9a-f]{30}$/,
    ],
    [
      'infojobs employer',
      'https://www.infojobs.net/acme/em-i85174852452800922031',
      'i85174852452800922031',
      /^i\d{20}$/,
    ],
    [
      'tecnoempleo',
      'https://www.tecnoempleo.com/dev-x/javascript/rf-67811207924da3acf041',
      '67811207924da3acf041',
      /^[0-9a-f]{20}$/,
    ],
    [
      'jobillico',
      'https://www.jobillico.com/en/job-offer/acme/dev/17554321',
      '17554321',
      /^\d{8}$/,
    ],
    [
      'francetravail',
      'https://candidat.francetravail.fr/offres/recherche/detail/8223812',
      '8223812',
      /^\d{8}$/,
    ],
    ['francetravail partner', '/offres/recherche/detail/215KYSV', '215KYSV', /^\d{3}[A-Z]{4}$/],
    [
      'duunitori',
      'https://duunitori.fi/tyopaikat/tyo/dev-acme-12900582/lisaa_suosikkeihin',
      '12900582',
      /^\d{8}$/,
    ],
    [
      'stepstone',
      'https://www.stepstone.de/stellenangebote--Frontend-DevOps-acme-GmbH--77170511-inline.html',
      '77170511',
      /^\d{8}$/,
    ],
  ];

  it.each(POSTING_LINKS)(
    'swaps the id in a %s link and nothing else in it',
    (_, link, id, shape) => {
      const out = scrub(`<a href="${link}">t</a><div data-ref="${id}"></div>`);
      const [before, after] = link.split(id);
      const swapped = new RegExp(`${escapeRegExp(before)}([^/?"]+)${escapeRegExp(after)}"`).exec(
        out,
      )?.[1];

      expect(out).not.toContain(id);
      expect(swapped).toMatch(shape);
      expect(out).toContain(`data-ref="${swapped}"`);
      expect(scrub(out)).toBe(out);
    },
  );

  it('reads a posting link a share button carries percent-encoded in its query', () => {
    const posting = 'https://www.infojobs.net/madrid/dev/of-i397b07896a4e7e9e6aa7585ef092a1';
    const out = scrub(`<a href="https://share.x.test/?u=${encodeURIComponent(posting)}">share</a>`);

    expect(out).not.toContain('397b07896a4e7e9e6aa7585ef092a1');
    expect(out).toMatch(/%2Fof-i[0-9a-f]{30}">/);
  });

  it('swaps the posting and employer numbers in an hr-manager application link', () => {
    const link =
      'https://candidate.hr-manager.net/ApplicationInit.aspx?cid=3010&amp;ProjectId=171557&amp;DepartmentId=19140&amp;MediaId=5130';
    const out = scrub(`<a href="${link}">apply</a>`);

    expect(out).not.toMatch(/cid=3010|171557|19140/);
    expect(out).toMatch(/cid=\d{8}&amp;ProjectId=\d{8}&amp;DepartmentId=\d{8}&amp;MediaId=5130"/);
    expect(scrub(out)).toBe(out);
  });

  it('swaps the offer and employer numbers on a pracuj multi-location card, which links no posting', () => {
    const html =
      '<div data-test-offerid="1005136252" data-test-location="multiple">' +
      '<a href="https://pracodawcy.pracuj.pl/company/20000761?pid=1005136252&amp;multiple=true">Co</a></div>';
    const out = scrub(html);

    expect(out).not.toMatch(/1005136252|20000761/);
    expect(out).toMatch(/offerid="(\d{10})".*company\/\d{8}\?pid=\1&amp;multiple=true"/);
    expect(scrub(out)).toBe(out);
  });

  it('reads the offer number France Travail’s offer JSON states, which holds no link', () => {
    const out = scrub('{"numeroOffre": "Offre n° 7875411"}');
    const linked = scrub('<a href="/offres/recherche/detail/7875411">t</a>');

    expect(out).not.toContain('7875411');
    expect(out).toContain(`Offre n° ${/detail\/(\d+)/.exec(linked)![1]}"`);
  });

  // [board, a list card's link, its slug as the detail page also holds it, beside its own link]
  const SLUG_LINKS: Array<[string, string, string]> = [
    [
      'free-work',
      '/fr/tech-it/job-mission/lead-developer/developer-full-stack-1',
      'developer-full-stack-1',
    ],
    [
      'justjoin',
      'https://justjoin.it/job-offer/senior-product-engineer-warszawa-javascript-d46eaa7a',
      'senior-product-engineer-warszawa-javascript-d46eaa7a',
    ],
  ];

  it.each(SLUG_LINKS)(
    'swaps a %s posting slug, which names the posting, the same way in every document',
    (_, link, slug) => {
      const list = scrub(`<a href="${link}">t</a>`);
      const detail = scrub(`{"@id":"${link}#jobposting","slug":"${slug}","title":"Developer"}`);
      const mock = /"slug":"([^"]+)"/.exec(detail)![1];

      expect(list).not.toContain(slug);
      expect(mock).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(list).toContain(`${link.replace(slug, mock)}"`);
      expect(scrub(list)).toBe(list);
      expect(scrub(detail)).toBe(detail);
    },
  );

  it('gives an id the same new value in every document', () => {
    const idIn = (html: string) => /view\/(\d+)/.exec(scrub(html))![1];
    const first = idIn('<a href="https://www.linkedin.com/jobs/view/4412345678/">');

    expect(first).not.toBe('4412345678');
    expect(first).toBe(idIn('<p>x</p><a href="https://uk.linkedin.com/jobs/view/4412345678/">'));
  });

  it('replaces a UUID whole when punctuation or glued text follows it, as bench logs write links', () => {
    const uuid = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    const body = `see https://www.dice.com/job-detail/${uuid}: done https://www.dice.com/job-detail/${uuid}Apply`;
    const out = scrub(JSON.stringify({ body }));

    expect(out).not.toMatch(/a1b2c3d4|0e1f2a3b4c5d/);
    const [first, second] = [...out.matchAll(/job-detail\/([0-9a-f-]{36})/g)].map(([, id]) => id);
    expect(first).toBe(second);
    expect(scrubFixture(out).changed).toEqual([]);
  });

  it('reads the page’s own address as a posting even without a jobs path', () => {
    const out = scrub('<!-- source: https://findwork.dev/npQkRmZ/react-developer -->');

    expect(out).not.toContain('npQkRmZ');
    expect(out).toMatch(/findwork\.dev\/[A-Za-z]{7}\/react-developer/);
  });

  it('reads a "<title>-at-<company>" slug as a posting, wherever the link appears', () => {
    const out = scrub('{"url":"https://findwork.dev/npQkRmZ/react-developer-at-x"}');

    expect(out).not.toContain('npQkRmZ');
    expect(out).toMatch(/findwork\.dev\/[A-Za-z]{7}\/react-developer-at-x/);
  });

  it('changes a four-digit id inside its link only, since the same digits elsewhere may be a year', () => {
    const out = scrub(
      '<a href="https://reactjobs.io/react-jobs/x/8765-react-developer">x</a><p>8765 is a number</p>',
    );

    expect(out).toMatch(/react-jobs\/x\/[1-9]\d{7}-react-developer/);
    expect(out).toContain('<p>8765 is a number</p>');
  });

  // Three check digits would leave a four-digit id one random digit, and postings would share ids.
  it('lengthens a short numeric or hex id, so a real one can never pass for a random one', () => {
    const html =
      '<a href="https://www.workatastartup.com/jobs/97120">x</a>' +
      '<a href="https://4dayweek.io/job/frontend-at-x-895c27a">y</a>';
    const out = scrub(html);

    expect(out).toMatch(/workatastartup\.com\/jobs\/[1-9]\d{7}"/);
    expect(out).toMatch(/frontend-at-x-[0-9a-f]{8}"/);
    for (const id of ['1234', '4474', '97120', '895c27a']) {
      const link = `<a href="https://www.workatastartup.com/jobs/${id}">x</a>`;
      expect(scrubFixture(link).changed).toEqual(['job ids']);
    }
  });

  it('reads a link as written, not as the URL parser re-encodes it', () => {
    // Decoded, "{{ job.title }}" is two words; re-encoded, it would split into "20job".
    expect(findJobIds('<a href="/x/job/{{ job.title }}">x</a>')).toEqual(new Set());
  });

  it('leaves years, words and placeholder ids in job links alone', () => {
    const html =
      '<a href="https://job-boards.cdn.greenhouse.io/docs/2023/RaceDefinitions.pdf">pdf</a>' +
      '<a href="https://careers.x.test/jobs/FrontendDeveloper/Careers">x</a>' +
      '<a href="https://www.linkedin.com/jobs/view/99999/">placeholder</a>' +
      '<p>© 2026, 4412345678 applicants</p>';

    expect(scrub(html)).toBe(html);
  });
});

describe('scrubFixture — repeat runs', () => {
  const samples = [
    '<a href="https://www.dice.com/job-detail/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d">x</a>' +
      '<a href="https://www.indeed.com/viewjob?jk=0a1b2c3d4e5f6a7b">y</a>' +
      '<a href="https://reactjobs.io/react-jobs/x/8765-dev">z</a>',
    '{"full_name":"Jane Realperson","first_name":"Jane","last_name":"Realperson","hnid":"jr9"}',
    `${JSON_LD('Realcorp GmbH')}<a href="https://realcorp.de/jobs">Realcorp</a> jane@realcorp.de`,
    '<a href="https://www.linkedin.com/in/jr-2866/">Jane Realperson</a><img src="https://x/y.png">',
    `${JSON_LD('REALCAPS')}<p>REALCAPS</p>`,
    `{"profile":{"email":"jane@realmail.com","salary":91000},"apiKey":"a81f0c5be27d4936"}`,
  ];

  it.each(samples)('changes nothing the second time: %s', (html) => {
    expect(scrubFixture(scrub(html)).changed).toEqual([]);
  });
});

describe('parseNamesFile', () => {
  it('reads one name per line, with an optional mock and comments', () => {
    const names = parseNamesFile(
      '# local only\ncompany Realcorp => Amber Anchor\n\nperson Jane Realperson\n',
    );

    expect(names).toEqual([
      { kind: 'company', real: 'Realcorp', mock: 'Amber Anchor' },
      { kind: 'person', real: 'Jane Realperson' },
    ]);
  });

  it('rejects a line it cannot read rather than skip a name silently', () => {
    expect(() => parseNamesFile('firm Realcorp')).toThrow(/firm Realcorp/);
  });
});

// The guard: a capture that skipped `pnpm scrub-fixtures` fails here.
describe('committed fixtures', () => {
  const root = path.join(import.meta.dirname, '..');

  it.each(listFixtures(root))('%s holds no real people, companies, images or tokens', (file) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');

    expect(scrubFixture(text).changed, 'run `pnpm scrub-fixtures` on it').toEqual([]);
  });
});
