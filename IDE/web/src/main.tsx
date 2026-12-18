// Eagle IIMS IDE renderer entry point.
import { createRoot } from 'react-dom/client';
import { configureLogo } from '@shared/icons';
import { startA11y } from '@shared/a11y';
import App from './App';
import { initLanguage } from './lib/i18n';
// The look chosen on this computer, on <html> before the first paint.
import './lib/appearance';
import '@shared/interface.css';
// Console style of the administration pages, confined to the .adm pane by vite.config.ts.
import '@shared/base.css';
import './styles.css';
import './ide.css';

configureLogo({ alt: 'Eagle IIMS IDE', markRatio: 4 / 3, tileRatio: 1 });
window.addEventListener('unhandledrejection', (e) => { console.error('Unhandled promise rejection', e.reason); });
// English or Chinese, as last chosen on this computer: applied before the first paint.
initLanguage();
createRoot(document.getElementById('root')!).render(<App />);
// Names for icon buttons, unlabelled fields and page regions, for screen readers (SRS 5.4).
startA11y();
