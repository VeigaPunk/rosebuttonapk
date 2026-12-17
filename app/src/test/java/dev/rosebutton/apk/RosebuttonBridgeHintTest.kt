package dev.rosebutton.apk

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RosebuttonBridgeHintTest {
    @Test
    fun matchesOnlyTheRosebuttonTabPage() {
        assertTrue(RosebuttonBridgeHint.matchesPage("https://appassets.androidplatform.net/rosebutton/index.html"))
        assertTrue(RosebuttonBridgeHint.matchesPage("https://appassets.androidplatform.net/rosebutton/index.html?v=1"))
        assertFalse(RosebuttonBridgeHint.matchesPage("https://appassets.androidplatform.net/rosebuttonxxt/index.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage("https://appassets.androidplatform.net/bridge/index.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage("https://appassets.androidplatform.net/studio/index.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage("http://appassets.androidplatform.net/rosebutton/index.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage("https://example.com/rosebutton/index.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage("https://appassets.androidplatform.net:8443/rosebutton/index.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage("https://user@appassets.androidplatform.net/rosebutton/index.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage("https://appassets.androidplatform.net/rosebutton/other.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage("about:blank"))
        assertFalse(RosebuttonBridgeHint.matchesPage(""))
        assertFalse(RosebuttonBridgeHint.matchesPage(null))
    }
}
