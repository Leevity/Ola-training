import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppBoundary } from '@ola/classroom-ui/app-boundary';
import '../../shared/design-tokens.css';
import '@ola/classroom-ui/styles.css';
import '@ola/classroom-ui/assistant.css';
import '@ola/classroom-ui/learner-ui.css';
import '@ola/classroom-ui/voice.css';
import '@ola/classroom-ui/app-boundary.css';
import './styles.css';
import '../../shared/desktop-system.css';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppBoundary app="learner">
      <App />
    </AppBoundary>
  </React.StrictMode>,
);
