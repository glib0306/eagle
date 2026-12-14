// Small text helpers shared by the code editor, charts, reports and CSV exports.
export function escHtml(s: unknown): string { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
export function csvCell(s: string): string { return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
