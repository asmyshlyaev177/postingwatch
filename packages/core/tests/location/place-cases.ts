/**
 * Location strings as boards publish them, each with the countries it names. All but
 * the "constructed" rows are from the store (2026-09-19..10-03), employers mocked.
 */

import { resolveRegion } from '#src/location/regions.js';

export interface PlaceCase {
  location: string;
  /** ISO-3166-1 alpha-2, sorted; empty when the string names no country. */
  countries: string[];
}

const c = (location: string, ...countries: string[]): PlaceCase => ({
  location,
  countries: [...countries].sort(),
});

export const COUNTRY_ALONE = [
  c('United States', 'US'),
  c('US', 'US'),
  c('USA', 'US'),
  c('U.S.', 'US'),
  c('United States of America', 'US'),
  c('United Kingdom', 'GB'),
  c('UK', 'GB'),
  c('Germany', 'DE'),
  c('India', 'IN'),
  c('IN', 'IN'),
  c('Poland', 'PL'),
  c('Canada', 'CA'),
  c('Brasil', 'BR'),
  c('Türkiye', 'TR'),
  c('Ukraine', 'UA'),
  c('Singapore', 'SG'),
];

export const NO_COUNTRY = [
  c('Remote'),
  c('Worldwide'),
  c('worldwide'),
  c('Anywhere'),
  c('Anywhere in the World'),
  c('Remote - Global Anywhere'),
  c('Work from Home'),
  c('Remote (anywhere)'),
  c('Europe'),
  c('EMEA'),
  c('Asia'),
  c('North America'),
  c('South America'),
  c('Africa'),
  // Apac is a district of Uganda too.
  c('APAC'),
  c('Asia Pacific'),
  c('South Asia'),
  // A label the parser took for the place.
  c('Search by Location'),
  c('2 Locations'),
  c('Work locations'),
];

export const REMOTE_IN_COUNTRY = [
  c('Remote, US', 'US'),
  c('Remote - United States', 'US'),
  c('United States - Remote', 'US'),
  c('Remote - Canada', 'CA'),
  c('Remote - India', 'IN'),
  c('Remote US', 'US'),
  c('Remote UK', 'GB'),
  c('Remote - USA', 'US'),
  c('Remote (US)', 'US'),
  c('Remote Canada', 'CA'),
  c('Hiring Remotely in USA', 'US'),
  c('United States - Remote (any location)', 'US'),
  c('location_on\n                  Remote - Germany', 'DE'),
];

export const CITY_REGION_COUNTRY = [
  c('Bengaluru, Karnataka, India', 'IN'),
  c('London, England, United Kingdom', 'GB'),
  c('Hyderabad, Telangana, India', 'IN'),
  c('New York, New York, United States', 'US'),
  c('San Francisco, California, United States', 'US'),
  c('Madrid, Community of Madrid, Spain', 'ES'),
  c('Munich, Bavaria, Germany', 'DE'),
  c('Pune Division, Maharashtra, India', 'IN'),
  c('Paris, Île-de-France, France', 'FR'),
  c('Toronto, Ontario, Canada', 'CA'),
  c('Bengaluru East, Karnataka, India', 'IN'),
  c('Berlin, Berlin, Germany', 'DE'),
  c('Sydney, New South Wales, Australia', 'AU'),
  c('Cape Town, Western Cape, South Africa', 'ZA'),
  c('Cracow, Małopolskie, Poland', 'PL'),
  c('Bogotá, Distrito Capital, Colombia', 'CO'),
  c('Gothenburg, Västra Götaland County, Sweden', 'SE'),
  c('Skopje, Skopje Statistical Region, North Macedonia', 'MK'),
  c('Antwerp, Flemish Region, Belgium', 'BE'),
  c('Makati City, Metro Manila, Philippines', 'PH'),
  c('Greater London, England, United Kingdom', 'GB'),
  c('Gauteng, Gauteng, South Africa', 'ZA'),
  c('Eu, Normandy, France', 'FR'),
  c('Prague, Praha, hlavní město, Czech Republic', 'CZ'),
  c('McLean, Virginia, United States of America', 'US'),
];

export const CITY_COUNTRY = [
  c('New York, United States', 'US'),
  c('Singapore, Singapore', 'SG'),
  c('Berlin, Germany', 'DE'),
  c('England, United Kingdom', 'GB'),
  c('California, United States', 'US'),
  c('Ho Chi Minh City, Vietnam', 'VN'),
  c('Bangalore, India', 'IN'),
  c('Lima, Perú', 'PE'),
  c('Lisboa, Portugal', 'PT'),
  c('Bucharest, Romania', 'RO'),
  c('Île-de-France, France', 'FR'),
  c('Kraków, Poland', 'PL'),
  c('São Paulo, Brasil', 'BR'),
  c('Ciudad de México, México', 'MX'),
  c('Región Metropolitana de Santiago, Chile', 'CL'),
  c('Europe, Sweden', 'SE'),
];

