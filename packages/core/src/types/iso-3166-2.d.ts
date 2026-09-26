declare module 'iso-3166-2' {
  interface Subdivision {
    type: string;
    name: string;
    countryName: string;
    countryCode: string;
    code: string;
    regionCode: string;
  }
  interface CountryData {
    name: string;
    sub: Record<string, { type: string; name: string }>;
  }
  const iso31662: {
    subdivision(code: string): Subdivision | null;
    country(code: string): CountryData | null;
    data: Record<string, CountryData>;
    codes: Record<string, string>;
  };
  export default iso31662;
}
