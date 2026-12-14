'use strict';
// ISO data formats used across Eagle IIMS: ISO 8601 dates and times, ISO 4217 currencies, ISO 3166-1 countries and
// ISO 80000 / SI units of measurement. Pure data and functions (no require): Eagle Engine validates with them and the
// IDE loads this same file as an ES module (vite: eagle-server-cjs, alias @isoformats) for its pick-lists and formats.

const pad = (n, w) => String(n).padStart(w || 2, '0');

// ISO 8601: calendar date YYYY-MM-DD, local time hh:mm:ss, and both joined by a space (ISO 8601-1 5.4.2, the
// readable form used on screen) or by T with the UTC offset (the complete representation used in files and exports).
function isoDate(v) { const d = toDate(v); return d ? d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) : ''; }
function isoTime(v) { const d = toDate(v); return d ? pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) : ''; }
function isoDateTime(v) { const d = toDate(v); return d ? isoDate(d) + ' ' + isoTime(d) : ''; }
function isoTimestamp(v) {
  const d = toDate(v);
  if (!d) return '';
  const off = -d.getTimezoneOffset();
  return isoDate(d) + 'T' + isoTime(d) + (off === 0 ? 'Z' : (off > 0 ? '+' : '-') + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60));
}
function toDate(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v + 'T00:00:00' : v);
  return isNaN(d.getTime()) ? null : d;
}
// True for an ISO 8601 calendar date that exists (2026-02-30 does not).
function isIsoDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

// ISO 4217: code, numeric code, minor units, name (the currencies of the markets Eagle IIMS serves; codes not in the
// list are refused rather than guessed).
const CURRENCIES = [
  ['CNY', 156, 2, 'Yuan Renminbi'], ['HKD', 344, 2, 'Hong Kong Dollar'], ['MOP', 446, 2, 'Pataca'], ['TWD', 901, 2, 'New Taiwan Dollar'],
  ['USD', 840, 2, 'US Dollar'], ['EUR', 978, 2, 'Euro'], ['GBP', 826, 2, 'Pound Sterling'], ['JPY', 392, 0, 'Yen'], ['KRW', 410, 0, 'Won'],
  ['SGD', 702, 2, 'Singapore Dollar'], ['MYR', 458, 2, 'Malaysian Ringgit'], ['THB', 764, 2, 'Baht'], ['VND', 704, 0, 'Dong'],
  ['IDR', 360, 2, 'Rupiah'], ['PHP', 608, 2, 'Philippine Peso'], ['INR', 356, 2, 'Indian Rupee'], ['PKR', 586, 2, 'Pakistan Rupee'],
  ['BDT', 50, 2, 'Taka'], ['LKR', 144, 2, 'Sri Lanka Rupee'], ['NPR', 524, 2, 'Nepalese Rupee'], ['MMK', 104, 2, 'Kyat'], ['KHR', 116, 2, 'Riel'],
  ['LAK', 418, 2, 'Lao Kip'], ['MNT', 496, 2, 'Tugrik'], ['KZT', 398, 2, 'Tenge'], ['UZS', 860, 2, 'Uzbekistan Sum'], ['RUB', 643, 2, 'Russian Ruble'],
  ['AUD', 36, 2, 'Australian Dollar'], ['NZD', 554, 2, 'New Zealand Dollar'], ['CAD', 124, 2, 'Canadian Dollar'], ['MXN', 484, 2, 'Mexican Peso'],
  ['BRL', 986, 2, 'Brazilian Real'], ['ARS', 32, 2, 'Argentine Peso'], ['CLP', 152, 0, 'Chilean Peso'], ['COP', 170, 2, 'Colombian Peso'], ['PEN', 604, 2, 'Sol'],
  ['CHF', 756, 2, 'Swiss Franc'], ['SEK', 752, 2, 'Swedish Krona'], ['NOK', 578, 2, 'Norwegian Krone'], ['DKK', 208, 2, 'Danish Krone'],
  ['PLN', 985, 2, 'Zloty'], ['CZK', 203, 2, 'Czech Koruna'], ['HUF', 348, 2, 'Forint'], ['RON', 946, 2, 'Romanian Leu'], ['TRY', 949, 2, 'Turkish Lira'],
  ['UAH', 980, 2, 'Hryvnia'], ['ILS', 376, 2, 'New Israeli Sheqel'], ['AED', 784, 2, 'UAE Dirham'], ['SAR', 682, 2, 'Saudi Riyal'], ['QAR', 634, 2, 'Qatari Rial'],
  ['KWD', 414, 3, 'Kuwaiti Dinar'], ['BHD', 48, 3, 'Bahraini Dinar'], ['OMR', 512, 3, 'Rial Omani'], ['IRR', 364, 2, 'Iranian Rial'], ['EGP', 818, 2, 'Egyptian Pound'],
  ['ZAR', 710, 2, 'Rand'], ['NGN', 566, 2, 'Naira'], ['KES', 404, 2, 'Kenyan Shilling'], ['ETB', 230, 2, 'Ethiopian Birr'], ['MAD', 504, 2, 'Moroccan Dirham'], ['DZD', 12, 2, 'Algerian Dinar']
].map((c) => ({ code: c[0], numeric: pad(c[1], 3), minorUnits: c[2], name: c[3] }));

