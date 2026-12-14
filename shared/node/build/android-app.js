'use strict';
// Android edition of an Eagle application: an APK with the Eagle App Runtime inside a WebView, built on this computer,
// offline, by the IDE's APK engine (android-build.js: JDK 8, Gradle 5.4.1, Android SDK 30). The runtime is served from
// the APK's assets at http://app.eagle.local/ (an origin Eagle Engine accepts, see server/src/api/app.js) and talks to
// the Eagle Engine named in eagle-app.json, like the Windows edition. window.eagleShell gives it printing (Android's
// print service) and saving files (the system's file picker). Android 5.0 (API 21) and later.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ab = require('./app-build');

const JAVA_WORDS = ['abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends',
  'final', 'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public',
  'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while', 'true', 'false', 'null'];
// Application code → Android package name (com.eagle.apps.<code>; a test build ends in .test so it installs beside).
function packageName(code, test) {
  const parts = String(code).toLowerCase().split('.').map((x) => x.replace(/[^a-z0-9_]/g, '_')).filter(Boolean)
    .map((x) => (/^[a-z]/.test(x) ? x : 'a' + x)).map((x) => (JAVA_WORDS.indexOf(x) >= 0 ? x + '_app' : x));
  return ['com', 'eagle', 'apps'].concat(parts).concat(test ? ['test'] : []).join('.');
}
function versionCode(v) { const n = String(v || '1.0.0').split('.').map((x) => parseInt(x, 10) || 0); return Math.max(1, (n[0] || 0) * 10000 + Math.min(99, n[1] || 0) * 100 + Math.min(99, n[2] || 0)); }
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '\\"').replace(/'/g, "\\'");
const DENSITIES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };

// window.eagleShell for the runtime, and a guard against a white page: when the runtime has not drawn anything after
// 8 seconds, the page says why: an Android System WebView older than Chrome 64 (it cannot run the runtime's modules)
// or the errors the page reported. Plain ES5: it must run on the oldest WebView.
const SHELL_JS = `(function () {
  window.eagleShell = { platform: 'android',
    print: function (h) { EagleAndroid.print(String(h || '')); },
    saveFile: function (n, c) { return Promise.resolve(EagleAndroid.saveFile(String(n || ''), String(c || ''))); } };
  var errors = [];
  window.addEventListener('error', function (e) { errors.push((e.message || 'Error') + (e.filename ? ' (' + String(e.filename).split('/').pop() + ':' + e.lineno + ')' : '')); }, true);
  window.addEventListener('unhandledrejection', function (e) { var r = e.reason; errors.push('Unhandled: ' + (r && r.message ? r.message : String(r))); });
  var esc = function (s) { return String(s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); };
  setTimeout(function () {
    var root = document.getElementById('root');
    if (root && root.children.length) return;
    var ua = navigator.userAgent; var at = ua.indexOf('Chrome/'); var v = at >= 0 ? parseInt(ua.slice(at + 7), 10) || 0 : 0;
    var old = !('noModule' in HTMLScriptElement.prototype) || (v && v < 64);
    var html = '<h2 style="margin:0 0 12px">The application could not start</h2>' + (old
      ? '<p>This device has an old <b>Android System WebView</b> (Chrome ' + (v || '?') + '); the application needs version 64 or later.</p>' +
        '<p>Update <b>Android System WebView</b> (and <b>Chrome</b>) in the Play Store, then open the application again.</p>'
      : '<p>' + (errors.length ? errors.map(esc).join('<br>') : 'The page reported no error.') + '</p>');
    var d = document.createElement('div');
    d.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;padding:24px;background:#fff;color:#222;font:15px/1.5 sans-serif;overflow:auto;z-index:2147483647';
    d.innerHTML = html + '<p style="color:#888;font-size:12px;word-break:break-all">' + esc(navigator.userAgent) + '</p>';
    (document.body || document.documentElement).appendChild(d);
    if (window.console) console.error('Eagle application did not start: ' + (old ? 'WebView Chrome ' + v : errors.join(' | ')));
  }, 8000);
})();
`;

