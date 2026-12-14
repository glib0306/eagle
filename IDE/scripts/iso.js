'use strict';
// Builds the installation image of the Eagle IIMS IDE: dist-iso/EagleIIMS-IDE-<version>.iso (UDF, Windows 7 and later
// read it; burn it to a DVD or mount it). Run with "npm run iso" (builds and stages first). Contents:
//   Setup.exe            starts the installation (scripts/setup/Setup.cs, .NET Framework 4)
//   Setup.cmd            the same without .NET (Windows 7 without .NET Framework 4)
//   autorun.inf          AutoPlay: "Run Setup.exe"
//   Eagle IIMS IDE\      a fresh EagleIDE.exe with its Eagle Engine (no data of this computer: the engine creates its
//                        database on first start), and eagle-setup.json, which makes it install itself (lib/setup.js)
// "node scripts/iso.js --verify" also checks the image: mounts it, installs silently into a temporary folder, starts
// the installed IDE (smoke test), uninstalls it and unmounts the image. Nothing of the IDE in dist/ is touched.
const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const packageApp = require('../../shared/node/package-app');
const settings = require('./app-settings');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist-iso');
const STAGE = path.join(OUT, 'stage');
const DISC = path.join(OUT, 'disc');
const APP = path.join(DISC, 'Eagle IIMS IDE');
const pkg = require('../package.json');
const ISO = path.join(OUT, 'EagleIIMS-IDE-' + pkg.version + '.iso');
const LIVE = ['config', 'data', 'logs', 'provision'];
const VERIFY = process.argv.indexOf('--verify') >= 0;

const rm = (p) => { if (fs.existsSync(p)) fs.rmdirSync(p, { recursive: true }); };
function size(dir) { let n = 0; let b = 0; (function walk(d) { fs.readdirSync(d).forEach((x) => { const p = path.join(d, x); const s = fs.statSync(p); if (s.isDirectory()) walk(p); else { n++; b += s.size; } }); })(dir); return { files: n, bytes: b }; }
const mb = (b) => (b / 1048576).toFixed(0) + ' MB';
function ps(script, what) {
  const f = path.join(os.tmpdir(), 'eagle-iso-' + process.pid + '-' + Date.now() + '.ps1');
  fs.writeFileSync(f, '\ufeff' + script);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 24 });
  fs.unlinkSync(f);
  if (r.status !== 0) throw new Error(what + ' failed: ' + (r.stderr || r.stdout || '').trim());
  return (r.stdout || '').trim();
}
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// Setup.exe with the IDE's icon and an asInvoker manifest, compiled by the .NET Framework 4 C# compiler of Windows.
function compileSetup(to) {
  const fw = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET');
  const csc = ['Framework64', 'Framework'].map((d) => path.join(fw, d, 'v4.0.30319', 'csc.exe')).find((f) => fs.existsSync(f));
  if (!csc) throw new Error('The .NET Framework 4 C# compiler (csc.exe) is needed to build Setup.exe');
  const src = path.join(__dirname, 'setup');
  execFileSync(csc, ['/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', '/out:' + to, '/win32icon:' + path.join(ROOT, 'assets', 'ide.ico'),
    '/win32manifest:' + path.join(src, 'Setup.manifest'), '/reference:System.Windows.Forms.dll', path.join(src, 'Setup.cs')], { stdio: 'inherit' });
}

function layout() {
  rm(DISC);
  fs.renameSync(path.join(STAGE, 'EagleIDE-win32-x64'), APP);
  rm(STAGE);
  const server = path.join(APP, 'resources', 'server');
  LIVE.forEach((n) => { if (fs.existsSync(path.join(server, n))) throw new Error('The image would carry engine data (' + n + '): the staged server must be clean'); });
  if (fs.existsSync(path.join(server, 'mysql', 'data'))) throw new Error('The image would carry a MySQL data folder');
  fs.writeFileSync(path.join(APP, 'eagle-setup.json'), JSON.stringify({ product: 'Eagle IIMS IDE', version: pkg.version, builtAt: new Date().toISOString() }, null, 2));
  compileSetup(path.join(DISC, 'Setup.exe'));
  fs.writeFileSync(path.join(DISC, 'Setup.cmd'), '@echo off\r\nrem Installs the Eagle IIMS IDE (for Windows without the .NET Framework 4, which Setup.exe needs).\r\nstart "" "%~dp0Eagle IIMS IDE\\EagleIDE.exe" --install %*\r\n');
  fs.writeFileSync(path.join(DISC, 'autorun.inf'), '[AutoRun]\r\nopen=Setup.exe\r\nicon=Setup.exe,0\r\nlabel=Eagle IIMS IDE ' + pkg.version + '\r\naction=Install the Eagle IIMS IDE\r\n');
}

