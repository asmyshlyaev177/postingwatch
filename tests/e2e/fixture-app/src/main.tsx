import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { GenericJobsList } from './pages/GenericJobsList';
import { GenericJobDetail } from './pages/GenericJobDetail';
import { AuthWall } from './pages/AuthWall';
import { BotChallenge } from './pages/BotChallenge';
import { ErrorPage } from './pages/ErrorPage';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        {/* Generic handler routes — "generic" doesn't match any specific handler */}
        <Route path="/generic/jobs" element={<GenericJobsList />} />
        <Route path="/generic/jobs/:id" element={<GenericJobDetail />} />

        {/* Scenario pages for negative test cases */}
        <Route path="/scenarios/auth-wall" element={<AuthWall />} />
        <Route path="/scenarios/bot-challenge" element={<BotChallenge />} />
        <Route path="/scenarios/error" element={<ErrorPage />} />

        <Route path="*" element={<p>Route not found</p>} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
