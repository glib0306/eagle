'use strict';
// APK engine of the IDE (shared/node/build/android-build.js), for real: Android Studio projects of several generations
// are written, imported (folder and .zip), converted and built offline with the toolchain in IDE/server/android (or
// the one given as EAGLE_ANDROID_ROOT), the debug and release APKs are checked with apksigner and aapt.
// Run: node test/android-scenario.js [name ...]       (names: classic, library, support, modern; all when none given)
// A Kotlin project is refused at import with a clear message: the IDE builds Java projects.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const androidBuild = require('../../shared/node/build/android-build');
const zip = require('../../shared/node/build/zip');

const ROOT = process.env.EAGLE_ANDROID_ROOT || path.resolve(__dirname, '..', 'server');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-apk-'));

// ---------------------------------------------------------------- the sample projects
const W = (dir, files) => Object.keys(files).forEach((f) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, files[f].replace(/^\n/, '')); });
const ICON = `
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="48dp" android:height="48dp" android:viewportWidth="48" android:viewportHeight="48">
    <path android:fillColor="#1E88E5" android:pathData="M24,4L44,24L24,44L4,24Z"/>
</vector>
`;
const WRAPPER = (v) => 'distributionUrl=https\\://services.gradle.org/distributions/gradle-' + v + '-bin.zip\n';