// The image, written by Windows' own IMAPI2 file system image (UDF: long names and deep folders of the engine).
function writeIso() {
  if (fs.existsSync(ISO)) fs.unlinkSync(ISO);
  ps(`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.IO; using System.Runtime.InteropServices; using System.Runtime.InteropServices.ComTypes;
public static class EagleIsoWriter {
  public static void Write(string path, object stream, int blockSize, int totalBlocks) {
    IStream s = (IStream)stream; byte[] buf = new byte[blockSize * 256]; long left = (long)blockSize * totalBlocks;
    IntPtr got = Marshal.AllocHGlobal(4);
    try { using (FileStream f = File.Create(path)) { while (left > 0) { int n = (int)Math.Min(buf.Length, left); s.Read(buf, n, got); int r = Marshal.ReadInt32(got); if (r <= 0) break; f.Write(buf, 0, r); left -= r; } } }
    finally { Marshal.FreeHGlobal(got); }
  }
}
'@
$fsi = New-Object -ComObject IMAPI2FS.MsftFileSystemImage
$fsi.ChooseImageDefaultsForMediaType(12)
$fsi.FileSystemsToCreate = 4
$fsi.VolumeName = 'EAGLE_IIMS_IDE'
$fsi.Root.AddTree(${psq(DISC)}, $false)
$img = $fsi.CreateResultImage()
[EagleIsoWriter]::Write(${psq(ISO)}, $img.ImageStream, $img.BlockSize, $img.TotalBlocks)
`, 'Writing the ISO image');
  const sha = crypto.createHash('sha256');
  const fd = fs.openSync(ISO, 'r'); const buf = Buffer.alloc(1 << 20); let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) sha.update(buf.slice(0, n));
  fs.closeSync(fd);
  const hex = sha.digest('hex');
  fs.writeFileSync(ISO + '.sha256', hex + ' *' + path.basename(ISO) + '\r\n');
  return hex;
}

// Mount, install silently into a temporary folder, smoke-test the installed IDE, uninstall, unmount.
function verify() {
  const check = (c, m) => { if (!c) throw new Error('Verify: ' + m); };
  const drive = ps(`$ErrorActionPreference = 'Stop'
$i = Mount-DiskImage -ImagePath ${psq(ISO)} -PassThru
Start-Sleep -Seconds 2
($i | Get-Volume).DriveLetter`, 'Mounting the image');
  check(/^[A-Z]$/.test(drive), 'no drive letter for the mounted image (' + drive + ')');
  const target = path.join(os.tmpdir(), 'Eagle IIMS IDE verify ' + process.pid);
  const result = path.join(os.tmpdir(), 'eagle-iso-verify-' + process.pid + '.json');
  try {
    const root = drive + ':\\';
    ['Setup.exe', 'Setup.cmd', 'autorun.inf', 'Eagle IIMS IDE\\EagleIDE.exe', 'Eagle IIMS IDE\\eagle-setup.json', 'Eagle IIMS IDE\\resources\\server\\bin\\eagle-engine.js', 'Eagle IIMS IDE\\resources\\server\\runtime\\node.exe']
      .forEach((f) => check(fs.existsSync(path.join(root, f)), f + ' missing on the image'));
    console.log('  image mounted as ' + root + ': Setup.exe, the IDE and its engine are there');
    // Setup.exe passes its arguments on to EagleIDE.exe --install and, silent, waits for it.
    const r = spawnSync(path.join(root, 'Setup.exe'), ['--silent', '--target=' + target, '--no-shortcuts', '--no-registry', '--no-launch', '--result=' + result], { windowsHide: true, timeout: 600000 });
    const res = JSON.parse(fs.readFileSync(result, 'utf8'));
    check(r.status === 0 && res.ok, 'silent install: ' + (res.error || 'exit ' + r.status));
    check(fs.existsSync(path.join(target, 'EagleIDE.exe')) && fs.existsSync(path.join(target, 'eagle-install.json')) && !fs.existsSync(path.join(target, 'eagle-setup.json')), 'installed files');
    check(!LIVE.some((n) => fs.existsSync(path.join(target, 'resources', 'server', n))), 'the installation starts without engine data');
    console.log('  installed silently into ' + target + ' (' + res.files + ' files, ' + mb(res.bytes) + ')');
    const smoke = spawnSync(process.execPath, [path.join(__dirname, 'smoke.js'), path.join(target, 'EagleIDE.exe')], { encoding: 'utf8', timeout: 120000 });
    check(smoke.status === 0 && /Smoke test passed/.test(smoke.stdout), 'the installed IDE does not start: ' + (smoke.stdout || '').slice(-400) + (smoke.stderr || '').slice(-400));
    console.log('  the installed IDE starts (smoke test passed)');
    try { fs.unlinkSync(result); } catch (e) { /* none */ }
    const u = spawnSync(path.join(target, 'EagleIDE.exe'), ['--uninstall', '--silent', '--remove-data', '--result=' + result], { windowsHide: true, timeout: 300000 });
    const ur = JSON.parse(fs.readFileSync(result, 'utf8'));
    check(u.status === 0 && ur.ok, 'silent uninstall: ' + (ur.error || 'exit ' + u.status));
    const until = Date.now() + 120000;
    while (Date.now() < until && (fs.existsSync(target) || !fs.existsSync(result + '.done'))) spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 500)']);
    check(!fs.existsSync(target), 'the folder is removed by the uninstall');
    console.log('  uninstalled: the folder is removed');
  } finally {
    [result, result + '.done'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* none */ } });
    ps('Dismount-DiskImage -ImagePath ' + psq(ISO) + ' | Out-Null', 'Unmounting the image');
  }
}

async function main() {
  if (!VERIFY || !fs.existsSync(ISO) || process.argv.indexOf('--rebuild') >= 0) {
    rm(STAGE);
    console.log('Packaging a fresh EagleIDE.exe for the image');
    await packageApp(settings(ROOT, STAGE));
    layout();
    const s = size(DISC);
    console.log('Image contents: ' + s.files + ' files, ' + mb(s.bytes));
    const hex = writeIso();
    console.log('Built ' + ISO + ' (' + mb(fs.statSync(ISO).size) + ', SHA-256 ' + hex + ')');
  }
  if (VERIFY) { console.log('Verifying the image'); verify(); console.log('Image verified'); }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
