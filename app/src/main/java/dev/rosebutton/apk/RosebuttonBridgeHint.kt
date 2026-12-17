package dev.rosebutton.apk

import java.net.URI

/**
 * Small page-side addition loaded only in the rosebutton tab: points its existing
 * "Connect local bridge" form at the APK loopback bridge (127.0.0.1:5190) and supplies a
 * non-empty token, because the rosebutton bundle's form defaults to the host port 5180 and
 * requires a token while the APK loopback server is unauthenticated by contract.
 * The bundle itself stays untouched; without this script the card still works when the user
 * types http://127.0.0.1:5190 and any non-empty token manually.
 */
object RosebuttonBridgeHint {
    val SCRIPT: String = """
(function () {
  if (window.__rosebuttonApkBridgeHint) return;
  window.__rosebuttonApkBridgeHint = true;
  var APK_URL = "http://127.0.0.1:5190";
  var DEFAULT_URL = "http://127.0.0.1:5180";
  var TOKEN = "apk-loopback";
  function ensure(form) {
    var url = form.querySelector('input[type="url"]');
    var token = form.querySelector('input[type="password"]');
    var hint = form.querySelector("p.muted.small");
    if (url) {
      if (!url.value || url.value === DEFAULT_URL) url.value = APK_URL;
      url.placeholder = APK_URL;
    }
    if (token) {
      if (!token.value) token.value = TOKEN;
      token.placeholder = "any non-empty value (APK loopback has no auth)";
    }
    if (hint) {
      hint.textContent = "Android APK bridge: " + APK_URL + " streams live DualSense input from the bridge tab/USB. The loopback server accepts any non-empty token.";
    }
  }
  function bind(form) {
    if (!form || form.getAttribute("data-apk-bridge-hint")) return true;
    form.setAttribute("data-apk-bridge-hint", "1");
    form.addEventListener("click", function (ev) {
      var target = ev.target;
      if (target && target.closest && target.closest('button[type="submit"]')) ensure(form);
    }, true);
    form.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") ensure(form);
    }, true);
    var details = form.closest("details");
    if (details) details.addEventListener("toggle", function () { ensure(form); });
    ensure(form);
    return true;
  }
  function find() {
    var form = document.querySelector("form.bridge-form");
    return form ? bind(form) : false;
  }
  if (!find()) {
    var observer = new MutationObserver(function () {
      if (find()) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
})();
""".trimIndent()

    /** True only for the rosebutton tab page served from the APK asset origin. */
    fun matchesPage(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = try {
            URI(url)
        } catch (_: Throwable) {
            return false
        }
        if (!"https".equals(uri.scheme, ignoreCase = true)) return false
        if (!AssetRequestMapping.HOST.equals(uri.host, ignoreCase = true)) return false
        if (uri.port != -1 && uri.port != 443) return false
        if (uri.rawUserInfo != null) return false
        return uri.rawPath == "/rosebutton/index.html"
    }
}