const PROJECTS = {
  // Android Studio 3.4: Java, AndroidX, ConstraintLayout, R8 for release, its own release signing.
  classic: (d) => W(d, {
    'settings.gradle': "include ':app'\nrootProject.name='Classic Java'\n",
    'build.gradle': `
buildscript {
    repositories {
        google()
        jcenter()
    }
    dependencies {
        classpath 'com.android.tools.build:gradle:3.4.0'
    }
}
allprojects {
    repositories {
        google()
        jcenter()
    }
}
task clean(type: Delete) {
    delete rootProject.buildDir
}
`,
    'gradle.properties': 'org.gradle.jvmargs=-Xmx1536m\nandroid.useAndroidX=true\nandroid.enableJetifier=true\n',
    'gradle/wrapper/gradle-wrapper.properties': WRAPPER('5.1.1'),
    'local.properties': 'sdk.dir=C\\:\\\\Users\\\\someone\\\\AppData\\\\Local\\\\Android\\\\Sdk\n',
    'app/build.gradle': `
apply plugin: 'com.android.application'

android {
    compileSdkVersion 28
    buildToolsVersion "28.0.3"
    defaultConfig {
        applicationId "com.eagle.sample.classic"
        minSdkVersion 19
        targetSdkVersion 28
        versionCode 3
        versionName "1.2"
        testInstrumentationRunner "androidx.test.runner.AndroidJUnitRunner"
    }
    buildTypes {
        release {
            minifyEnabled true
            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
        }
    }
}

dependencies {
    implementation fileTree(dir: 'libs', include: ['*.jar'])
    implementation 'androidx.appcompat:appcompat:1.0.2'
    implementation 'androidx.constraintlayout:constraintlayout:1.1.3'
    testImplementation 'junit:junit:4.12'
    androidTestImplementation 'androidx.test:runner:1.1.1'
    androidTestImplementation 'androidx.test.espresso:espresso-core:3.1.1'
}
`,
    'app/proguard-rules.pro': '# none\n',
    'app/src/main/AndroidManifest.xml': `
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.eagle.sample.classic">
    <application android:allowBackup="true" android:icon="@drawable/ic_launcher" android:label="@string/app_name" android:supportsRtl="true" android:theme="@style/AppTheme">
        <activity android:name=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
    'app/src/main/java/com/eagle/sample/classic/MainActivity.java': `
package com.eagle.sample.classic;

import androidx.appcompat.app.AppCompatActivity;
import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;

public class MainActivity extends AppCompatActivity {
    private int count;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        final TextView text = findViewById(R.id.text);
        Button button = findViewById(R.id.button);
        button.setOnClickListener(v -> text.setText(getString(R.string.clicked, ++count)));
    }
}
`,
    'app/src/main/res/layout/activity_main.xml': `
<?xml version="1.0" encoding="utf-8"?>
<androidx.constraintlayout.widget.ConstraintLayout xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:app="http://schemas.android.com/apk/res-auto" android:layout_width="match_parent" android:layout_height="match_parent">
    <TextView android:id="@+id/text" android:layout_width="wrap_content" android:layout_height="wrap_content" android:text="@string/hello"
        app:layout_constraintBottom_toBottomOf="parent" app:layout_constraintLeft_toLeftOf="parent" app:layout_constraintRight_toRightOf="parent" app:layout_constraintTop_toTopOf="parent" />
    <Button android:id="@+id/button" android:layout_width="wrap_content" android:layout_height="wrap_content" android:text="@string/press"
        app:layout_constraintTop_toBottomOf="@id/text" app:layout_constraintLeft_toLeftOf="parent" app:layout_constraintRight_toRightOf="parent" />
</androidx.constraintlayout.widget.ConstraintLayout>
`,
    'app/src/main/res/values/strings.xml': '<resources>\n    <string name="app_name">Classic Java</string>\n    <string name="hello">Hello Eagle</string>\n    <string name="press">Press</string>\n    <string name="clicked">Pressed %1$d times</string>\n</resources>\n',
    'app/src/main/res/values/styles.xml': '<resources>\n    <style name="AppTheme" parent="Theme.AppCompat.Light.DarkActionBar">\n        <item name="colorPrimary">#1E88E5</item>\n    </style>\n</resources>\n',
    'app/src/main/res/drawable/ic_launcher.xml': ICON,
    'app/src/test/java/com/eagle/sample/classic/ExampleUnitTest.java': 'package com.eagle.sample.classic;\nimport org.junit.Test;\nimport static org.junit.Assert.*;\npublic class ExampleUnitTest { @Test public void add() { assertEquals(4, 2 + 2); } }\n',
    '.idea/misc.xml': '<project/>\n', 'app/app.iml': '<module/>\n', 'app/build/stale.txt': 'old build output\n'
  }),

  // Android Studio 2021-2022, Java: a library module, RecyclerView, Material, ViewModel, Room with annotation
  // processing, compileSdk 32 and library versions newer than carried; the Kotlin plugin left on a Java module.
  library: (d) => W(d, {
    'settings.gradle': "include ':app', ':core'\nrootProject.name = \"Library App\"\n",
    'build.gradle': `
buildscript {
    ext.kotlin_version = '1.6.21'
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath 'com.android.tools.build:gradle:7.2.1'
        classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlin_version"
    }
}
allprojects {
    repositories {
        google()
        mavenCentral()
    }
}
`,
    'gradle.properties': 'android.useAndroidX=true\nandroid.nonTransitiveRClass=true\n',
    'core/build.gradle': `
plugins {
    id 'com.android.library'
    id 'kotlin-android'
}

android {
    compileSdk 32
    defaultConfig {
        minSdk 21
        targetSdk 32
    }
    compileOptions {
        sourceCompatibility JavaVersion.VERSION_11
        targetCompatibility JavaVersion.VERSION_11
    }
    kotlinOptions {
        jvmTarget = '11'
    }
}
dependencies {
    implementation "org.jetbrains.kotlin:kotlin-stdlib:$kotlin_version"
    api 'androidx.room:room-runtime:2.4.2'
    annotationProcessor 'androidx.room:room-compiler:2.4.2'
}
`,
    'core/src/main/AndroidManifest.xml': '<manifest package="com.eagle.sample.core" />\n',
    'core/src/main/java/com/eagle/sample/core/Item.java': `
package com.eagle.sample.core;

import androidx.room.Entity;
import androidx.room.PrimaryKey;

@Entity
public class Item {
    @PrimaryKey public int id;
    public String title;

    public Item(int id, String title) { this.id = id; this.title = title; }
}
`,
    'core/src/main/java/com/eagle/sample/core/ItemDao.java': `
package com.eagle.sample.core;

import androidx.room.Dao;
import androidx.room.Insert;
import androidx.room.OnConflictStrategy;
import androidx.room.Query;
import java.util.List;

@Dao
public interface ItemDao {
    @Query("SELECT * FROM Item ORDER BY id") List<Item> all();
    @Insert(onConflict = OnConflictStrategy.REPLACE) void put(List<Item> items);
}
`,
    'core/src/main/java/com/eagle/sample/core/Store.java': `
package com.eagle.sample.core;

import android.content.Context;
import androidx.room.Database;
import androidx.room.Room;
import androidx.room.RoomDatabase;

@Database(entities = {Item.class}, version = 1, exportSchema = false)
public abstract class Store extends RoomDatabase {
    public abstract ItemDao items();

    private static Store store;
    public static synchronized Store get(Context context) {
        if (store == null) store = Room.databaseBuilder(context.getApplicationContext(), Store.class, "items.db").build();
        return store;
    }
}
`,
    'app/build.gradle': `
plugins {
    id 'com.android.application'
}

android {
    compileSdk 32
    defaultConfig {
        applicationId "com.eagle.sample.library"
        minSdk 21
        targetSdk 32
        versionCode 7
        versionName "2.0.1"
    }
    compileOptions {
        sourceCompatibility JavaVersion.VERSION_11
        targetCompatibility JavaVersion.VERSION_11
    }
    buildTypes {
        release {
            minifyEnabled false
        }
    }
}

dependencies {
    implementation project(':core')
    implementation 'androidx.appcompat:appcompat:1.4.2'
    implementation 'androidx.recyclerview:recyclerview:1.2.1'
    implementation 'com.google.android.material:material:1.6.1'
    implementation 'androidx.lifecycle:lifecycle-viewmodel:2.5.0'
    implementation 'androidx.lifecycle:lifecycle-livedata:2.5.0'
    testImplementation 'junit:junit:4.13.2'
}
`,
    'app/src/main/AndroidManifest.xml': `
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.eagle.sample.library">
    <application android:icon="@drawable/ic_launcher" android:label="Library App" android:theme="@style/AppTheme">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
    'app/src/main/java/com/eagle/sample/library/ItemsModel.java': `
package com.eagle.sample.library;

import android.app.Application;
import androidx.lifecycle.AndroidViewModel;
import androidx.lifecycle.LiveData;
import androidx.lifecycle.MutableLiveData;
import com.eagle.sample.core.Item;
import com.eagle.sample.core.Store;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class ItemsModel extends AndroidViewModel {
    private final MutableLiveData<List<Item>> items = new MutableLiveData<>();
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    public ItemsModel(Application app) { super(app); }

    public LiveData<List<Item>> items() { return items; }

    public void load() {
        io.execute(() -> {
            List<Item> list = new ArrayList<>();
            for (int i = 1; i <= 20; i++) list.add(new Item(i, "Item " + i));
            Store.get(getApplication()).items().put(list);
            items.postValue(Store.get(getApplication()).items().all());
        });
    }

    @Override protected void onCleared() { io.shutdown(); }
}
`,
    'app/src/main/java/com/eagle/sample/library/MainActivity.java': `
package com.eagle.sample.library;

import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.ViewGroup;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.lifecycle.ViewModelProvider;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;
import com.eagle.sample.core.Item;
import com.google.android.material.floatingactionbutton.FloatingActionButton;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends AppCompatActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        RecyclerView list = findViewById(R.id.list);
        list.setLayoutManager(new LinearLayoutManager(this));
        Adapter adapter = new Adapter();
        list.setAdapter(adapter);
        ItemsModel model = new ViewModelProvider(this).get(ItemsModel.class);
        model.items().observe(this, adapter::show);
        FloatingActionButton fab = findViewById(R.id.fab);
        fab.setOnClickListener(v -> model.load());
        model.load();
    }

    static class Adapter extends RecyclerView.Adapter<Adapter.Holder> {
        private final List<Item> items = new ArrayList<>();
        static class Holder extends RecyclerView.ViewHolder { final TextView text; Holder(TextView v) { super(v); text = v; } }
        void show(List<Item> list) { items.clear(); items.addAll(list); notifyDataSetChanged(); }
        @NonNull @Override public Holder onCreateViewHolder(@NonNull ViewGroup parent, int type) {
            return new Holder((TextView) LayoutInflater.from(parent.getContext()).inflate(android.R.layout.simple_list_item_1, parent, false));
        }
        @Override public void onBindViewHolder(@NonNull Holder h, int position) { h.text.setText(items.get(position).title); }
        @Override public int getItemCount() { return items.size(); }
    }
}
`,
    'app/src/main/res/layout/activity_main.xml': `
<?xml version="1.0" encoding="utf-8"?>
<androidx.coordinatorlayout.widget.CoordinatorLayout xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:app="http://schemas.android.com/apk/res-auto" android:layout_width="match_parent" android:layout_height="match_parent">
    <androidx.recyclerview.widget.RecyclerView android:id="@+id/list" android:layout_width="match_parent" android:layout_height="match_parent" />
    <com.google.android.material.floatingactionbutton.FloatingActionButton android:id="@+id/fab" android:layout_width="wrap_content"
        android:layout_height="wrap_content" android:layout_gravity="bottom|end" android:layout_margin="16dp" app:srcCompat="@drawable/ic_launcher" />
</androidx.coordinatorlayout.widget.CoordinatorLayout>
`,
    'app/src/main/res/values/styles.xml': '<resources>\n    <style name="AppTheme" parent="Theme.MaterialComponents.DayNight.DarkActionBar">\n        <item name="colorPrimary">#00897B</item>\n    </style>\n</resources>\n',
    'app/src/main/res/drawable/ic_launcher.xml': ICON
  }),

  // Before AndroidX (Android Studio 3.1): support library 27, compile configurations, the old Maven repository line.
  support: (d) => W(d, {
    'settings.gradle': "include ':app'\n",
    'build.gradle': `
buildscript {
    repositories {
        jcenter()
        maven { url 'https://maven.google.com' }
    }
    dependencies {
        classpath 'com.android.tools.build:gradle:3.1.4'
    }
}
allprojects {
    repositories {
        jcenter()
        maven { url "https://maven.google.com" }
    }
}
`,
    'app/build.gradle': `
apply plugin: 'com.android.application'

android {
    compileSdkVersion 27
    buildToolsVersion '27.0.3'
    defaultConfig {
        applicationId 'com.eagle.sample.support'
        minSdkVersion 16
        targetSdkVersion 27
        versionCode 1
        versionName '1.0'
        multiDexEnabled true
    }
}

dependencies {
    implementation 'com.android.support:appcompat-v7:27.1.1'
    implementation 'com.android.support:design:27.1.1'
    implementation 'com.android.support.constraint:constraint-layout:1.1.2'
    implementation 'com.android.support:multidex:1.0.3'
    implementation 'com.google.code.gson:gson:2.8.2'
}
`,
    'app/src/main/AndroidManifest.xml': `
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.eagle.sample.support">
    <application android:name="android.support.multidex.MultiDexApplication" android:icon="@drawable/ic_launcher" android:label="Support App" android:theme="@style/Theme.AppCompat.Light">
        <activity android:name=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
    'app/src/main/java/com/eagle/sample/support/MainActivity.java': `
package com.eagle.sample.support;

import android.os.Bundle;
import android.support.design.widget.Snackbar;
import android.support.v7.app.AppCompatActivity;
import android.widget.TextView;
import com.google.gson.Gson;

public class MainActivity extends AppCompatActivity {
    static class Point { int x = 1; int y = 2; }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        TextView view = new TextView(this);
        view.setText(new Gson().toJson(new Point()));
        setContentView(view);
        Snackbar.make(view, "Support library", Snackbar.LENGTH_SHORT).show();
    }
}
`,
    'app/src/main/res/drawable/ic_launcher.xml': ICON
  }),

  // Android Studio 2024 "Empty Views Activity" in Java: Kotlin DSL build files, version catalog, namespace,
  // compileSdk 34, Java 11, Material 3, edge-to-edge and window insets, data extraction rules.
  modern: (d) => W(d, {
    'settings.gradle.kts': `
pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\\\.android.*")
                includeGroupByRegex("com\\\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "Modern App"
include(":app")
`,
    'build.gradle.kts': `
// Top-level build file where you can add configuration options common to all sub-projects/modules.
plugins {
    alias(libs.plugins.android.application) apply false
}
`,
    'gradle.properties': 'org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\nandroid.useAndroidX=true\nkotlin.code.style=official\nandroid.nonTransitiveRClass=true\n',
    'gradle/wrapper/gradle-wrapper.properties': WRAPPER('8.7'),
    'gradle/libs.versions.toml': `
[versions]
agp = "8.5.2"
junit = "4.13.2"
junitVersion = "1.2.1"
espressoCore = "3.6.1"
appcompat = "1.7.0"
material = "1.12.0"
activity = "1.9.1"
constraintlayout = "2.1.4"

[libraries]
junit = { group = "junit", name = "junit", version.ref = "junit" }
androidx-junit = { group = "androidx.test.ext", name = "junit", version.ref = "junitVersion" }
androidx-espresso-core = { group = "androidx.test.espresso", name = "espresso-core", version.ref = "espressoCore" }
androidx-appcompat = { group = "androidx.appcompat", name = "appcompat", version.ref = "appcompat" }
material = { group = "com.google.android.material", name = "material", version.ref = "material" }
androidx-activity = { group = "androidx.activity", name = "activity", version.ref = "activity" }
androidx-constraintlayout = { group = "androidx.constraintlayout", name = "constraintlayout", version.ref = "constraintlayout" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
`,
    'app/build.gradle.kts': `
plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "com.eagle.sample.modern"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.eagle.sample.modern"
        minSdk = 23
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

dependencies {

    implementation(libs.androidx.appcompat)
    implementation(libs.material)
    implementation(libs.androidx.activity)
    implementation(libs.androidx.constraintlayout)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)
}
`,
    'app/proguard-rules.pro': '# Add project specific ProGuard rules here.\n',
    'app/src/main/AndroidManifest.xml': `
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">

    <application
        android:allowBackup="true"
        android:dataExtractionRules="@xml/data_extraction_rules"
        android:fullBackupContent="@xml/backup_rules"
        android:icon="@drawable/ic_launcher"
        android:label="@string/app_name"
        android:roundIcon="@drawable/ic_launcher"
        android:supportsRtl="true"
        android:theme="@style/Theme.ModernApp"
        tools:targetApi="31">
        <activity
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />

                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>

</manifest>
`,
    'app/src/main/java/com/eagle/sample/modern/MainActivity.java': `
package com.eagle.sample.modern;

import android.os.Bundle;

import androidx.activity.EdgeToEdge;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

public class MainActivity extends AppCompatActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        setContentView(R.layout.activity_main);
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.main), (v, insets) -> {
            Insets systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            v.setPadding(systemBars.left, systemBars.top, systemBars.right, systemBars.bottom);
            return insets;
        });
    }
}
`,
    'app/src/main/res/layout/activity_main.xml': `
