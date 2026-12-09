import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { applyCtgTheme, readSavedCtgTheme } from './hooks/useCtgTheme';
import './index.css';
import './styles/ctg-theme.css';

// Aplica tema institucional CTG (dark/light) antes da primeira renderização (compatível com CSP estrita)
applyCtgTheme(readSavedCtgTheme(), false);

if ('serviceWorker' in navigator && import.meta.env.VITE_HOST_MODE !== 'ctg') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
