import { createContext, useContext } from 'react';

export const BaseUrlContext = createContext('');

export function useBaseUrl(): string {
  return useContext(BaseUrlContext);
}
