import { describe, expect, it } from 'vitest';
import { readJobBlocks } from '#src/block-readings.js';
import { cityReadings } from '#src/location/cities.js';
import { locationExclusion } from '#src/location/excluded.js';

const NO_LISTS = { blacklistedCompanies: [], blacklistedUrls: [], excludedLocations: [] };

const job = (fields: {
  company?: string | null;
  url?: string;
  location?: string;
  locations?: string[];
}) => ({
  url: fields.url ?? 'https://acme.example/careers/7',
  company: fields.company ?? null,
  locations: fields.locations ?? null,
  facts: { location: fields.location },
});

const placesOf = (location: string, excludedLocations: string[] = []) =>
  readJobBlocks(job({ location }), { ...NO_LISTS, excludedLocations }, cityReadings).places;

// One describe: the city list loads once, and it takes seconds.
describe('readJobBlocks', () => {
  it('reads a company verbatim, a comma included, and every entry that blocks it', () => {
    const lists = { ...NO_LISTS, blacklistedCompanies: ['Acme', 'Acme Corp', 'Globex'] };
    expect(readJobBlocks(job({ company: 'Acme Corp' }), lists, cityReadings).company).toEqual({
      entry: 'Acme Corp',
      blockedBy: ['Acme', 'Acme Corp'],
    });
    expect(
      readJobBlocks(job({ company: 'Alation, Inc.' }), NO_LISTS, cityReadings).company,
    ).toEqual({
      entry: 'Alation, Inc.',
      blockedBy: [],
    });
    expect(readJobBlocks(job({}), NO_LISTS, cityReadings).company).toBeNull();
  });

  it('reads the website as its bare host, and every entry that blocks it', () => {
    const lists = {
      ...NO_LISTS,
      blacklistedUrls: ['jobright.ai', 'jobright.ai/jobs', 'other.example'],
    };
    const url = 'https://www.JobRight.ai/jobs/info/7';
    expect(readJobBlocks(job({ url }), lists, cityReadings).website).toEqual({
      entry: 'jobright.ai',
      blockedBy: ['jobright.ai', 'jobright.ai/jobs'],
    });
    expect(readJobBlocks(job({ url: 'not a url' }), lists, cityReadings).website).toBeNull();
  });

  it("enters a certain place by its country's short name, or by its code when that name reads as another", () => {
    expect(placesOf('Dallas, TX, US')).toEqual([
      { text: 'Dallas, TX, US', entry: 'United States of America', blockedBy: [] },
    ]);
    expect(placesOf('Chisinau, Moldova')[0]?.entry).toBe('Moldova');
    // "Virgin Islands, British": "Virgin Islands" alone is the US Virgin Islands.
    expect(placesOf('Road Town, British Virgin Islands')[0]?.entry).toBe('VG');
  });

  // Kochi is in India and in Japan: the classifier asks the model, so Block must not name a country.
  it('enters an uncertain place by its words', () => {
    expect(placesOf('Kochi')).toEqual([{ text: 'Kochi', entry: 'Kochi', blockedBy: [] }]);
    expect(placesOf('Tortola, British Virgin Islands')[0]?.entry).toBe(
      'Tortola British Virgin Islands',
    );
  });

  it('names every entry that blocks a place, and removing them all unblocks it', () => {
    const list = ['germany', 'austria', 'switzerland', 'india'];
    const [place] = placesOf('Germany, Austria, Switzerland', list);
    expect(place?.blockedBy).toEqual(['germany', 'austria', 'switzerland']);
    const rest = list.filter((e) => !place!.blockedBy.includes(e));
    expect(locationExclusion(place!.text, rest, cityReadings)).not.toBe('excluded');

    const [town] = placesOf('Tbilisi, Georgia', ['tbilisi', 'georgia']);
    expect(town?.blockedBy).toEqual(['tbilisi', 'georgia']);
    const left = ['tbilisi', 'georgia'].filter((e) => !town!.blockedBy.includes(e));
    expect(locationExclusion(town!.text, left, cityReadings)).not.toBe('excluded');
  });

  it("reads the classifier's places over a board's count of them", () => {
    const places = readJobBlocks(
      job({ location: '2 Locations', locations: ['Australia', 'New Zealand'] }),
      NO_LISTS,
      cityReadings,
    ).places;
    expect(places.map((p) => [p.text, p.entry])).toEqual([
      ['Australia', 'Australia'],
      ['New Zealand', 'New Zealand'],
    ]);
  });

  it('offers no place for a text naming none', () => {
    for (const location of ['Remote', '2 Locations', 'CET']) expect(placesOf(location)).toEqual([]);
    expect(readJobBlocks(job({}), NO_LISTS, cityReadings).places).toEqual([]);
  });

  it('offers a place once however many texts name it', () => {
    const places = readJobBlocks(
      job({ locations: ['Germany', 'Berlin, Germany'] }),
      NO_LISTS,
      cityReadings,
    ).places;
    expect(places.map((p) => p.entry)).toEqual(['Germany']);
  });
});
