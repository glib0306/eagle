// The Eagle Engine console pages inside the IDE use the IDE's language (lib/i18n.ts, with the console's dictionary).
// The language in the server's settings is the language of the server's own console in a browser: showing or saving
// it here does not switch the IDE (File › Settings › Language does).
export { LANGUAGES, tr, language } from '../lib/i18n';
export function setLanguage(_lang: string | undefined) { /* the server console's language, not the IDE's */ }
