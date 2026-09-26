import { hydrateRoot, createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { BaseUrlContext } from './BaseUrlContext';
import './types';

const baseUrl = window.__INITIAL_DATA__?.baseUrl ?? window.location.origin;
const root = document.getElementById('root')!;

if (root.innerHTML.trim() !== '') {
  hydrateRoot(
    root,
    <BaseUrlContext.Provider value={baseUrl}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </BaseUrlContext.Provider>,
  );
} else {
  createRoot(root).render(
    <BaseUrlContext.Provider value={baseUrl}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </BaseUrlContext.Provider>,
  );
}