<?xml version="1.0" encoding="utf-8"?>
<androidx.constraintlayout.widget.ConstraintLayout xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:app="http://schemas.android.com/apk/res-auto"
    xmlns:tools="http://schemas.android.com/tools"
    android:id="@+id/main"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    tools:context=".MainActivity">

    <TextView
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:text="Hello World!"
        app:layout_constraintBottom_toBottomOf="parent"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toTopOf="parent" />

</androidx.constraintlayout.widget.ConstraintLayout>
`,
    'app/src/main/res/values/strings.xml': '<resources>\n    <string name="app_name">Modern App</string>\n</resources>\n',
    'app/src/main/res/values/colors.xml': '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="black">#FF000000</color>\n    <color name="white">#FFFFFFFF</color>\n</resources>\n',
    'app/src/main/res/values/themes.xml': `
<resources xmlns:tools="http://schemas.android.com/tools">
    <!-- Base application theme. -->
    <style name="Base.Theme.ModernApp" parent="Theme.Material3.DayNight.NoActionBar">
        <!-- Customize your light theme here. -->
        <!-- <item name="colorPrimary">@color/my_light_primary</item> -->
    </style>

    <style name="Theme.ModernApp" parent="Base.Theme.ModernApp" />
</resources>
`,
    'app/src/main/res/values-night/themes.xml': `
