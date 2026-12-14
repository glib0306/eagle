// Languages of the Eagle IIMS IDE: English (the source language) and Chinese, nothing else. Applied by the translation
// engine (server/i18n-engine.ts: the page is translated as it renders, and going back to English needs no reload) with
// two dictionaries: the base one (server/dict.ts, its wording wins) and the IDE's own (i18n-zh.json).
// Never translated: values typed by users, code, and user content: page designs, business data, spreadsheets, code
// editors and item names (data-no-translate); see skip below.
import IDE_ZH from './i18n-zh.json';
import { ZH as CONSOLE_ZH, PATTERNS } from '../server/dict';
import { createLanguage } from '../server/i18n-engine';

export { LANGUAGES } from '../server/i18n-engine';
export type { Language } from '../server/i18n-engine';

const ZH: Record<string, string> = Object.assign({}, CONSOLE_ZH);
Object.keys(IDE_ZH).forEach((k) => { if (!Object.prototype.hasOwnProperty.call(ZH, k)) ZH[k] = (IDE_ZH as Record<string, string>)[k]; });

const ide = createLanguage({
  dict: ZH,
  patterns: PATTERNS,
  store: 'ide.language',
  skip: '.code-editor,.ui-canvas,.sheet,.report-preview,.grid-table.data td:not(.nowrap)'
});
export const { tr, t, hasTranslation, language, onLanguage, setLanguage, initLanguage } = ide;