// The Android Studio project (Java) of the edition: www/ holds the runtime with eagle-app.json.
function writeProject(dir, o, pkg) {
  const w = (rel, data) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
  const color = /^#[0-9a-fA-F]{6}$/.test(o.color || '') ? o.color : '#1565c0';
  w('settings.gradle', "include ':app'\n");
  w('build.gradle', "buildscript {\n    repositories { google(); jcenter() }\n    dependencies { classpath 'com.android.tools.build:gradle:3.4.0' }\n}\nallprojects { repositories { google(); jcenter() } }\n");
  w('gradle.properties', 'org.gradle.jvmargs=-Xmx1536m\n');
  w('app/build.gradle', `apply plugin: 'com.android.application'

android {
    compileSdkVersion 30
    buildToolsVersion "28.0.3"
    defaultConfig {
        applicationId "${pkg}"
        minSdkVersion 21
        targetSdkVersion 30
        versionCode ${versionCode(o.version)}
        versionName "${String(o.version || '1.0.0')}"
    }
    compileOptions {
        sourceCompatibility JavaVersion.VERSION_1_8
        targetCompatibility JavaVersion.VERSION_1_8
    }
    aaptOptions {
        // every file of the runtime (the default leaves out folders starting with _)
        ignoreAssetsPattern '!.svn:!.git:!.ds_store:!*.scc:!CVS:!thumbs.db:!picasa.ini:!*~'
    }
}
`);
  w('app/src/main/AndroidManifest.xml', `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${pkg}">
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <application android:label="@string/app_name" android:icon="@mipmap/ic_launcher" android:allowBackup="false"
        android:usesCleartextTraffic="true" android:theme="@style/AppTheme">
        <activity android:name=".MainActivity" android:windowSoftInputMode="adjustResize"
            android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden|keyboard|uiMode">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`);
  w('app/src/main/res/values/strings.xml', '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="app_name">' + xml(o.title || o.code) + '</string>\n</resources>\n');
  w('app/src/main/res/values/styles.xml', `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="android:Theme.Material.Light.NoActionBar">
        <item name="android:colorPrimary">${color}</item>
        <item name="android:colorPrimaryDark">${color}</item>
        <item name="android:colorAccent">${color}</item>
    </style>
</resources>
`);
  const icons = ab.iconSet(o.icons, color, Object.values(DENSITIES));
  Object.keys(DENSITIES).forEach((d) => w('app/src/main/res/mipmap-' + d + '/ic_launcher.png', icons[DENSITIES[d]]));
  w('app/src/main/java/' + pkg.split('.').join('/') + '/MainActivity.java', java(pkg, !!o.test));
  ab.writeFiles(path.join(dir, 'app', 'src', 'main', 'assets', 'www'), o.runtime.files.concat(ab.wwwExtra(o)).concat([{ path: 'eagle-android.js', data: Buffer.from(SHELL_JS) }]));
}

function java(pkg, debug) {
  return `package ${pkg};

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.util.Log;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.Charset;
import java.util.HashMap;
import java.util.Map;

// Android edition of an Eagle application (built by the Eagle IIMS IDE): the Eagle App Runtime from the APK's assets
// (assets/www) at http://app.eagle.local/, talking to the Eagle Engine named in eagle-app.json.
public class MainActivity extends Activity {
    static final String HOST = "app.eagle.local";
    static final String ORIGIN = "http://" + HOST + "/";
    static final Charset UTF8 = Charset.forName("UTF-8");
    static final int PICK_FILE = 1, SAVE_FILE = 2;
    static final Map<String, String> TYPES = new HashMap<>();
    static {
        String[] t = { "html", "text/html", "js", "text/javascript", "mjs", "text/javascript", "css", "text/css", "json", "application/json",
            "svg", "image/svg+xml", "png", "image/png", "jpg", "image/jpeg", "jpeg", "image/jpeg", "gif", "image/gif", "webp", "image/webp",
            "ico", "image/x-icon", "woff", "font/woff", "woff2", "font/woff2", "ttf", "font/ttf", "wasm", "application/wasm", "map", "application/json",
            "txt", "text/plain", "webmanifest", "application/manifest+json" };
        for (int i = 0; i < t.length; i += 2) TYPES.put(t[i], t[i + 1]);
    }
    // window.eagleShell for the runtime (printing, saving files), put into index.html before the runtime's own scripts.
    // (assets/www/eagle-android.js also shows what went wrong when the runtime cannot start, instead of a white page.)
    static final String SHELL = "<script src='/eagle-android.js'></script>";

    private WebView web;
    private WebView printView;
    private ValueCallback<Uri[]> chooser;
    private String pendingSave;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (${debug ? 'true' : 'false'}) WebView.setWebContentsDebuggingEnabled(true); // test builds: chrome://inspect
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(), "EagleAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return serve(r.getUrl()); }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) { /* no app for this link */ }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            // The page's console in Android's log (adb logcat -s EagleApp).
            @Override public boolean onConsoleMessage(ConsoleMessage m) {
                Log.println(m.messageLevel() == ConsoleMessage.MessageLevel.ERROR ? Log.ERROR : m.messageLevel() == ConsoleMessage.MessageLevel.WARNING ? Log.WARN : Log.INFO,
                    "EagleApp", m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = cb;
                try { startActivityForResult(p.createIntent(), PICK_FILE); } catch (Exception e) { chooser = null; return false; }
                return true;
            }
        });
        if (state == null || web.restoreState(state) == null) web.loadUrl(ORIGIN + "index.html");
    }

    // A file of the runtime from assets/www; paths without a file are the single-page application (index.html).
    private WebResourceResponse serve(Uri u) {
        if (!HOST.equals(u.getHost())) return null;
        String p = u.getPath();
        if (p == null || p.equals("/") || p.isEmpty()) p = "/index.html";
        p = p.substring(1);
        if (p.contains("..")) return status(403);
        byte[] data = asset(p);
        if (data == null) {
            if (p.lastIndexOf('.') > p.lastIndexOf('/')) return status(404);
            p = "index.html"; data = asset(p);
            if (data == null) return status(404);
        }
        String ext = p.substring(p.lastIndexOf('.') + 1).toLowerCase();
        if (ext.equals("html")) data = new String(data, UTF8).replaceFirst("(?i)<head>", "<head>" + SHELL).getBytes(UTF8);
        String type = TYPES.containsKey(ext) ? TYPES.get(ext) : "application/octet-stream";
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-cache");
        return new WebResourceResponse(type, type.startsWith("text/") || type.endsWith("json") || type.endsWith("javascript") ? "utf-8" : null, 200, "OK", h, new ByteArrayInputStream(data));
    }
    private WebResourceResponse status(int code) {
        return new WebResourceResponse("text/plain", "utf-8", code, code == 404 ? "Not Found" : "Forbidden", new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
    }
    private byte[] asset(String p) {
        try (InputStream in = getAssets().open("www/" + p)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[16384]; int n;
            while ((n = in.read(b)) > 0) out.write(b, 0, n);
            return out.toByteArray();
        } catch (Exception e) { return null; }
    }

    class Bridge {
        @JavascriptInterface public void print(final String html) { runOnUiThread(() -> printHtml(html)); }
        // The user chooses where the file goes (Downloads, Drive, ...).
        @JavascriptInterface public boolean saveFile(final String name, final String content) {
            runOnUiThread(() -> {
                pendingSave = content;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(name.toLowerCase().endsWith(".csv") ? "text/csv" : name.toLowerCase().endsWith(".json") ? "application/json" : name.toLowerCase().endsWith(".html") ? "text/html" : "text/plain");
                i.putExtra(Intent.EXTRA_TITLE, name.replaceAll("[\\\\\\\\/:*?\\"<>|]", "_"));
                try { startActivityForResult(i, SAVE_FILE); } catch (Exception e) { pendingSave = null; Toast.makeText(MainActivity.this, "No app to save files", Toast.LENGTH_LONG).show(); }
            });
            return true;
        }
    }

    private void printHtml(String html) {
        final String title = getTitle().toString();
        printView = new WebView(this);
        printView.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView v, String url) {
                PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
                if (pm != null) pm.print(title, v.createPrintDocumentAdapter(title), new PrintAttributes.Builder().build());
            }
        });
        printView.loadDataWithBaseURL(ORIGIN, html, "text/html", "utf-8", null);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request == PICK_FILE) {
            if (chooser != null) chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            chooser = null;
        } else if (request == SAVE_FILE) {
            String content = pendingSave; pendingSave = null;
            if (result == RESULT_OK && data != null && data.getData() != null && content != null) {
                try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    out.write(content.getBytes(UTF8));
                    Toast.makeText(this, "Saved", Toast.LENGTH_SHORT).show();
                } catch (Exception e) { Toast.makeText(this, "Not saved: " + e.getMessage(), Toast.LENGTH_LONG).show(); }
            }
        } else super.onActivityResult(request, result, data);
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }
}
`;
}

