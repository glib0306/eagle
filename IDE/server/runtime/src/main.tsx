// Eagle App Runtime entry point.
import { createRoot } from 'react-dom/client';
import App from './App';
import { startA11y } from '@shared/a11y';
import '@shared/interface.css';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
// Names for icon buttons, unlabelled fields and page regions, for screen readers (SRS 5.4).
startA11y();

// Web edition: the service worker lets the runtime open without the network (browsers allow it on https and on this
// computer). The exe carries the runtime's files itself.
if ('serviceWorker' in navigator && window.isSecureContext && /^https?:$/.test(location.protocol) && location.hostname !== 'app.eagle.local') {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => undefined); });
}