<resources xmlns:tools="http://schemas.android.com/tools">
    <!-- Base application theme. -->
    <style name="Base.Theme.ModernApp" parent="Theme.Material3.DayNight.NoActionBar">
        <!-- Customize your dark theme here. -->
        <!-- <item name="colorPrimary">@color/my_dark_primary</item> -->
    </style>
</resources>
`,
    'app/src/main/res/xml/backup_rules.xml': '<?xml version="1.0" encoding="utf-8"?>\n<full-backup-content>\n    <!--\n   <include domain="sharedpref" path="."/>\n   <exclude domain="sharedpref" path="device.xml"/>\n-->\n</full-backup-content>\n',
    'app/src/main/res/xml/data_extraction_rules.xml': '<?xml version="1.0" encoding="utf-8"?>\n<data-extraction-rules>\n    <cloud-backup>\n        <!-- TODO: Use <include> and <exclude> to control what is backed up.\n        <include .../>\n        <exclude .../>\n        -->\n    </cloud-backup>\n    <!--\n    <device-transfer>\n        <include .../>\n        <exclude .../>\n    </device-transfer>\n    -->\n</data-extraction-rules>\n',
    'app/src/main/res/drawable/ic_launcher.xml': ICON,
    'app/src/test/java/com/eagle/sample/modern/ExampleUnitTest.java': 'package com.eagle.sample.modern;\n\nimport org.junit.Test;\n\nimport static org.junit.Assert.*;\n\npublic class ExampleUnitTest {\n    @Test\n    public void addition_isCorrect() {\n        assertEquals(4, 2 + 2);\n    }\n}\n'
  })
};
const EXPECT = {
  classic: { package: 'com.eagle.sample.classic', versionName: '1.2', minSdk: 19 },
  library: { package: 'com.eagle.sample.library', versionName: '2.0.1', minSdk: 21 },
  support: { package: 'com.eagle.sample.support', versionName: '1.0', minSdk: 16 },
  modern: { package: 'com.eagle.sample.modern', versionName: '1.0', minSdk: 23 }
};

// ---------------------------------------------------------------- the run
async function main() {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PROJECTS);
  const svc = androidBuild({ roots: [ROOT], workspace: path.join(WORK, 'workspace'), home: path.join(WORK, 'home'), log: () => undefined, progress: () => undefined });
  const tc = svc.toolchain();
  assert.ok(tc.ok, 'toolchain: ' + tc.reason);
  console.log('toolchain ' + JSON.stringify(tc.versions) + ', ' + tc.libraries + ' libraries');
  let failed = 0;
  for (const name of names) {
    const src = path.join(WORK, 'src', name); PROJECTS[name](src);
    const t0 = Date.now();
    try {
      // The modern one comes as a .zip with a top folder, like a download; the others as a folder.
      let from = src;
      if (name === 'modern') { from = path.join(WORK, name + '.zip'); zip.writeDir(src, from, 'ModernApp-main'); }
      const before = snapshot(src);
      const p = await svc.importProject(from, name);
      assert.deepStrictEqual(snapshot(src), before, name + ': the original project is never changed');
      assert.ok(!fs.existsSync(path.join(p.dir, '.idea')) && !fs.existsSync(path.join(p.dir, 'app', 'build')) && !fs.existsSync(path.join(p.dir, 'app', 'app.iml')), name + ': IDE state and build output are not copied');
      const blocks = p.report.filter((r) => r.level === 'block');
      assert.strictEqual(blocks.length, 0, name + ': nothing blocked: ' + JSON.stringify(blocks));
      for (const variant of ['debug', 'release']) {
        let b;
        try { b = await svc.build(p.id, variant); } catch (e) { throw new Error(variant + ' build failed: ' + e.message); }
        assert.ok(b.ok && b.apks.length === 1, name + ' ' + variant + ': one APK');
        const a = b.apks[0];
        assert.ok(a.verified, name + ' ' + variant + ': signature verified for Android 6.0: ' + a.verifyMessage);
        assert.strictEqual(a.package, EXPECT[name].package, name + ': package');
        assert.strictEqual(a.versionName, EXPECT[name].versionName, name + ': versionName');
        assert.strictEqual(a.minSdk, EXPECT[name].minSdk, name + ': minSdk');
        assert.ok(a.android6, name + ': installs on Android 6.0');
        assert.ok(a.targetSdk <= 30, name + ': targetSdk ' + a.targetSdk);
        assert.ok(a.launchable, name + ': has a launcher activity');
        assert.ok(fs.statSync(a.file).size > 10000, name + ': APK written');
        console.log('  ' + name + ' ' + variant + ': ' + path.basename(a.file) + ' ' + Math.round(a.size / 1024) + ' KB, ' + b.seconds + ' s' + (b.versions.length ? ', versions: ' + b.versions.join('; ') : ''));
      }
      console.log('ok   ' + name + ' (' + Math.round((Date.now() - t0) / 1000) + ' s; ' + p.report.length + ' conversion notes)');
    } catch (e) {
      failed++;
      console.log('FAIL ' + name + ': ' + e.message.split('\n').slice(0, 40).join('\n'));
    }
  }
  // Kotlin: refused at import, nothing left in the workspace.
  const kdir = path.join(WORK, 'src', 'kotlin-app'); W(kdir, { 'settings.gradle': "include ':app'\n", 'app/build.gradle': "apply plugin: 'com.android.application'\napply plugin: 'kotlin-android'\n", 'app/src/main/java/a/Main.kt': 'package a\nclass Main\n' });
  const listed = svc.list().length;
  await assert.rejects(() => svc.importProject(kdir), /Kotlin project.*Java/);
  assert.strictEqual(svc.list().length, listed, 'a refused project is not listed');
  console.log('ok   kotlin project refused');
  // A .zip whose entries point outside its folder is refused entry by entry, never written outside.
  const evil = path.join(WORK, 'evil.zip');
  fs.writeFileSync(evil, zip.write([{ name: '../../outside.txt', data: 'x' }, { name: 'p/settings.gradle', data: "include ':app'\n" }]).buf);
  await svc.importProject(evil).catch(() => null);
  assert.ok(!fs.existsSync(path.join(WORK, 'outside.txt')) && !fs.existsSync(path.join(WORK, 'workspace', 'outside.txt')), 'zip slip refused');
  console.log(failed ? failed + ' project(s) failed' : 'All Android projects built (' + names.join(', ') + ')');
  if (!failed && !process.env.KEEP) rm(WORK); else console.log('Work folder: ' + WORK);
  process.exit(failed ? 1 : 0);
}
function snapshot(dir) { const out = {}; (function w(d) { fs.readdirSync(d, { withFileTypes: true }).forEach((e) => { const p = path.join(d, e.name); if (e.isDirectory()) w(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); }); })(dir); return out; }
function rm(p) { try { (fs.rmSync || fs.rmdirSync)(p, { recursive: true, force: true }); } catch (e) { /* left for the OS */ } }
main().catch((e) => { console.error(e); process.exit(1); });
