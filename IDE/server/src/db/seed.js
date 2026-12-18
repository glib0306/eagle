'use strict';
// Idempotent reference data. Existing roles keep their (possibly customised) permissions;
// only newly created roles receive the defaults below.
const db = require('../core/db');

const PERMISSIONS = [
  ['server.view', 'Server', 'View Eagle Engine dashboard and status'],
  ['server.control', 'Server', 'Start, stop and restart Eagle Engine and the ECU'],
  ['settings.view', 'Settings', 'View server settings'],
  ['settings.manage', 'Settings', 'Change server settings and import configuration'],
  ['users.view', 'Security', 'View users'],
  ['users.manage', 'Security', 'Create, edit, activate and deactivate users'],
  ['roles.manage', 'Security', 'Create and edit roles and permissions'],
  ['security.manage', 'Security', 'Change the security policy'],
  ['audit.view', 'Audit', 'View the audit trail'],
  ['logs.view', 'Logs', 'View system, execution and error logs'],
  ['logs.manage', 'Logs', 'Export, archive and clear logs'],
  ['monitoring.view', 'Monitoring', 'View monitoring and resources'],
  ['services.view', 'Services', 'View business services'],
  ['services.control', 'Services', 'Start and stop business services'],
  ['projects.view', 'Projects', 'View business projects'],
  ['projects.manage', 'Projects', 'Create, edit, deploy and stop business projects'],
  ['packages.view', 'Packages', 'View business packages'],
  ['packages.manage', 'Packages', 'Build, import, export and delete packages'],
  ['packages.deploy', 'Packages', 'Install, upgrade, roll back and uninstall packages'],
  ['activities.view', 'Development', 'View business activities'],
  ['activities.manage', 'Development', 'Create and edit business activities'],
  ['scripts.view', 'Development', 'View business scripts'],
  ['scripts.manage', 'Development', 'Create and edit business scripts'],
  ['workflows.view', 'Development', 'View workflows'],
  ['workflows.manage', 'Development', 'Create and edit workflows'],
  ['events.publish', 'Execution', 'Publish business events'],
  ['executions.view', 'Execution', 'View executions'],
  ['executions.run', 'Execution', 'Start executions'],
  ['executions.control', 'Execution', 'Cancel, pause, resume and retry any execution'],
  ['triggers.manage', 'Execution', 'Manage schedules and event triggers'],
  ['tasks.assign', 'Execution', 'Assign activities and approvals to users or roles'],
  ['messages.broadcast', 'Execution', 'Send a message to every user of a role'],
  ['devices.view', 'CPS', 'View devices, channels and measurements'],
  ['devices.manage', 'CPS', 'Register and configure devices, gateways and channels'],
  ['devices.command', 'CPS', 'Send commands to physical equipment'],
  ['alarms.acknowledge', 'CPS', 'Acknowledge equipment alarms'],
  ['models.view', 'Models', 'View prediction models, their versions and evaluations'],
  ['models.manage', 'Models', 'Create, train, evaluate and deploy prediction models'],
  ['models.run', 'Models', 'Get predictions from deployed models (API and activities)'],
  ['database.view', 'Database', 'View business data models and the data in BizDB application tables'],
  ['database.manage', 'Database', 'Apply data models and change data in BizDB application tables'],
  ['datasources.manage', 'Database', 'Connect external local databases (MySQL / MariaDB) and choose the tables Eagle may read'],
  ['documents.view', 'Documents', 'Find, read and download documents (and those attached to rows the user may read)'],
  ['documents.manage', 'Documents', 'Upload documents and new versions, change their details, folders and the trash'],
  ['reports.manage', 'Reports', 'Schedule reports that run by themselves and save their Excel or CSV file in Documents'],
  ['ai.use', 'AI', 'Use the local AI model through Eagle Engine\'s AI gateway (nothing is sent to the internet)'],
  ['ai.manage', 'AI', 'Register, import, test, enable and disable local AI models; view the inference log and its usage'],
  ['integrations.manage', 'Integration', 'Manage external integrations'],
  ['backup.manage', 'Backup', 'Create and download database backups'],
  ['backup.restore', 'Backup', 'Restore BizDB from a backup (a safety backup is taken first)'],
  ['enterprise.view', 'Enterprise', 'View enterprises, organizations, departments, positions and personnel'],
  ['enterprise.manage', 'Enterprise', 'Register enterprises and maintain organizations, departments and positions'],
  ['personnel.manage', 'Enterprise', 'Maintain personnel records and link them to user accounts'],
  ['business.view', 'Business', 'View business registrations'],
  ['business.manage', 'Business', 'Register, change, suspend and disable business applications'],
  ['appconfig.view', 'Configuration', 'View ERP and MES configuration'],
  ['appconfig.manage', 'Configuration', 'Change and apply ERP and MES configuration'],
  ['updates.manage', 'Updates', 'Check the update repository and install package updates'],
  ['iso.view', 'ISO', 'View the ISO conformance assessment and export the evidence report'],
  ['quality.manage', 'ISO', 'Review design changes, manage nonconformities and corrective actions, record audits and reviews (ISO 9001)']
];

