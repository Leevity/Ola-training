import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppBoundary } from '@ola/classroom-ui/app-boundary';
import { registerServiceWorker } from './pwa';
import '../../shared/design-tokens.css';
import '@ola/classroom-ui/styles.css';
import '@ola/classroom-ui/assistant.css';
import '@ola/classroom-ui/learner-ui.css';
import '@ola/classroom-ui/voice.css';
import '@ola/classroom-ui/app-boundary.css';
import './mobile.css';
import './details.css';
import './social.css';
import './overrides.css';
import './live.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppBoundary app="mobile">
      <App />
    </AppBoundary>
  </React.StrictMode>,
);
registerServiceWorker();
