// 番号は version.txt（整数 1 個）だけで決める
val appVersion = rootProject.file("version.txt").readText().trim().toInt()

// 鍵は環境変数があるときだけ使う（なければ署名なし）
val ksPath: String? = System.getenv("APK_TEST_KEYSTORE_FILE")
val ksPass: String? = System.getenv("APK_TEST_KEY_PASSWORD")
val canSign = !ksPath.isNullOrBlank() && !ksPass.isNullOrEmpty()

plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "com.lenon.apktest"
    compileSdk {
        version = release(37) {
            minorApiLevel = 1
        }
    }

    defaultConfig {
        applicationId = "com.lenon.apktest"
        minSdk = 28
        targetSdk = 37
        versionCode = appVersion
        versionName = appVersion.toString()
    }

    signingConfigs {
        if (canSign) {
            create("release") {
                storeFile = File(ksPath!!)
                storeType = "PKCS12"
                storePassword = ksPass
                keyAlias = "apktest"
                keyPassword = ksPass
            }
        }
    }

    buildTypes {
        release {
            if (canSign) signingConfig = signingConfigs.getByName("release")
        }
    }
}
