package dev.rosebutton.apk

import android.app.Application

class RosebuttonApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        BridgeRuntime.init(this)
    }
}
