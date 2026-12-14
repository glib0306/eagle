// QR Generator renderer entry point.
import { createRoot } from 'react-dom/client';
import { configureLogo } from '@shared/icons';
import App from './App';
import './styles.css';

configureLogo({ alt: 'QR Generator' });
window.addEventListener('unhandledrejection', (e) => { console.error('Unhandled promise rejection', e.reason); });
createRoot(document.getElementById('root')!).render(<App />);
