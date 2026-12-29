plugins {
    kotlin("multiplatform")
}

kotlin {
    // Compiled per target instead of once for all, because the C types differ between the systems.
    val phone = listOf(iosArm64(), iosSimulatorArm64())
    val linux = linuxX64()
    phone.forEach { it.compilations["main"].defaultSourceSet.kotlin.srcDirs("src/shared", "src/ios") }
    linux.compilations["main"].defaultSourceSet.kotlin.srcDirs("src/shared", "src/linux")
    compilerOptions {
        optIn.addAll("kotlin.time.ExperimentalTime")
        freeCompilerArgs.addAll("-Xsuppress-warning=PARAMETER_NAME_CHANGED_ON_OVERRIDE")
    }
    sourceSets.commonMain.dependencies {
        api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
        api("com.squareup.okio:okio:3.17.0")
        implementation("org.jetbrains.kotlinx:kotlinx-datetime:0.7.1")
    }
}