// ISO 3166-1: alpha-2 code and English short name.
const COUNTRIES = ('AD Andorra|AE United Arab Emirates|AF Afghanistan|AG Antigua and Barbuda|AI Anguilla|AL Albania|AM Armenia|AO Angola|AQ Antarctica|AR Argentina|' +
  'AS American Samoa|AT Austria|AU Australia|AW Aruba|AX Åland Islands|AZ Azerbaijan|BA Bosnia and Herzegovina|BB Barbados|BD Bangladesh|BE Belgium|' +
  'BF Burkina Faso|BG Bulgaria|BH Bahrain|BI Burundi|BJ Benin|BL Saint Barthélemy|BM Bermuda|BN Brunei Darussalam|BO Bolivia|BQ Bonaire, Sint Eustatius and Saba|' +
  'BR Brazil|BS Bahamas|BT Bhutan|BV Bouvet Island|BW Botswana|BY Belarus|BZ Belize|CA Canada|CC Cocos (Keeling) Islands|CD Congo, Democratic Republic of the|' +
  'CF Central African Republic|CG Congo|CH Switzerland|CI Côte d\'Ivoire|CK Cook Islands|CL Chile|CM Cameroon|CN China|CO Colombia|CR Costa Rica|CU Cuba|' +
  'CV Cabo Verde|CW Curaçao|CX Christmas Island|CY Cyprus|CZ Czechia|DE Germany|DJ Djibouti|DK Denmark|DM Dominica|DO Dominican Republic|DZ Algeria|' +
  'EC Ecuador|EE Estonia|EG Egypt|EH Western Sahara|ER Eritrea|ES Spain|ET Ethiopia|FI Finland|FJ Fiji|FK Falkland Islands (Malvinas)|FM Micronesia|' +
  'FO Faroe Islands|FR France|GA Gabon|GB United Kingdom|GD Grenada|GE Georgia|GF French Guiana|GG Guernsey|GH Ghana|GI Gibraltar|GL Greenland|GM Gambia|' +
  'GN Guinea|GP Guadeloupe|GQ Equatorial Guinea|GR Greece|GS South Georgia and the South Sandwich Islands|GT Guatemala|GU Guam|GW Guinea-Bissau|GY Guyana|' +
  'HK Hong Kong|HM Heard Island and McDonald Islands|HN Honduras|HR Croatia|HT Haiti|HU Hungary|ID Indonesia|IE Ireland|IL Israel|IM Isle of Man|IN India|' +
  'IO British Indian Ocean Territory|IQ Iraq|IR Iran|IS Iceland|IT Italy|JE Jersey|JM Jamaica|JO Jordan|JP Japan|KE Kenya|KG Kyrgyzstan|KH Cambodia|' +
  'KI Kiribati|KM Comoros|KN Saint Kitts and Nevis|KP Korea, Democratic People\'s Republic of|KR Korea, Republic of|KW Kuwait|KY Cayman Islands|KZ Kazakhstan|' +
  'LA Lao People\'s Democratic Republic|LB Lebanon|LC Saint Lucia|LI Liechtenstein|LK Sri Lanka|LR Liberia|LS Lesotho|LT Lithuania|LU Luxembourg|LV Latvia|' +
  'LY Libya|MA Morocco|MC Monaco|MD Moldova|ME Montenegro|MF Saint Martin (French part)|MG Madagascar|MH Marshall Islands|MK North Macedonia|ML Mali|' +
  'MM Myanmar|MN Mongolia|MO Macao|MP Northern Mariana Islands|MQ Martinique|MR Mauritania|MS Montserrat|MT Malta|MU Mauritius|MV Maldives|MW Malawi|' +
  'MX Mexico|MY Malaysia|MZ Mozambique|NA Namibia|NC New Caledonia|NE Niger|NF Norfolk Island|NG Nigeria|NI Nicaragua|NL Netherlands|NO Norway|NP Nepal|' +
  'NR Nauru|NU Niue|NZ New Zealand|OM Oman|PA Panama|PE Peru|PF French Polynesia|PG Papua New Guinea|PH Philippines|PK Pakistan|PL Poland|' +
  'PM Saint Pierre and Miquelon|PN Pitcairn|PR Puerto Rico|PS Palestine, State of|PT Portugal|PW Palau|PY Paraguay|QA Qatar|RE Réunion|RO Romania|' +
  'RS Serbia|RU Russian Federation|RW Rwanda|SA Saudi Arabia|SB Solomon Islands|SC Seychelles|SD Sudan|SE Sweden|SG Singapore|' +
  'SH Saint Helena, Ascension and Tristan da Cunha|SI Slovenia|SJ Svalbard and Jan Mayen|SK Slovakia|SL Sierra Leone|SM San Marino|SN Senegal|SO Somalia|' +
  'SR Suriname|SS South Sudan|ST Sao Tome and Principe|SV El Salvador|SX Sint Maarten (Dutch part)|SY Syrian Arab Republic|SZ Eswatini|' +
  'TC Turks and Caicos Islands|TD Chad|TF French Southern Territories|TG Togo|TH Thailand|TJ Tajikistan|TK Tokelau|TL Timor-Leste|TM Turkmenistan|' +
  'TN Tunisia|TO Tonga|TR Türkiye|TT Trinidad and Tobago|TV Tuvalu|TW Taiwan, Province of China|TZ Tanzania|UA Ukraine|UG Uganda|' +
  'UM United States Minor Outlying Islands|US United States of America|UY Uruguay|UZ Uzbekistan|VA Holy See|VC Saint Vincent and the Grenadines|' +
  'VE Venezuela|VG Virgin Islands (British)|VI Virgin Islands (U.S.)|VN Viet Nam|VU Vanuatu|WF Wallis and Futuna|WS Samoa|YE Yemen|YT Mayotte|' +
  'ZA South Africa|ZM Zambia|ZW Zimbabwe').split('|').map((x) => ({ code: x.slice(0, 2), name: x.slice(3) }));

