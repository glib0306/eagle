# Eagle IIMS 2.0

Eagle IIMS (Intelligent Industrial Management System) is a no-code platform for ERP, MES and CPS (cyber-physical
systems) solutions. It is one Windows product, the **Eagle IIMS IDE**, with a built-in **Eagle Engine** that runs the
solutions, stores their data and talks to plant equipment.

The IDE runs fully offline on Windows 7 SP1 x64 and later. Nothing has to be installed on the target computer: the IDE
carries its own Node.js, MySQL, Python, JDK and Android toolchains.

## What it does

- **Design without code:** visual designers for forms, pages and dashboards, data models, workflows, business rules,
  visual logic, reports, APIs, 3D scenes and hardware (PLC, Modbus, OPC UA, MQTT) with a live preview and simulation.
- **Run:** Eagle Engine executes the solutions (Business Execution Control Unit), keeps their business data in MySQL
  (BizDB) and enforces users, roles and licenses.
- **Build and publish:**
  - Windows exe and web editions of an application, published for download on the local network;
  - an **Android APK** of an application (WebView edition, Android 5.0 or later), built offline;
  - a branded Eagle Engine with a solution's packages;
  - **Android Studio projects** (Java) imported and built into APKs offline;
  - **Node.js projects** (Express, Next.js 13, Vite 4, webpack 5, React, three.js, TypeScript) imported from source
    and built offline into a website folder, a desktop exe or a server exe.
- **Local AI:** Generate App from a description or one of 27 industry templates; an AI assistant and AI workflow
  steps answered by a model server on the local network; a registry of local models with an inference log.
- **Administer:** users, roles and user groups, licenses, backups, updates, audit, performance and load tests,
  offline dependency and code scans, and ISO standards support (ISO/IEC 27001, ISO 9001, ISO 22400 KPIs, IEC 62264).
- English and Chinese user interface.

## Repository layout

| Folder | Contents |
|---|---|
| `IDE/` | The Eagle IIMS IDE (Electron main process `main.js`, `preload.js`, `lib/`) |
| `IDE/web/` | The IDE's user interface (React, TypeScript, Vite) |
| `IDE/server/` | Eagle Engine: `src/` (server), `runtime/` (Eagle App Runtime used by built applications), `bin/`, `samples/`, `tools/` |
| `IDE/scripts/` | Staging, packaging, icons, ISO image, offline repositories (`android-repo.js`, `node-store.js`) |
| `IDE/test/` | IDE test suite and build-engine scenarios |
| `shared/node/build/` | Build engines: application editions, Android APK, Node.js apps, server builds |
| `shared/shells/` | Program shells used by built Windows and Node exes |
| `shared/web/` | UI components shared by the IDE and the runtime |
| `QRGenerator/` | License QR code generator (separate Electron program) |
| `tools/bin.js` | Runs tools (electron, vite, tsc) from the shared `node_modules` |
| `user_guide.docx` | User guide: installing, administering and building with the IDE |
| `tutorial.pdf` | Tutorial: learn the IDE from zero by building a complete maintenance application, step by step |
| `PHD_thesis.docx`, `SCI_journal_paper.docx` | The research thesis and journal manuscript describing and evaluating the platform |

## Requirements for development

- Windows 10 or 11 x64 (the built product runs on Windows 7 SP1 x64 and later)
- Node.js 12.22.12 with npm 6
- Python 3.7.9 (bundled into the product by the staging script)
- Internet access only to install packages and to prepare the offline toolchains

All JavaScript projects share one `node_modules` folder at the repository root:

```
npm install
```

## Toolchains not in the repository

These folders are large binaries or generated content and are not committed. Staging (`npm run stage`) stops with a
message when one is missing.

| Folder | What goes there |
|---|---|
| `IDE/server/mysql/` | MySQL 5.6 for Windows x64 (`bin/mysqld.exe`, `share/`, `data-template/`) |
| `IDE/server/android/` | JDK 8, Gradle 5.4.1, Android SDK (platform android-30, build-tools 28.0.3) and `repo/`, the offline Maven repository made by `node IDE/scripts/android-repo.js` |
| `IDE/server/node-store/` | Offline npm packages for the Node build engine: `node IDE/scripts/node-store.js` (downloads the packages of `IDE/scripts/node-seed/package-lock.json`) |
| Python 3.7 | Read from `%LOCALAPPDATA%\Programs\Python\Python37`, or the folder in `EAGLE_BUNDLE_PYTHON` |

Secrets are never committed either: the license signing key (`QRGenerator/keys/`) and
`IDE/server/config/secrets.json` stay on the developer's computer.

## Build

From `IDE/`:

```
npm run build          # type check and build the IDE's user interface
npm run build:server   # build the Eagle App Runtime
npm run stage          # stage Eagle Engine with its toolchains into IDE/build/server
npm run icons          # program icons
npm run package        # IDE/dist/EagleIDE-win32-x64/EagleIDE.exe
```

`npm run dist` runs all of these in order. Packaging keeps the live state (config, data, logs) of an existing
`IDE/dist` installation. Stop its engine first with `EagleIDE.exe --stop`.

Start the IDE from source with `npm start` (in `IDE/`).

## Tests

From `IDE/`:

```
npm test                                   # IDE test suite (about 12 minutes; --no-ui skips the window tests)
npm run test:server                        # Eagle Engine tests
node test/android-scenario.js              # Android Studio projects built offline (about 20 minutes)
node test/android-app-scenario.js          # an application's Android APK edition
```

The Node build engine scenario runs with Electron as Node.js 16, from the repository root:

```
set ELECTRON_RUN_AS_NODE=1
node_modules\electron\dist\electron.exe IDE\test\node-scenario.js
```

The tests use their own MySQL port (3317) and never touch a live database.
