import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@gdk/ui/styles.css';
import '@gdk/ui/app.css';
import Page from './Page';

createRoot(document.getElementById('root')!).render(
  <StrictMode><Page /></StrictMode>,
);
