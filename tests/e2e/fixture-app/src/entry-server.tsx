import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router';
import { App } from './App';
import { BaseUrlContext } from './BaseUrlContext';

export interface RenderResult {
  html: string;
  initialDataScript: string;
}

export function render(url: string, baseUrl: string): RenderResult {
  const initialData = { baseUrl };

  const html = renderToString(
    <BaseUrlContext.Provider value={baseUrl}>
      <StaticRouter location={url}>
        <App />
      </StaticRouter>
    </BaseUrlContext.Provider>,
  );

  const initialDataScript = `<script>window.__INITIAL_DATA__=${JSON.stringify(initialData)}</script>`;

  return { html, initialDataScript };
}
