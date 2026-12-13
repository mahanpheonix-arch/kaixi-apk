package com.mahan.kaixi

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

/**
 * Runtime-permission helper for the Kaixi device bridge.
 * Aliases match the @Permission aliases declared on DevicePlugin.
 * Uses ActivityCompat/ContextCompat on the host activity (WryActivity).
 */
object Permissions {
    const val CONTACTS = "contacts"
    const val SMS_READ = "smsRead"
    const val SMS_SEND = "smsSend"
    const val LOCATION = "location"
    const val CAMERA = "camera"
    const val MEDIA = "media"

    /** Android permission strings per alias. */
    fun strings(alias: String): Array<String> = when (alias) {
        CONTACTS -> arrayOf(Manifest.permission.READ_CONTACTS)
        SMS_READ -> arrayOf(Manifest.permission.READ_SMS)
        SMS_SEND -> arrayOf(Manifest.permission.SEND_SMS)
        LOCATION -> arrayOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        )
        CAMERA -> arrayOf(Manifest.permission.CAMERA)
        MEDIA -> if (Build.VERSION.SDK_INT >= 33) {
            arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
        } else {
            arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        else -> emptyArray()
    }

    /** Persian label of each permission, used in messages. */
    fun label(alias: String): String = when (alias) {
        CONTACTS -> "مخاطبین"
        SMS_READ -> "خواندن پیامک"
        SMS_SEND -> "ارسال پیامک"
        LOCATION -> "موقعیت مکانی"
        CAMERA -> "دوربین"
        MEDIA -> "تصاویر"
        else -> alias
    }

    /** Persian message shown when the user denied a permission. */
    fun deniedMessage(alias: String): String =
        "دسترسی «${label(alias)}» داده نشد. برای استفاده از این قابلیت، از تنظیمات گوشی ← برنامه‌ها ← دستیار کیکسی ← مجوزها آن را فعال کنید."

    /** check_perm: true when every permission string of the alias is granted. */
    fun check(activity: Activity, alias: String): Boolean {
        val perms = strings(alias)
        if (perms.isEmpty()) return false
        // Location: coarse alone is enough.
        if (alias == LOCATION) {
            return perms.any {
                ContextCompat.checkSelfPermission(activity, it) == PackageManager.PERMISSION_GRANTED
            }
        }
        return perms.all {
            ContextCompat.checkSelfPermission(activity, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    /** True when Android will show the rationale (user denied once before). */
    fun shouldExplain(activity: Activity, alias: String): Boolean =
        strings(alias).any { ActivityCompat.shouldShowRequestPermissionRationale(activity, it) }

    /**
     * request_perm (fire-and-forget variant). The plugin uses Tauri's
     * requestPermissionForAlias for request + callback; this is kept for
     * callers outside the plugin system.
     */
    fun request(activity: Activity, alias: String, requestCode: Int = 7301) {
        val perms = strings(alias)
        if (perms.isNotEmpty()) ActivityCompat.requestPermissions(activity, perms, requestCode)
    }
}
