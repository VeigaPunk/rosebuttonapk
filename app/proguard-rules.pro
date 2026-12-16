-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# WebView JavaScript bridge: keep every @JavascriptInterface method reachable from window.RosebuttonNative.
-keepclassmembers class dev.rosebutton.apk.** {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class dev.rosebutton.apk.RosebuttonNative { *; }
