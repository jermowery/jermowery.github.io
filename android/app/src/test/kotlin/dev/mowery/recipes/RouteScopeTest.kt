package dev.mowery.recipes

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RouteScopeTest {
    @Test
    fun manifestScopesAppLinksAwayFromClipLoop() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("android:host=\"mowery.dev\""))
        assertTrue(manifest.contains("android:pathPrefix=\"/recipes\""))
        assertTrue(manifest.contains("android:pathPrefix=\"/privacy\""))
        assertFalse(
            "App Links must not intercept /cliploop paths",
            manifest.contains("pathPrefix=\"/cliploop\""),
        )
    }

    @Test
    fun manifestRequestsOnlyNetworkStatePermission() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        val permMatches =
            Regex("""<uses-permission[^>]+android:name="([^"]+)"""")
                .findAll(manifest)
                .map { it.groupValues[1] }
                .toList()
        assertTrue(permMatches == listOf("android.permission.ACCESS_NETWORK_STATE"))
    }

    @Test
    fun manifestDeclaresManageDataLauncherActivityAndAdaptiveIcon() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(
            manifest.contains("com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity"),
        )
        assertTrue(
            manifest.contains("android.support.customtabs.action.ACTION_MANAGE_TRUSTED_WEB_ACTIVITY_DATA"),
        )

        val adaptiveIcon = File("src/main/res/mipmap-anydpi/ic_launcher.xml").readText()
        assertTrue(adaptiveIcon.contains("@drawable/ic_launcher_background"))
        assertTrue(adaptiveIcon.contains("@drawable/ic_launcher_foreground"))
        assertTrue(adaptiveIcon.contains("@drawable/ic_launcher_monochrome"))
    }
}
