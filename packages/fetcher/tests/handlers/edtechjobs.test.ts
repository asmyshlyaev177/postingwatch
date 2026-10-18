import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { edtechjobsHandler } from '#src/handlers/edtechjobs.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const parseWorkTypes = (html: string) => edtechjobsHandler.parseWorkTypes!(html);

const labelled = (value: string) =>
  `<div><span class="text-base font-semibold text-gray-800">Location<!-- -->: </span><span class="text-base text-gray-600">${value}</span></div>`;

describe('edtechjobs routing', () => {
  it('handles edtechjobs.io postings', () => {
    const url =
      'https://edtechjobs.io/jobs/24d2f7e4-09bf-4355-88a6-a7becb9c32b0-software-engineer-frontend-backend-fullstack';
    expect(getHandler(url).name).toBe('edtechjobs');
  });
});

describe('edtechjobsHandler.parseWorkTypes', () => {
  it('reads "In-Person - San Francisco" as on-site', () => {
    expect(parseWorkTypes(fixture('edtechjobs-detail-onsite.html'))).toEqual(['on-site']);
  });

  it('reads "Remote" as remote, though the similar-job cards say In-Person', () => {
    const html = fixture('edtechjobs-detail-remote.html');
    expect(html).toContain('In-Person - San Francisco, CA');
    expect(parseWorkTypes(html)).toEqual(['remote']);
  });

  it('reads "Hybrid - San Francisco" as hybrid', () => {
    expect(parseWorkTypes(labelled('Hybrid - San Francisco'))).toEqual(['hybrid']);
  });

  it('reads a bare "In-Person" as on-site', () => {
    expect(parseWorkTypes(labelled('In-Person'))).toEqual(['on-site']);
  });

  it('defers an unknown label to the model', () => {
    expect(parseWorkTypes(labelled('United States'))).toEqual([]);
  });

  it('defers a page with no label to the model', () => {
    expect(parseWorkTypes('<div><span>In-Person - San Francisco</span></div>')).toEqual([]);
    expect(parseWorkTypes('')).toEqual([]);
  });

  it('answers from the posting label alone, not the header chip or the cards', () => {
    const html = fixture('edtechjobs-detail-onsite.html').replace(
      labelled('In-Person - San Francisco'),
      labelled('Hybrid - San Francisco'),
    );
    expect(html).toContain('In-Person - San Francisco<');
    expect(parseWorkTypes(html)).toEqual(['hybrid']);
  });
});

describe('edtechjobsHandler detail fields', () => {
  it('reads the company from the JSON-LD and the employer text from .prose-job', () => {
    const detail = edtechjobsHandler.parseDetailPage!(fixture('edtechjobs-detail-onsite.html'));
    expect(detail.company).toBe('Granite Tundra');
    expect(detail.description).toContain('Owning and implementing new features');
  });

  it('reads the JSON-LD address as the location', () => {
    expect(edtechjobsHandler.parseLocation!(fixture('edtechjobs-detail-onsite.html'))).toContain(
      'San Francisco',
    );
  });
});