// o: the options of the other editions (code, title, version, server, color, icons, runtime, out, test);
// android: the IDE's APK engine (android-build.js service). Returns { edition: 'android', path, apk, ... }.
async function buildAndroid(o, android, progress) {
  o = ab.variant(o, 'android'); ab.checkOptions(o);
  if (/^https?:\/\/(127\.|localhost\b|\[?::1)/i.test(String(o.server))) throw new Error('The Android edition runs on phones and tablets: choose the server\'s network address (like http://192.168.0.10:46101), not ' + o.server);
  const t = android.toolchain(); if (!t.ok) throw new Error(t.reason || 'The Android toolchain is not installed');
  const pkg = packageName(o.code, o.test);
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-android-app-'));
  let id = null;
  try {
    writeProject(src, o, pkg);
    if (progress) progress('Building the Android APK (Gradle, offline): this takes a few minutes');
    const p = await android.importProject(src, (o.title || o.code) + ' (Android edition)');
    id = p.id;
    const b = await android.build(id, 'release');
    const apk = b.apks && b.apks[0];
    if (!apk) throw new Error('No APK was built');
    const dir = path.join(o.out, o.folder + '-android');
    ab.freshDir(dir);
    const file = path.join(dir, ab.safeName(o.title || o.code, o.folder) + '-' + (o.version || '1.0.0') + '.apk');
    fs.copyFileSync(apk.file, file);
    ab.mark(dir, o, { package: pkg, apk: path.basename(file) });
    return { edition: 'android', path: dir, apk: file, bytes: fs.statSync(file).size, package: pkg, verified: apk.verified, minSdk: apk.minSdk, targetSdk: apk.targetSdk, test: o.test };
  } finally {
    if (id) { try { android.remove(id); } catch (e) { /* the IDE's copy only */ } }
    try { fs.rmSync ? fs.rmSync(src, { recursive: true, force: true }) : fs.rmdirSync(src, { recursive: true }); } catch (e) { /* temporary */ }
  }
}

module.exports = { buildAndroid, packageName, versionCode, writeProject };
