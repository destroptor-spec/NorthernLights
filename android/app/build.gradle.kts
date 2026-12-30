import java.util.Properties

plugins {
    id("com.android.application")
}

// The app carries the server's version, from the one place it is written.
val release: String = providers.fileContents(rootProject.layout.projectDirectory.file("../package.json")).asText.get()
    .let { Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(it)!!.groupValues[1] }

/** Android only updates to a higher number: 1.1.0-rc.2 is 1010042, 1.1.0 is 1010099. Alpha, beta and rc follow each other. */
fun codeOf(version: String): Int {
    val parts = Regex("(\\d+)\\.(\\d+)\\.(\\d+)(?:-(alpha|beta|rc)\\.(\\d+))?").matchEntire(version)?.groupValues
        ?: error("package.json's version $version is not one this app can carry")
    val (major, minor, patch) = parts.slice(1..3).map(String::toInt)
    val number = parts[5].toIntOrNull() ?: 0
    val (from, last) = when (parts[4]) { "alpha" -> 0 to 19; "beta" -> 20 to 19; "rc" -> 40 to 58; else -> 99 to 0 }
    check(minor < 100 && patch < 100 && number <= last) { "$version doesn't fit in a version code" }
    return major * 1_000_000 + minor * 10_000 + patch * 100 + from + number
}

// The maintainer's key (android/make-key.sh), never in the repository. Without it the release build is unsigned.
val signingFile = file(
    providers.environmentVariable("NORSONA_ANDROID_KEYS").orElse(providers.systemProperty("user.home").map { "$it/.config/norsona" }).get() +
        "/android-signing.properties",
)
val signing = providers.fileContents(layout.file(provider { signingFile })).asText.orNull
    ?.let { text -> Properties().apply { load(text.reader()) } }

android {
    namespace = "app.norsona"
    compileSdk = 37
    defaultConfig {
        // Not final: settle the id before the first build anyone else installs.
        applicationId = "app.norsona"
        minSdk = 26
        targetSdk = 36
        versionCode = codeOf(release)
        versionName = release
    }
    if (signing != null) {
        signingConfigs.create("release") {
            storeFile = file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("storePassword") // one password: a PKCS12 file has no second
        }
        buildTypes.named("release") { signingConfig = signingConfigs["release"] }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    val media3 = "1.11.2"
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-session:$media3")
    implementation("androidx.mediarouter:mediarouter:1.9.1")
    implementation("androidx.webkit:webkit:1.18.0")
    testImplementation("junit:junit:4.13.2")
}
