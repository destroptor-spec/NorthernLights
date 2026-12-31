// Cast framework 23 ships Kotlin 2.4 metadata. AGP's built-in Kotlin otherwise selects 2.2.
buildscript {
    dependencies { classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.21") }
}

plugins {
    id("com.android.application") version "9.5.3" apply false
}