// US state codes collide with country codes: CA, IN, IL, GA, DE, CO.
export const US_CITY_STATE_CODE = [
  c('San Francisco, CA', 'US'),
  c('New York, NY', 'US'),
  c('Austin, TX', 'US'),
  c('Seattle, WA', 'US'),
  c('Boston, MA', 'US'),
  c('Washington, DC', 'US'),
  c('McLean, VA', 'US'),
  c('McKinney, TX', 'US'),
  c('San Francisco, CA, US', 'US'),
  c('Atlanta, GA, US', 'US'),
  c('North Miami, FL, US', 'US'),
  c('Medford, OR, US', 'US'),
  c('New York, NY, New York, NY, US', 'US'),
  c('San Francisco, US', 'US'),
  // constructed
  c('Indianapolis, IN', 'US'),
  c('Chicago, IL', 'US'),
  c('Wilmington, DE', 'US'),
  c('Denver, CO', 'US'),
];

export const CITY_REGION_CODE = [
  c('Bengaluru, Karnataka, IN', 'IN'),
  c('Berlin, BERLIN, DE', 'DE'),
  c('Amsterdam, NH, NL', 'NL'),
  c('Munich, BAVARIA, DE', 'DE'),
  c('Bengaluru, KA,IN', 'IN'),
  c('Hyderabad, IN', 'IN'),
  c('Zwolle, OV, NL', 'NL'),
  c('Munich, BY,DE', 'DE'),
  c('Zürich, ZH, CH / Zürich, Zurich, CH', 'CH'),
  c('Екатеринбург, Свердловская область, RU', 'RU'),
  c('São Paulo, SP', 'BR'),
];

export const AREAS = [
  c('London Area, United Kingdom', 'GB'),
  c('San Francisco Bay Area', 'US'),
  c('Greater Bengaluru Area', 'IN'),
  c('New York City Metropolitan Area', 'US'),
  c('Mumbai Metropolitan Region', 'IN'),
  c('Lisbon Metropolitan Area', 'PT'),
  c('Greater Toronto Area, Canada', 'CA'),
  c('Zürich Metropolitan Area', 'CH'),
  c('Recife e Região', 'BR'),
  c('Lisboa e Região', 'PT'),
  // LinkedIn joins a metro's cities with a bare hyphen (a search card, 2026-11-18, and the store).
  c('Utica-Rome Area', 'US'),
  c('Raleigh-Durham-Chapel Hill Area', 'US'),
  c('Blacksburg-Christiansburg-Radford Area', 'US'),
  c('Greater Kitchener-Cambridge-Waterloo Metropolitan Area', 'CA'),
  c('Arnhem-Nijmegen Region', 'NL'),
  // constructed: a town whose own name holds hyphens stays one place.
  c('Stratford-upon-Avon', 'GB'),
];

export const CITY_ALONE = [
  c('München', 'DE'),
  c('Kraków', 'PL'),
  c('Bucureşti', 'RO'),
  c('東京', 'JP'),
  c('東京都, 日本', 'JP'),
  c('上海市', 'CN'),
  c('北京市', 'CN'),
  c('서울', 'KR'),
  c('台北', 'TW'),
  c('กรุงเทพมหานคร', 'TH'),
  c('القاهرة مصر', 'EG'),
  c('أبو ظبي', 'AE'),
  c('Île De France', 'FR'),
  // constructed
  c('NYC', 'US'),
  c('Tbilisi', 'GE'),
  c('Batumi', 'GE'),
];

export const SEVERAL_PLACES = [
  c('US / Remote (US)', 'US'),
  c('Bengaluru, KA, IN / Bengaluru, Karnataka, IN', 'IN'),
  c('Remote, Canada; Remote, United States', 'CA', 'US'),
  c('Remote - India (Bengaluru, Chennai, Gurugram, Hyderabad, Noida, or Pune)', 'IN'),
  c('Utah | Remote', 'US'),
  c('Remote - Hungary; Sofia, Bulgaria', 'BG', 'HU'),
  c('United States / Chicago, IL - Remote (any location)', 'US'),
  c('United Kingdom - Remote; United States - Remote', 'GB', 'US'),
  c(
    'Ukraine / Czech Republic / Poland / Spain / Portugal - Remote (any location)',
    'CZ',
    'ES',
    'PL',
    'PT',
    'UA',
  ),
  c('US - Boston, MA ; US - Houston, TX', 'US'),
  c(
    'UA / PL / LT / EE / FR / ES / Remote (UA; PL; LT; EE; FR; ES)',
    'EE',
    'ES',
    'FR',
    'LT',
    'PL',
    'UA',
  ),
  c('Argentina, Brazil, Chile, Colombia, Mexico', 'AR', 'BR', 'CL', 'CO', 'MX'),
  c('Dallas, TX; Denver, CO; Des Moines, IA', 'US'),
];

