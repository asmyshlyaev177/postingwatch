export interface InitialData {
  baseUrl: string;
}

declare global {
  interface Window {
    __INITIAL_DATA__?: InitialData;
  }
}