// ISO 80000 / SI units (and the accepted non-SI units of industry) for measured values, grouped by quantity.
const UNITS = [
  ['Length', 'm', 'metre'], ['Length', 'mm', 'millimetre'], ['Length', 'cm', 'centimetre'], ['Length', 'km', 'kilometre'], ['Length', 'µm', 'micrometre'],
  ['Mass', 'kg', 'kilogram'], ['Mass', 'g', 'gram'], ['Mass', 'mg', 'milligram'], ['Mass', 't', 'tonne'],
  ['Time', 's', 'second'], ['Time', 'ms', 'millisecond'], ['Time', 'min', 'minute'], ['Time', 'h', 'hour'], ['Time', 'd', 'day'],
  ['Temperature', '°C', 'degree Celsius'], ['Temperature', 'K', 'kelvin'],
  ['Pressure', 'Pa', 'pascal'], ['Pressure', 'kPa', 'kilopascal'], ['Pressure', 'MPa', 'megapascal'], ['Pressure', 'bar', 'bar'], ['Pressure', 'mbar', 'millibar'],
  ['Volume', 'm³', 'cubic metre'], ['Volume', 'L', 'litre'], ['Volume', 'mL', 'millilitre'],
  ['Flow', 'm³/h', 'cubic metre per hour'], ['Flow', 'L/min', 'litre per minute'], ['Flow', 'L/s', 'litre per second'], ['Flow', 'kg/h', 'kilogram per hour'],
  ['Speed', 'm/s', 'metre per second'], ['Speed', 'km/h', 'kilometre per hour'], ['Speed', 'm/min', 'metre per minute'],
  ['Rotation', 'r/min', 'revolution per minute'], ['Frequency', 'Hz', 'hertz'], ['Frequency', 'kHz', 'kilohertz'],
  ['Energy', 'J', 'joule'], ['Energy', 'kJ', 'kilojoule'], ['Energy', 'kWh', 'kilowatt hour'], ['Energy', 'MWh', 'megawatt hour'],
  ['Power', 'W', 'watt'], ['Power', 'kW', 'kilowatt'], ['Power', 'MW', 'megawatt'], ['Power', 'kvar', 'kilovar'], ['Power', 'kVA', 'kilovolt ampere'],
  ['Electric', 'V', 'volt'], ['Electric', 'kV', 'kilovolt'], ['Electric', 'mV', 'millivolt'], ['Electric', 'A', 'ampere'], ['Electric', 'mA', 'milliampere'], ['Electric', 'Ω', 'ohm'],
  ['Force', 'N', 'newton'], ['Force', 'kN', 'kilonewton'], ['Torque', 'N·m', 'newton metre'],
  ['Light', 'lx', 'lux'], ['Light', 'cd', 'candela'], ['Sound', 'dB', 'decibel'],
  ['Concentration', 'mol/L', 'mole per litre'], ['Concentration', 'mg/L', 'milligram per litre'], ['Concentration', 'ppm', 'parts per million'], ['Acidity', 'pH', 'pH'],
  ['Conductivity', 'S/m', 'siemens per metre'], ['Conductivity', 'µS/cm', 'microsiemens per centimetre'],
  ['Area', 'm²', 'square metre'], ['Area', 'ha', 'hectare'], ['Angle', '°', 'degree'], ['Angle', 'rad', 'radian'],
  ['Ratio', '%', 'percent'], ['Ratio', '%RH', 'percent relative humidity'], ['Count', 'pcs', 'pieces'], ['Count', '1', 'one (dimensionless)']
].map((u) => ({ quantity: u[0], symbol: u[1], name: u[2] }));

const currencyOf = (code) => CURRENCIES.find((c) => c.code === String(code || '').toUpperCase()) || null;
const countryOf = (code) => COUNTRIES.find((c) => c.code === String(code || '').toUpperCase()) || null;
const unitOf = (symbol) => UNITS.find((u) => u.symbol === String(symbol || '').trim()) || null;

module.exports = { isoDate, isoTime, isoDateTime, isoTimestamp, isIsoDate, CURRENCIES, COUNTRIES, UNITS, currencyOf, countryOf, unitOf };
