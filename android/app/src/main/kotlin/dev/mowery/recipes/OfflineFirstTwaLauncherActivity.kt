package dev.mowery.recipes

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Bundle
import android.widget.Button
import androidx.core.content.edit
import com.google.androidbrowserhelper.trusted.LauncherActivity

/**
 * Thin offline-first Trusted Web Activity wrapper for https://mowery.dev.
 *
 * After the first online launch registers the PWA's Service Worker, all subsequent opens launch
 * directly into Chrome's fullscreen TWA. If the very first launch occurs offline, a friendly retry
 * prompt is shown instead of Chrome's raw network error page.
 */
class OfflineFirstTwaLauncherActivity : LauncherActivity() {
    override fun shouldLaunchImmediately(): Boolean = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (isFinishing) {
            return
        }
        tryLaunchTwa()
    }

    private fun tryLaunchTwa() {
        when {
            hasTwaLaunchedOnce() -> launchTwa()
            isOnline() -> firstTimeLaunchTwa()
            else -> renderOfflineFallback()
        }
    }

    private fun firstTimeLaunchTwa() {
        markTwaLaunchedOnce()
        launchTwa()
    }

    private fun renderOfflineFallback() {
        setContentView(R.layout.activity_offline_first)
        findViewById<Button>(R.id.retry_button).setOnClickListener {
            if (isOnline()) {
                firstTimeLaunchTwa()
            }
        }
    }

    private fun isOnline(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    private fun hasTwaLaunchedOnce(): Boolean =
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_LAUNCHED_ONCE, false)

    private fun markTwaLaunchedOnce() {
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit {
            putBoolean(KEY_LAUNCHED_ONCE, true)
        }
    }

    private companion object {
        const val PREFS_NAME = "twa_offline_prefs"
        const val KEY_LAUNCHED_ONCE = "twa_launched_once"
    }
}
