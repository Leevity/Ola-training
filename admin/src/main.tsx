import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppBoundary } from '@ola/classroom-ui/app-boundary';
import '../../shared/design-tokens.css';
import '@ola/classroom-ui/styles.css';
import '@ola/classroom-ui/app-boundary.css';
import './styles.css';
import './prototype/shell.css';
import '../../shared/desktop-system.css';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppBoundary app="admin">
      <App />
    </AppBoundary>
  </React.StrictMode>,
);
