import java.util.Properties
import org.gradle.api.GradleException

plugins {
    alias(libs.plugins.android.application)
}

// Optional release signing: without a keystore properties file a fresh clone still builds
// an unsigned release APK. The properties file is read from ROSEBUTTON_KEYSTORE_PROPERTIES
// when set, otherwise from <repo root>/keystore.properties. Secrets stay outside the repo.
val envKeystorePropertiesPath = providers.environmentVariable("ROSEBUTTON_KEYSTORE_PROPERTIES")
    .orNull
    ?.trim()
    ?.takeIf { it.isNotEmpty() }

val keystorePropertiesFile = if (envKeystorePropertiesPath != null) {
    rootProject.file(envKeystorePropertiesPath).also { file ->
        if (!file.isFile) {
            throw GradleException(
                "ROSEBUTTON_KEYSTORE_PROPERTIES points to a missing file: $envKeystorePropertiesPath",
            )
        }
    }
} else {
    rootProject.file("keystore.properties").takeIf { it.isFile }
}

val keystoreProperties = Properties().apply {
    keystorePropertiesFile?.let { file -> file.inputStream().use(::load) }
}

// storeFile may be absolute or relative to the repository root (never relative to app/).
// A properties file that exists is treated as an intent to sign: missing keys fail clearly
// instead of silently producing an unsigned release APK.
val releaseStoreFile: File? = keystorePropertiesFile?.let {
    val storePath = keystoreProperties.getProperty("storeFile")?.trim()
    if (storePath.isNullOrEmpty()) {
        throw GradleException("Release signing properties are missing required key: storeFile")
    }
    val missingKeys = listOf("storePassword", "keyAlias", "keyPassword")
        .filter { keystoreProperties.getProperty(it).isNullOrBlank() }
    if (missingKeys.isNotEmpty()) {
        throw GradleException(
            "Release signing properties are missing required keys: ${missingKeys.joinToString()}",
        )
    }
    rootProject.file(storePath).also { file ->
        if (!file.isFile) {
            throw GradleException("Release keystore file not found: $storePath")
        }
    }
}

android {
    namespace = "dev.rosebutton.apk"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.rosebutton.apk"
        minSdk = 29
        targetSdk = 36
        versionCode = 7
        versionName = "0.4.0"
    }

    signingConfigs {
        if (releaseStoreFile != null) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = signingConfigs.findByName("release")
            vcsInfo { include = false }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = false
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    sourceSets {
        getByName("test").resources.srcDir(rootProject.file("fixtures"))
    }

    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }

    androidResources {
        noCompress += "woff2"
        // AGP's default ignore list plus the synced bundles' PROVENANCE.md: repository build records
        // that no page or native code reads. Licence texts still ship.
        ignoreAssetsPattern =
            "!.svn:!.git:!.ds_store:!*.scc:.*:<dir>_*:!CVS:!thumbs.db:!picasa.ini:!*~:!PROVENANCE.md"
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
        checkDependencies = false
    }

    packaging {
        // Store classes.dex compressed (ART extracts it at install): deterministic shrink of the
        // largest APK entry while keeping the universal single-APK shape (no native libs).
        dex {
            useLegacyPackaging = true
        }
        // kotlin-stdlib ships .kotlin_builtins metadata only read by kotlin-reflect; the app
        // retains zero kotlin/* classes and never loads reflect (verified via dexdump/mapping).
        resources {
            excludes += "/kotlin/**"
        }
    }
}

dependencies {
    testImplementation(libs.junit)
    testImplementation(libs.org.json)
}