const VIEW = PERMISSIONS.map((p) => p[0]).filter((c) => /\.view$/.test(c));
const DEV = ['server.view', 'projects.view', 'projects.manage', 'packages.view', 'packages.manage', 'activities.view', 'activities.manage',
  'scripts.view', 'scripts.manage', 'workflows.view', 'workflows.manage', 'events.publish', 'executions.view', 'executions.run',
  'executions.control', 'triggers.manage', 'devices.view', 'logs.view', 'monitoring.view', 'services.view', 'database.view', 'database.manage', 'models.view', 'models.manage', 'models.run', 'documents.view', 'documents.manage', 'reports.manage', 'ai.use'];

const ROLES = [
  ['system_admin', 'System Administrator', 'Full control of Eagle Engine', ['*']],
  ['enterprise_admin', 'Enterprise Administrator', 'Enterprise-wide administration except server control and equipment commands',
    PERMISSIONS.map((p) => p[0]).filter((c) => ['server.control', 'settings.manage', 'devices.command', 'security.manage', 'backup.restore'].indexOf(c) < 0)],
  ['manager', 'Manager', 'Views all business data and runs activities', VIEW.concat(['executions.run', 'tasks.assign', 'models.run'])],
  ['developer', 'Developer', 'Develops and deploys business projects', DEV],
  ['production_manager', 'Production Manager', 'Runs production and authorises equipment commands',
    ['server.view', 'executions.view', 'executions.run', 'executions.control', 'devices.view', 'devices.command', 'alarms.acknowledge', 'monitoring.view', 'services.view', 'workflows.view', 'activities.view', 'logs.view', 'events.publish', 'tasks.assign', 'models.view', 'models.run']],
  ['production_operator', 'Production Operator', 'Runs production activities', ['server.view', 'executions.view', 'executions.run', 'devices.view', 'alarms.acknowledge', 'monitoring.view', 'models.run']],
  ['quality_inspector', 'Quality Inspector', 'Runs quality activities', ['server.view', 'executions.view', 'executions.run', 'devices.view', 'monitoring.view', 'iso.view', 'quality.manage', 'documents.view', 'documents.manage']],
  ['warehouse_operator', 'Warehouse Operator', 'Runs warehouse activities', ['server.view', 'executions.view', 'executions.run']],
  ['maintenance_engineer', 'Maintenance Engineer', 'Maintains equipment and devices',
    ['server.view', 'devices.view', 'devices.manage', 'devices.command', 'alarms.acknowledge', 'monitoring.view', 'logs.view', 'executions.view', 'services.view']],
  // The starting roles of the SRS (section 14); Platform Owner is System Administrator, Platform Administrator is
  // Enterprise Administrator. Every role can be changed or copied by the organization.
  ['no_code_developer', 'No-Code Developer', 'Creates applications visually: data models, forms, pages, workflows and reports, without scripts',
    ['server.view', 'projects.view', 'projects.manage', 'packages.view', 'activities.view', 'workflows.view', 'workflows.manage', 'scripts.view',
      'executions.view', 'executions.run', 'database.view', 'database.manage', 'documents.view', 'reports.manage', 'triggers.manage', 'ai.use']],
  ['database_admin', 'Database Administrator', 'Manages BizDB, data models, external databases, backups and restores',
    ['server.view', 'projects.view', 'database.view', 'database.manage', 'datasources.manage', 'backup.manage', 'backup.restore', 'logs.view', 'monitoring.view', 'audit.view']],
  ['security_admin', 'Security Administrator', 'Manages users, roles, the security policy, directory sign-in and the audit trail',
    ['server.view', 'settings.view', 'users.view', 'users.manage', 'roles.manage', 'security.manage', 'audit.view', 'logs.view', 'monitoring.view', 'iso.view']],
  ['infrastructure_admin', 'Infrastructure Administrator', 'Runs Eagle Engine: services, settings, updates, deployment, backups and monitoring',
    ['server.view', 'server.control', 'settings.view', 'settings.manage', 'services.view', 'services.control', 'monitoring.view', 'logs.view', 'logs.manage',
      'packages.view', 'packages.deploy', 'updates.manage', 'backup.manage', 'backup.restore', 'integrations.manage', 'projects.view']],
  ['ai_admin', 'AI Administrator', 'Manages the local AI models, the knowledge base and prediction models',
    ['server.view', 'ai.use', 'ai.manage', 'models.view', 'models.manage', 'models.run', 'documents.view', 'logs.view', 'monitoring.view']],
  ['hardware_engineer', 'Hardware Engineer', 'Registers and configures devices, gateways, channels and integrations; commands equipment',
    ['server.view', 'devices.view', 'devices.manage', 'devices.command', 'alarms.acknowledge', 'integrations.manage', 'monitoring.view', 'logs.view', 'executions.view']],
  ['business_manager', 'Business Manager', 'Administers the business applications, their configuration and the organization',
    ['server.view', 'business.view', 'business.manage', 'appconfig.view', 'appconfig.manage', 'enterprise.view', 'enterprise.manage', 'personnel.manage',
      'executions.view', 'executions.run', 'tasks.assign', 'messages.broadcast', 'reports.manage', 'documents.view', 'documents.manage']],
  ['end_user', 'End User', 'Uses the applications assigned to the user', ['executions.view', 'executions.run', 'documents.view']],
  ['auditor', 'Auditor', 'Authorised read-only review of everything, including the audit trail and the ISO evidence', VIEW.slice()],
  ['read_only', 'Read-only User', 'Read-only access', VIEW.filter((c) => ['users.view', 'audit.view', 'logs.view', 'iso.view'].indexOf(c) < 0)]
];

