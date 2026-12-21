import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { beginIdentityHandoff, captureAndScrubIdentityReturn, completeIdentityReturn, type HandoffStorage } from './identity-handoff';
import { meetingIdFromPath } from './MeetingPage';
import type { MeetingIdentity } from './MeetingPage';
import './styles.css';

const tabStorage = (): HandoffStorage | undefined => { try { return window.sessionStorage; } catch { return undefined; } };
const storage = tabStorage();
// Scrub a Foundation return from the address bar, and settle the pending handoff, before anything renders.
const returned = completeIdentityReturn(captureAndScrubIdentityReturn(window), storage, meetingIdFromPath(window.location.pathname));
const identity: MeetingIdentity = {
  returned,
  start: async (options) => { window.location.assign(await beginIdentityHandoff({ ...options, origin: window.location.origin, storage })); },
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
<App identity={identity} />
  </StrictMode>,
);
