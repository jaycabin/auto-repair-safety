import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/fonts.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/overview.css';
import './styles/live.css';
import './styles/events.css';
import './styles/rules.css';
import './styles/settings.css';
import './styles/lucian.css';
import './styles/overlays.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