// Several places with no separator, as some boards join them.
export const RUN_TOGETHER = [
  c('Mars Hill, North Carolina, United StatesAsheville, North Carolina, United States', 'US'),
  c('Pylaia, Central Macedonia, GreeceAthens, Attica, Greece', 'GR'),
  c('Bengaluru, Karnataka, IndiaPune, Maharashtra, India', 'IN'),
  c(
    'Mexico City, MexicoArgentinaPeruRomaniaPolandBratislava, Bratislava Region, Slovakia',
    'AR',
    'MX',
    'PE',
    'PL',
    'RO',
    'SK',
  ),
  c('Select locationVietnamMalaysiaAustraliaThailandHongkong', 'AU', 'HK', 'MY', 'TH', 'VN'),
];

/** The country and the US state share the name; the rest of the string decides. */
export const GEORGIA = [
  c('Tbilisi, Georgia', 'GE'),
  c('Cobalt Heron • Tbilisi, Georgia', 'GE'),
  c('Batumi, Georgia', 'GE'),
  c('Atlanta, Georgia, United States', 'US'),
  c('Warner Robins, Georgia, United States', 'US'),
  c('Atlanta, Georgia, US', 'US'),
  c('Georgia, US', 'US'),
  c('US - Georgia - Macon', 'US'),
  c('Atlanta, Georgia', 'US'),
  // From Ashby's board API: the Athens in the US state.
  c('Athens, Georgia', 'US'),
  c('Georgia, Armenia, Kazakhstan, Kyrgyzstan, Uzbekistan', 'AM', 'GE', 'KG', 'KZ', 'UZ'),
  c('Armenia, Cyprus, Georgia, Italy, Montenegro, Poland', 'AM', 'CY', 'GE', 'IT', 'ME', 'PL'),
  // constructed: a stated country that lacks the city
  c('Tbilisi, Georgia, United States', 'GE'),
];

/** constructed: a city name several countries share, settled by what follows it. */
export const CITY_COLLISIONS = [
  c('London, Ontario, Canada', 'CA'),
  c('London, Ontario', 'CA'),
  c('Paris, Texas', 'US'),
  c('Cambridge, MA', 'US'),
  c('Cambridge, United Kingdom', 'GB'),
  c('Vancouver, WA', 'US'),
  c('Vancouver, British Columbia, Canada', 'CA'),
  // From Ashby's board API: state first, city second.
  c('Indiana, Indianapolis', 'US'),
];

/** From the store; each once tripped a rule of the resolver. */
export const SPELLING = [
  // ISO's English name is "Moldova, Republic of".
  c('Moldova', 'MD'),
  // JS read "ş" as a word edge and cut "in" out of the city.
  c('Chişinău', 'MD'),
  c('Chişinău, Chișinău, Moldova', 'MD'),
  c('Damascus, Syria', 'SY'),
  // Split at "aZ" as if two places had run together.
  c('Durban, KwaZulu-Natal, South Africa', 'ZA'),
  // "South" and "East" alone are regions of Cameroon.
  c('Rotterdam, South Holland, Netherlands', 'NL'),
  c('South San Francisco, CA, US', 'US'),
  c('Brno, South Moravia, Czechia', 'CZ'),
  // A region beside the countries keeps it a list.
  c('Europe, South Africa, UK', ...new Set([...(resolveRegion('Europe')?.countries ?? []), 'ZA'])),
];

export const ALL_CASES: Record<string, PlaceCase[]> = {
  COUNTRY_ALONE,
  NO_COUNTRY,
  REMOTE_IN_COUNTRY,
  CITY_REGION_COUNTRY,
  CITY_COUNTRY,
  US_CITY_STATE_CODE,
  CITY_REGION_CODE,
  AREAS,
  CITY_ALONE,
  SEVERAL_PLACES,
  RUN_TOGETHER,
  GEORGIA,
  CITY_COLLISIONS,
  SPELLING,
};
