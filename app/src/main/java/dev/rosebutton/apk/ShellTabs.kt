package dev.rosebutton.apk

/** The tab strip's pages, and which tab owns a page reached by a link or the back stack. */
object ShellTabs {
    data class Tab(val label: String, val path: String, val description: String)

    val ALL = listOf(
        Tab("rosebutton", "/rosebutton/index.html", "rosebutton tab"),
        Tab("xxt", "/rosebuttonxxt/index.html", "rosebuttonxxt tab"),
        Tab("bridge", "/bridge/index.html", "bridge tab"),
        Tab("studio", "/studio/index.html", "studio tab"),
    )

    /** Direction is a studio sub-page. */
    private val SUB_PAGES = mapOf("direction" to 3)
    private const val ORIGIN = "https://${AssetRequestMapping.HOST}/"

    /** Index of the tab that owns [url], or null for a page no tab owns. */
    fun indexOf(url: String?): Int? {
        if (url == null || !url.startsWith(ORIGIN)) return null
        val dir = url.substring(ORIGIN.length).substringBefore('?').substringBefore('#').substringBefore('/')
        return SUB_PAGES[dir] ?: ALL.indexOfFirst { it.path.startsWith("/$dir/") }.takeIf { it >= 0 }
    }

    fun url(index: Int): String = ORIGIN + ALL[index].path.substring(1)
}
