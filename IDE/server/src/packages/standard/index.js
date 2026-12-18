'use strict';
// The standard modules that ship with Eagle Engine. The module store lists them next to the .epkg files of the store
// folder; installing one imports it like a store file (checked, checksummed, registered), so it upgrades, rolls back
// and uninstalls like any package. A file of the same name and version in the store folder takes precedence.
const SOURCES = [require('./erp-base'), require('./erp-accounts'), require('./erp-stock'), require('./erp-trade').selling, require('./erp-trade').buying, require('./erp-manufacturing'), require('./erp-hr')];

const fileOf = (m) => m.manifest.name + '-' + m.manifest.version + '.epkg';
// Each module as the package document an .epkg file holds (format 2: setup and extensions).
function documents() {
  return SOURCES.map((m) => ({ file: fileOf(m), doc: { format: 'eagle-package', formatVersion: 2, manifest: m.manifest, contents: m.contents, checksum: require('../manager').checksum(m.manifest, m.contents) } }));
}
function find(file) { const d = documents().find((x) => x.file === file); return d ? d.doc : null; }

module.exports = { documents, find };
