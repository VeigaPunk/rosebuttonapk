// The iPhone app. A build of its own, so that the Android one does not change.
pluginManagement {
    repositories {
        // Another copy of Maven Central, for a machine that Maven Central turns away: -PcentralMirror=https://…
        providers.gradleProperty("centralMirror").orNull?.let { maven(it) }
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        providers.gradleProperty("centralMirror").orNull?.let { maven(it) }
        google()
        mavenCentral()
    }
}

rootProject.name = "rosebutton-ios"
include(":compat", ":kit")
