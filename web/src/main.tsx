import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { beginIdentityHandoff, captureAndScrubIdentityReturn, completeIdentityReturn, type HandoffStorage } from './identity-handoff';
import { meetingIdFromPath } from './MeetingPage';
import type { MeetingIdentity } from './MeetingPage';
import { takeLinkToken } from './personal-link';
import { readSuiteConfig } from './suite';
import './styles.css';

const tabStorage = (): HandoffStorage | undefined => { try { return window.sessionStorage; } catch { return undefined; } };
const storage = tabStorage();
// Scrub a Foundation return from the address bar, and settle the pending handoff, before anything renders.
const returned = completeIdentityReturn(captureAndScrubIdentityReturn(window), storage, meetingIdFromPath(window.location.pathname));
const identity: MeetingIdentity = {
  returned,
  start: async (options) => { window.location.assign(await beginIdentityHandoff({ ...options, origin: window.location.origin, storage })); },
};

const linkToken = takeLinkToken(window);
// Opening a personal link in a tab that already shows the meeting changes only the address, so load the page again.
window.addEventListener('hashchange', () => { if (window.location.hash.startsWith('#token=')) window.location.reload(); });

const { theme } = readSuiteConfig();
if (theme) document.documentElement.dataset.theme = theme;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
<App identity={identity} linkToken={linkToken}/>
  </StrictMode>,
);
