package dev.mowery.recipes

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Document
import org.w3c.dom.Element

class RouteScopeTest {
    private val androidNs = "http://schemas.android.com/apk/res/android"

    private fun parseXml(path: String): Document {
        val factory = DocumentBuilderFactory.newInstance()
        factory.isNamespaceAware = true
        return factory.newDocumentBuilder().parse(File(path))
    }

    private fun Element.childElements(tag: String): List<Element> {
        val out = mutableListOf<Element>()
        val children = childNodes
        for (i in 0 until children.length) {
            val node = children.item(i)
            if (node is Element && node.tagName == tag) {
                out.add(node)
            }
        }
        return out
    }

    private fun Element.androidAttr(name: String): String? =
        getAttributeNS(androidNs, name).takeIf { it.isNotEmpty() }
            ?: getAttributeNodeNS(androidNs, name)?.value

    private fun findLauncherActivity(manifest: Document): Element {
        val app = manifest.documentElement.childElements("application").first()
        val launcher =
            app.childElements("activity").firstOrNull {
                it.androidAttr("name") == "com.google.androidbrowserhelper.trusted.LauncherActivity"
            }
        assertNotNull("LauncherActivity must be declared", launcher)
        return launcher!!
    }

    private fun metaDataMap(activity: Element): Map<String, Element> =
        activity.childElements("meta-data").associateBy { it.androidAttr("name").orEmpty() }

    @Test
    fun manifestScopesAppLinksAwayFromClipLoop() {
        val manifest = parseXml("src/main/AndroidManifest.xml")
        val launcher = findLauncherActivity(manifest)

        val autoVerifyFilters =
            launcher.childElements("intent-filter").filter {
                it.androidAttr("autoVerify") == "true"
            }
        assertEquals("Expected exactly one autoVerify App Links filter", 1, autoVerifyFilters.size)

        val filter = autoVerifyFilters.first()
        val actions = filter.childElements("action").map { it.androidAttr("name") }.toSet()
        val categories = filter.childElements("category").map { it.androidAttr("name") }.toSet()
        assertTrue(actions.contains("android.intent.action.VIEW"))
        assertTrue(categories.contains("android.intent.category.DEFAULT"))
        assertTrue(categories.contains("android.intent.category.BROWSABLE"))

        val dataEls = filter.childElements("data")
        val schemes = dataEls.mapNotNull { it.androidAttr("scheme") }.toSet()
        val hosts = dataEls.mapNotNull { it.androidAttr("host") }.toSet()
        assertEquals(setOf("https"), schemes)
        assertEquals(setOf("mowery.dev"), hosts)

        val paths = dataEls.mapNotNull { it.androidAttr("path") }.toSet()
        val prefixes = dataEls.mapNotNull { it.androidAttr("pathPrefix") }.toSet()
        val patterns = dataEls.mapNotNull { it.androidAttr("pathPattern") }.toSet()

        assertTrue("Expected bare root empty path", paths.contains(""))
        assertTrue("Expected root path /", paths.contains("/"))
        for (segment in listOf("/de", "/pt-br", "/recipes", "/tags", "/search", "/privacy")) {
            assertTrue("Missing exact path $segment", paths.contains(segment))
            assertTrue("Missing trailing-slash prefix $segment/", prefixes.contains("$segment/"))
            assertFalse(
                "Avoid unslashed pathPrefix=$segment that over-matches siblings",
                prefixes.contains(segment),
            )
        }

        val allPathSpecs = paths + prefixes + patterns
        assertTrue(
            "App Links must never claim /cliploop or /cliploop/app: $allPathSpecs",
            allPathSpecs.none { it.contains("cliploop", ignoreCase = true) },
        )
    }

    @Test
    fun manifestRequestsZeroPermissions() {
        val manifest = parseXml("src/main/AndroidManifest.xml")
        val permMatches =
            manifest.documentElement
                .childElements("uses-permission")
                .mapNotNull { it.androidAttr("name") }
        assertTrue("Expected zero uses-permission entries, got $permMatches", permMatches.isEmpty())
    }