const SYSTEM_EVENTS = [
  ['execution.completed', 'Execution completed', 'common'],
  ['execution.failed', 'Execution failed', 'common'],
  ['device.connected', 'Device connected', 'cps'],
  ['device.disconnected', 'Device disconnected', 'cps'],
  ['device.measurement', 'Measurement received', 'cps'],
  ['device.alarm', 'Equipment alarm raised', 'cps'],
  ['device.alarm.cleared', 'Equipment alarm cleared', 'cps'],
  ['device.scan', 'Code scanned (RFID, barcode, QR)', 'cps'],
  ['device.command.acknowledged', 'Command acknowledged', 'cps'],
  ['device.command.failed', 'Command failed', 'cps'],
  ['cps.alarm.raised', 'CPS alarm raised', 'cps'],
  ['cps.alarm.cleared', 'CPS alarm cleared', 'cps'],
  ['cps.alarm.acknowledged', 'CPS alarm acknowledged', 'cps'],
  ['cps.estop', 'Emergency stop pressed or reset', 'cps'],
  ['package.installed', 'Package installed', 'common'],
  ['server.started', 'Eagle Engine started', 'common']
];

async function run() {
  const known = new Set((await db.query('SELECT code FROM permissions')).map((x) => x.code));
  const added = known.size ? PERMISSIONS.map((p) => p[0]).filter((c) => !known.has(c)) : [];
  for (const p of PERMISSIONS) {
    await db.query('INSERT INTO permissions (code, module, description) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE module = VALUES(module), description = VALUES(description)', p);
  }
  const allCodes = PERMISSIONS.map((p) => p[0]);
  for (const r of ROLES) {
    const existing = await db.one('SELECT id FROM roles WHERE code = ?', [r[0]]);
    if (existing) {
      if (r[3][0] === '*') { // System Administrator always keeps every permission, including new ones
        for (const c of allCodes) await db.query('INSERT IGNORE INTO role_permissions (role_id, permission_code) VALUES (?, ?)', [existing.id, c]);
      } else {
        // A permission introduced by this version goes once to the default roles that include it; customised permissions stay as they are.
        for (const c of added.filter((x) => r[3].indexOf(x) >= 0)) await db.query('INSERT IGNORE INTO role_permissions (role_id, permission_code) VALUES (?, ?)', [existing.id, c]);
      }
      continue;
    }
    const res = await db.query('INSERT INTO roles (code, name, description, is_system) VALUES (?, ?, ?, 1)', [r[0], r[1], r[2]]);
    const codes = r[3][0] === '*' ? allCodes : r[3];
    for (const c of codes) await db.query('INSERT INTO role_permissions (role_id, permission_code) VALUES (?, ?)', [res.insertId, c]);
  }
  for (const e of SYSTEM_EVENTS) {
    await db.query('INSERT INTO business_events (code, name, domain, is_system) VALUES (?, ?, ?, 1) ON DUPLICATE KEY UPDATE name = VALUES(name)', e);
  }
}

module.exports = { run, PERMISSIONS, ROLES };
