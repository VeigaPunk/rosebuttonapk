package dev.rosebutton.apk

/**
 * Download bridge for the rosebutton tab's `<a download>` blob links, which Android WebView does not
 * save by itself. The bundle's own `index-D1A9ZvkA.js` stays untouched: this script captures blob
 * clicks and hands the blob text to `RosebuttonNative.exportFile` when the native bridge offers it.
 */
object RosebuttonExport {
    const val MAX_TEXT_LENGTH: Int = 32 * 1024 * 1024
    private val FILE_NAME = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,119}")
    private val MIME_TYPE = Regex("[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*")

    /** A single plain file name (never a path, dot file or `..` traversal), or null when unsafe. */
    fun fileName(name: String?): String? {
        if (name == null || name != name.trim()) return null
        if (!FILE_NAME.matches(name)) return null
        if (name == "." || name == ".." || name.contains("..")) return null
        return name
    }

    /** Bare lowercase MIME type (any `;charset=...` parameter dropped), or null when malformed. */
    fun mimeType(mime: String?): String? {
        if (mime == null) return null
        val bare = mime.substringBefore(';').trim().lowercase()
        if (bare.length !in 3..120) return null
        return if (MIME_TYPE.matches(bare)) bare else null
    }

    val SCRIPT: String = """
(function () {
  if (window.__rosebuttonApkExport) return;
  window.__rosebuttonApkExport = true;
  var blobs = Object.create(null);
  if (typeof URL !== "undefined" && URL.createObjectURL && URL.revokeObjectURL) {
    var createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function (obj) {
      var url = createObjectURL(obj);
      if (typeof Blob !== "undefined" && obj instanceof Blob) blobs[url] = obj;
      return url;
    };
    var revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = function (url) {
      delete blobs[url];
      return revokeObjectURL(url);
    };
  }
  function notice(message) {
    var box = document.createElement("div");
    box.setAttribute("role", "status");
    box.textContent = message;
    box.style.cssText = "position:fixed;left:16px;right:16px;bottom:16px;z-index:99999;padding:10px 14px;border-radius:8px;font:13px sans-serif;color:#0b0c0f;background:#ffb4ab;box-shadow:0 2px 12px rgba(0,0,0,.4)";
    document.body.appendChild(box);
    setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 6000);
  }
  function save(blob, name, bridge) {
    var mime = blob && blob.type ? blob.type : "application/x-ndjson";
    var reader = new FileReader();
    reader.onload = function () {
      var text = typeof reader.result === "string" ? reader.result : "";
      var saved = false;
      try {
        var raw = bridge.exportFile(name, mime, text);
        saved = !!raw && JSON.parse(raw).ok === true;
      } catch (e) {
        saved = false;
      }
      if (!saved) notice("Could not save " + name + " to Downloads.");
    };
    reader.onerror = function () {
      notice("Could not read the export data for " + name + ".");
    };
    reader.readAsText(blob);
  }
  document.addEventListener("click", function (ev) {
    if (ev.defaultPrevented) return;
    var target = ev.target;
    var anchor = target && target.closest ? target.closest("a[download]") : null;
    if (!anchor) return;
    var href = anchor.href || "";
    if (href.indexOf("blob:") !== 0) return;
    var bridge = window.RosebuttonNative;
    if (!bridge || typeof bridge.exportFile !== "function") return;
    var name = anchor.getAttribute("download") || anchor.download || "export.txt";
    ev.preventDefault();
    var cached = blobs[href];
    if (cached) {
      delete blobs[href];
      save(cached, name, bridge);
      return;
    }
    fetch(href).then(function (res) {
      return res.blob();
    }).then(function (blob) {
      save(blob, name, bridge);
    }).catch(function () {
      notice("Could not read the export data for " + name + ".");
    });
  }, true);
})();
""".trimIndent()
}