    @Test
    fun manifestUsesExactAndroidBrowserHelperKeysAndShareTarget() {
        val manifest = parseXml("src/main/AndroidManifest.xml")
        val launcher = findLauncherActivity(manifest)
        val meta = metaDataMap(launcher)

        // androidbrowserhelper:2.8.0 requires the upstream "androix" spelling for divider colors.
        assertEquals(
            "@color/nav_divider_light",
            meta["androix.browser.trusted.NAVIGATION_BAR_DIVIDER_COLOR"]?.androidAttr("resource"),
        )
        assertEquals(
            "@color/nav_divider_dark",
            meta["androix.browser.trusted.NAVIGATION_BAR_DIVIDER_COLOR_DARK"]?.androidAttr("resource"),
        )
        assertFalse(
            "Old customtabs divider key is ignored by androidbrowserhelper:2.8.0",
            meta.containsKey("android.support.customtabs.trusted.NAVIGATION_BAR_DIVIDER_COLOR"),
        )
        assertFalse(
            "Old customtabs dark divider key is ignored by androidbrowserhelper:2.8.0",
            meta.containsKey("android.support.customtabs.trusted.NAVIGATION_BAR_DIVIDER_COLOR_DARK"),
        )

        assertEquals(
            "navigate-existing",
            meta["android.support.customtabs.trusted.LAUNCH_HANDLER_CLIENT_MODE"]?.androidAttr("value"),
        )

        val shareMeta = meta["android.support.customtabs.trusted.METADATA_SHARE_TARGET"]
        assertNotNull("METADATA_SHARE_TARGET must be declared", shareMeta)
        assertEquals("@string/share_target", shareMeta!!.androidAttr("resource"))

        val sendFilter =
            launcher.childElements("intent-filter").firstOrNull { filter ->
                filter.childElements("action").any { it.androidAttr("name") == "android.intent.action.SEND" }
            }
        assertNotNull("ACTION_SEND intent-filter must be declared for share target", sendFilter)
        assertTrue(
            sendFilter!!.childElements("category").any { it.androidAttr("name") == "android.intent.category.DEFAULT" },
        )
        assertTrue(
            sendFilter.childElements("data").any { it.androidAttr("mimeType") == "text/plain" },
        )

        val stringsDoc = parseXml("src/main/res/values/strings.xml")
        val shareStringEl =
            stringsDoc.documentElement
                .childElements("string")
                .firstOrNull { it.getAttribute("name") == "share_target" }
        assertNotNull("@string/share_target must exist", shareStringEl)
        val rawShareJson = shareStringEl!!.textContent.replace("\\\"", "\"")
        assertTrue("share_target must target ?source=share", rawShareJson.contains("\"action\":\"https://mowery.dev/?source=share\""))
        assertTrue("share_target must declare params title and text", rawShareJson.contains("\"title\":\"title\"") && rawShareJson.contains("\"text\":\"text\""))
    }

    @Test
    fun shortcutsUseShortcutTrampolineActivity() {
        val shortcutsDoc = parseXml("src/main/res/xml/shortcuts.xml")
        val shortcuts = shortcutsDoc.documentElement.childElements("shortcut")
        assertTrue("Expected at least 3 shortcuts", shortcuts.size >= 3)

        for (shortcut in shortcuts) {
            val intents = shortcut.childElements("intent")
            assertEquals("Each shortcut must define one intent", 1, intents.size)
            val intent = intents.first()
            assertEquals(
                "com.google.androidbrowserhelper.trusted.ShortcutTrampolineActivity",
                intent.androidAttr("targetClass"),
            )
            assertEquals("dev.mowery.recipes", intent.androidAttr("targetPackage"))
            val data = intent.androidAttr("data").orEmpty()
            assertTrue("Shortcut URI must use https://mowery.dev/: $data", data.startsWith("https://mowery.dev/"))
            assertFalse("Shortcut URI must not target /cliploop: $data", data.contains("/cliploop"))
        }
    }

    @Test
    fun manifestDeclaresMinimalTwaComponentsAndAdaptiveIcon() {
        val manifest = parseXml("src/main/AndroidManifest.xml")
        val app = manifest.documentElement.childElements("application").first()
        val activityNames = app.childElements("activity").mapNotNull { it.androidAttr("name") }.toSet()
        val serviceNames = app.childElements("service").mapNotNull { it.androidAttr("name") }.toSet()

        assertTrue(activityNames.contains("com.google.androidbrowserhelper.trusted.LauncherActivity"))
        assertTrue(activityNames.contains("com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity"))
        assertFalse(activityNames.any { it.contains("OfflineFirstTwaLauncherActivity") })
        assertFalse(activityNames.any { it.contains("NotificationPermissionRequestActivity") })
        assertFalse(activityNames.any { it.contains("WebViewFallbackActivity") })
        assertFalse(serviceNames.any { it.contains("DelegationService") })

        val adaptiveIcon = File("src/main/res/mipmap-anydpi/ic_launcher.xml").readText()
        assertTrue(adaptiveIcon.contains("@drawable/ic_launcher_background"))
        assertTrue(adaptiveIcon.contains("@drawable/ic_launcher_foreground"))
        assertTrue(adaptiveIcon.contains("@drawable/ic_launcher_monochrome"))
    }
}
