import org.jetbrains.kotlin.gradle.plugin.mpp.Framework

plugins {
    kotlin("multiplatform")
}

// Rosebutton without its Android window: the bridge, its server, OpenDesign and the media rules.
val ported = layout.buildDirectory.dir("ported")
fun port(name: String, from: String) = tasks.register<Exec>("port-$name") {
    val out = ported.get().dir(name)
    inputs.dir(rootProject.file("../$from"))
    inputs.dir("overrides")
    inputs.file(rootProject.file("tools/port.py"))
    outputs.dir(out)
    commandLine("python3", rootProject.file("tools/port.py"), name, out.asFile)
}
val main = port("main", "app/src/main/java")
val test = port("test", "app/src/test/java")

kotlin {
    val phone = listOf(iosArm64(), iosSimulatorArm64())
    val linux = linuxX64()
    (phone + linux).forEach { target ->
        val system = if (target == linux) "linux" else "ios"
        target.compilations["main"].defaultSourceSet.kotlin.srcDirs(main, "src/shared", "src/$system")
        target.compilations["test"].defaultSourceSet.kotlin.srcDirs(test, "test", "../testing/shared", "../testing/$system")
    }
    phone.forEach {
        it.binaries.framework {
            baseName = "RosebuttonKit"
            binaryOption("bundleId", "dev.rosebutton.kit")
            isStatic = true
        }
    }
    compilerOptions {
        optIn.addAll("kotlin.time.ExperimentalTime")
    }
    sourceSets.commonMain.dependencies {
        implementation(project(":compat"))
    }
    sourceSets.commonTest.dependencies {
        implementation(kotlin("test"))
    }
}

tasks.withType<org.jetbrains.kotlin.gradle.targets.native.tasks.KotlinNativeTest>().configureEach {
    // The assets and fixtures; a path on this machine is fine for the simulator too.
    environment("ROSEBUTTON_REPOSITORY", rootProject.file("..").absolutePath)
    environment("SIMCTL_CHILD_ROSEBUTTON_REPOSITORY", rootProject.file("..").absolutePath)
}
