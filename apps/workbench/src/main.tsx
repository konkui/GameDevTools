import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import '@gdk/ui/styles.css';
import '@gdk/ui/app.css';
import './styles/workbench.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
