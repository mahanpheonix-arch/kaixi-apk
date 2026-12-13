package com.mahan.kaixi

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.telephony.SmsManager
import android.util.Base64
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native bridge for "دستیار کیکسی".
 * Registered from Rust (lib.rs -> register_android_plugin("com.mahan.kaixi", "DevicePlugin"))
 * and called with run_mobile_plugin(<command>, args).
 */
@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.READ_CONTACTS], alias = "contacts"),
        Permission(strings = [Manifest.permission.READ_SMS], alias = "smsRead"),
        Permission(strings = [Manifest.permission.SEND_SMS], alias = "smsSend"),
        Permission(
            strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
            alias = "location"
        ),
        Permission(strings = [Manifest.permission.CAMERA], alias = "camera")
    ]
)
class DevicePlugin(private val activity: Activity) : Plugin(activity) {

    companion object {
        const val MAX_BYTES = 5L * 1024 * 1024
        const val MAX_FILES = 3
    }

    private val main = Handler(Looper.getMainLooper())
    private var pendingCaptureUri: Uri? = null

    private fun bg(invoke: Invoke, block: () -> Unit) {
        Thread {
            try {
                block()
            } catch (e: Exception) {
                invoke.reject(e.message ?: "خطای ناشناخته")
            }
        }.start()
    }

    /** Ask for the alias' permission if needed; returns true when already granted. */
    private fun ensure(invoke: Invoke, alias: String, callback: String): Boolean {
        if (Permissions.check(activity, alias)) return true
        requestPermissionForAlias(alias, invoke, callback)
        return false
    }

    /* ------------------------------------------------ permissions */

    @Command
    fun checkPerm(invoke: Invoke) {
        val alias = invoke.getArgs().optString("alias", "")
        val ret = JSObject()
        ret.put("alias", alias)
        ret.put("granted", Permissions.check(activity, alias))
        ret.put("label", Permissions.label(alias))
        invoke.resolve(ret)
    }

    @Command
    fun requestPerm(invoke: Invoke) {
        val alias = invoke.getArgs().optString("alias", "")
        val requestable = setOf(
            Permissions.CONTACTS, Permissions.SMS_READ, Permissions.SMS_SEND,
            Permissions.LOCATION, Permissions.CAMERA
        )
        if (!requestable.contains(alias)) {
            invoke.reject("مجوز ناشناخته: $alias")
            return
        }
        if (Permissions.check(activity, alias)) {
            val ret = JSObject()
            ret.put("alias", alias)
            ret.put("granted", true)
            invoke.resolve(ret)
            return
        }
        requestPermissionForAlias(alias, invoke, "requestPermResult")
    }

    @PermissionCallback
    private fun requestPermResult(invoke: Invoke) {
        val alias = invoke.getArgs().optString("alias", "")
        val granted = Permissions.check(activity, alias)
        if (!granted) {
            invoke.reject(Permissions.deniedMessage(alias))
            return
        }
        val ret = JSObject()
        ret.put("alias", alias)
        ret.put("granted", true)
        invoke.resolve(ret)
    }

    /* ------------------------------------------------ contacts */

    @Command
    fun contacts(invoke: Invoke) {
        if (!ensure(invoke, Permissions.CONTACTS, "contactsPerm")) return
        doContacts(invoke)
    }

    @PermissionCallback
    private fun contactsPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.CONTACTS)) doContacts(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.CONTACTS))
    }

    private fun doContacts(invoke: Invoke) = bg(invoke) {
        val args = invoke.getArgs()
        val query = args.optString("query", "").trim()
        val limit = args.optInt("limit", 50).coerceIn(1, 200)
        val uri = ContactsContract.CommonDataKinds.Phone.CONTENT_URI
        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER
        )
        val selection = if (query.isNotEmpty()) "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?" else null
        val selArgs = if (query.isNotEmpty()) arrayOf("%$query%") else null
        val map = LinkedHashMap<String, MutableList<String>>()
        activity.contentResolver.query(
            uri, projection, selection, selArgs,
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC"
        )?.use { c ->
            val iName = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
            val iNum = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
            while (c.moveToNext()) {
                val name = if (iName >= 0) c.getString(iName) ?: "" else ""
                val num = if (iNum >= 0) c.getString(iNum) ?: "" else ""
                if (name.isEmpty()) continue
                val list = map.getOrPut(name) { mutableListOf() }
                val clean = num.replace(" ", "").replace("-", "")
                if (clean.isNotEmpty() && !list.contains(clean)) list.add(clean)
                if (map.size >= limit && !map.containsKey(name)) break
            }
        }
        val arr = JSArray()
        for ((name, phones) in map.entries.take(limit)) {
            val o = JSObject()
            o.put("name", name)
            val p = JSArray()
            phones.forEach { p.put(it) }
            o.put("phones", p)
            arr.put(o)
        }
        val ret = JSObject()
        ret.put("contacts", arr)
        invoke.resolve(ret)
    }

    /* ------------------------------------------------ SMS */

    @Command
    fun smsRead(invoke: Invoke) {
        if (!ensure(invoke, Permissions.SMS_READ, "smsReadPerm")) return
        doSmsRead(invoke)
    }

    @PermissionCallback
    private fun smsReadPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.SMS_READ)) doSmsRead(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.SMS_READ))
    }

    private fun doSmsRead(invoke: Invoke) = bg(invoke) {
        val limit = invoke.getArgs().optInt("limit", 10).coerceIn(1, 100)
        val arr = JSArray()
        activity.contentResolver.query(
            Uri.parse("content://sms/inbox"),
            arrayOf("address", "body", "date"),
            null, null, "date DESC"
        )?.use { c ->
            val iFrom = c.getColumnIndex("address")
            val iBody = c.getColumnIndex("body")
            val iDate = c.getColumnIndex("date")
            var n = 0
            while (c.moveToNext() && n < limit) {
                val o = JSObject()
                o.put("from", if (iFrom >= 0) c.getString(iFrom) ?: "" else "")
                o.put("body", if (iBody >= 0) c.getString(iBody) ?: "" else "")
                o.put("date", if (iDate >= 0) c.getLong(iDate) else 0L)
                arr.put(o)
                n++
            }
        }
        val ret = JSObject()
        ret.put("items", arr)
        invoke.resolve(ret)
    }

    /** Must only be called after explicit user confirmation in the UI. */
    @Command
    fun smsSend(invoke: Invoke) {
        if (!ensure(invoke, Permissions.SMS_SEND, "smsSendPerm")) return
        doSmsSend(invoke)
    }

    @PermissionCallback
    private fun smsSendPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.SMS_SEND)) doSmsSend(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.SMS_SEND))
    }

    @Suppress("DEPRECATION")
    private fun doSmsSend(invoke: Invoke) = bg(invoke) {
        val args = invoke.getArgs()
        val to = args.optString("to", "").trim()
        val body = args.optString("body", "")
        if (to.isEmpty() || body.isEmpty()) {
            invoke.reject("شماره و متن پیامک لازم است")
            return@bg
        }
        val sms: SmsManager = if (Build.VERSION.SDK_INT >= 31) {
            activity.getSystemService(SmsManager::class.java)
        } else {
            SmsManager.getDefault()
        }
        val parts = sms.divideMessage(body)
        sms.sendMultipartTextMessage(to, null, parts, null, null)
        val ret = JSObject()
        ret.put("sent", true)
        ret.put("to", to)
        ret.put("parts", parts.size)
        invoke.resolve(ret)
    }

    /* ------------------------------------------------ location */

    @Command
    fun location(invoke: Invoke) {
        if (!ensure(invoke, Permissions.LOCATION, "locationPerm")) return
        doLocation(invoke)
    }

    @PermissionCallback
    private fun locationPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.LOCATION)) doLocation(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.LOCATION))
    }

    private fun locJson(l: Location): JSObject {
        val o = JSObject()
        o.put("lat", l.latitude)
        o.put("lon", l.longitude)
        o.put("acc", l.accuracy.toDouble())
        o.put("time", l.time)
        o.put("provider", l.provider ?: "")
        return o
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun doLocation(invoke: Invoke) {
        val lm = activity.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)
            .filter { runCatching { lm.isProviderEnabled(it) }.getOrDefault(false) }
        if (providers.isEmpty()) {
            invoke.reject("موقعیت‌یابی گوشی خاموش است؛ آن را از تنظیمات روشن کنید.")
            return
        }
        var best: Location? = null
        for (p in providers) {
            val l = runCatching { lm.getLastKnownLocation(p) }.getOrNull() ?: continue
            if (best == null || l.time > best!!.time) best = l
        }
        val fresh = best != null && System.currentTimeMillis() - best!!.time < 2 * 60 * 1000
        if (fresh) {
            invoke.resolve(locJson(best!!))
            return
        }
        val done = AtomicBoolean(false)
        val provider = if (providers.contains(LocationManager.NETWORK_PROVIDER)) LocationManager.NETWORK_PROVIDER else providers.first()
        val fallback = best
        main.post {
            try {
                if (Build.VERSION.SDK_INT >= 30) {
                    lm.getCurrentLocation(provider, null, activity.mainExecutor) { l ->
                        if (done.compareAndSet(false, true)) {
                            when {
                                l != null -> invoke.resolve(locJson(l))
                                fallback != null -> invoke.resolve(locJson(fallback))
                                else -> invoke.reject("موقعیت پیدا نشد؛ کمی بعد دوباره تلاش کنید.")
                            }
                        }
                    }
                } else {
                    val listener = object : LocationListener {
                        override fun onLocationChanged(l: Location) {
                            if (done.compareAndSet(false, true)) invoke.resolve(locJson(l))
                            lm.removeUpdates(this)
                        }
                        override fun onStatusChanged(p: String?, s: Int, e: Bundle?) {}
                        override fun onProviderEnabled(p: String) {}
                        override fun onProviderDisabled(p: String) {}
                    }
                    lm.requestSingleUpdate(provider, listener, Looper.getMainLooper())
                    main.postDelayed({ lm.removeUpdates(listener) }, 21000)
                }
            } catch (e: Exception) {
                if (done.compareAndSet(false, true)) invoke.reject(e.message ?: "خطای موقعیت")
            }
        }
        main.postDelayed({
            if (done.compareAndSet(false, true)) {
                if (fallback != null) invoke.resolve(locJson(fallback))
                else invoke.reject("زمان یافتن موقعیت تمام شد؛ در فضای باز دوباره تلاش کنید.")
            }
        }, 20000)
    }

    /* ------------------------------------------------ device info */

    @Command
    fun deviceInfo(invoke: Invoke) {
        val ret = JSObject()
        ret.put("brand", Build.BRAND ?: "")
        ret.put("manufacturer", Build.MANUFACTURER ?: "")
        ret.put("model", Build.MODEL ?: "")
        ret.put("android", Build.VERSION.RELEASE ?: "")
        ret.put("sdk", Build.VERSION.SDK_INT)
        val bi = activity.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        var pct = -1
        var plugged = false
        if (bi != null) {
            val level = bi.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = bi.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            if (level >= 0 && scale > 0) pct = (level * 100) / scale
            plugged = bi.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
        }
        if (pct < 0) {
            val bm = activity.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
            pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        }
        ret.put("battery", pct)
        ret.put("plugged", plugged)
        invoke.resolve(ret)
    }

    /* ------------------------------------------------ clipboard */

    @Command
    fun clipboardRead(invoke: Invoke) {
        main.post {
            try {
                val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                val clip = cm.primaryClip
                val text = if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(activity)?.toString() ?: "" else ""
                val ret = JSObject()
                ret.put("text", text)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "خطای کلیپ‌بورد")
            }
        }
    }

    @Command
    fun clipboardWrite(invoke: Invoke) {
        val text = invoke.getArgs().optString("text", "")
        main.post {
            try {
                val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("kaixi", text))
                val ret = JSObject()
                ret.put("ok", true)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "خطای کلیپ‌بورد")
            }
        }
    }

    /* ------------------------------------------------ file picker */

    @Command
    fun pickFiles(invoke: Invoke) {
        val args = invoke.getArgs()
        val multiple = args.optBoolean("multiple", true)
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
            putExtra(
                Intent.EXTRA_MIME_TYPES,
                arrayOf("text/*", "image/*", "application/pdf", "application/json", "text/csv", "text/html")
            )
        }
        startActivityForResult(invoke, intent, "pickFilesResult")
    }

    @ActivityCallback
    private fun pickFilesResult(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            invoke.reject("انتخاب فایل لغو شد")
            return
        }
        val data = result.data!!
        val uris = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
        } else {
            data.data?.let { uris.add(it) }
        }
        if (uris.isEmpty()) {
            invoke.reject("فایلی انتخاب نشد")
            return
        }
        if (uris.size > MAX_FILES) {
            invoke.reject("حداکثر $MAX_FILES فایل قابل انتخاب است")
            return
        }
        bg(invoke) {
            val arr = JSArray()
            for (u in uris) arr.put(readUri(u))
            val ret = JSObject()
            ret.put("files", arr)
            invoke.resolve(ret)
        }
    }

    private fun readUri(u: Uri): JSObject {
        var name = u.lastPathSegment ?: "file"
        var size = -1L
        activity.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val iN = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val iS = c.getColumnIndex(OpenableColumns.SIZE)
                if (iN >= 0) name = c.getString(iN) ?: name
                if (iS >= 0 && !c.isNull(iS)) size = c.getLong(iS)
            }
        }
        if (size > MAX_BYTES) throw IllegalStateException("فایل «$name» بیشتر از ۵ مگابایت است")
        val bytes = activity.contentResolver.openInputStream(u)?.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                total += n
                if (total > MAX_BYTES) throw IllegalStateException("فایل «$name» بیشتر از ۵ مگابایت است")
                out.write(buf, 0, n)
            }
            out.toByteArray()
        } ?: throw IllegalStateException("خواندن «$name» ممکن نشد")
        val o = JSObject()
        o.put("name", name)
        o.put("mime", activity.contentResolver.getType(u) ?: "application/octet-stream")
        o.put("size", bytes.size)
        o.put("uri", u.toString())
        o.put("content_b64", Base64.encodeToString(bytes, Base64.NO_WRAP))
        return o
    }

    /* ------------------------------------------------ camera */

    @Command
    fun cameraCapture(invoke: Invoke) {
        if (!ensure(invoke, Permissions.CAMERA, "cameraPerm")) return
        doCamera(invoke)
    }

    @PermissionCallback
    private fun cameraPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.CAMERA)) doCamera(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.CAMERA))
    }

    private fun doCamera(invoke: Invoke) {
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
        pendingCaptureUri = null
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, "kaixi_${System.currentTimeMillis()}.jpg")
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Kaixi")
            }
            val uri = activity.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            if (uri != null) {
                pendingCaptureUri = uri
                intent.putExtra(MediaStore.EXTRA_OUTPUT, uri)
                intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        }
        startActivityForResult(invoke, intent, "cameraResult")
    }

    @ActivityCallback
    @Suppress("DEPRECATION")
    private fun cameraResult(invoke: Invoke, result: ActivityResult) {
        val uri = pendingCaptureUri
        pendingCaptureUri = null
        if (result.resultCode != Activity.RESULT_OK) {
            if (uri != null) runCatching { activity.contentResolver.delete(uri, null, null) }
            invoke.reject("عکس گرفته نشد")
            return
        }
        bg(invoke) {
            if (uri != null) {
                val o = readUri(uri)
                o.put("path", uri.toString())
                invoke.resolve(o)
            } else {
                // API < 29: only a thumbnail bitmap is returned.
                val bmp = result.data?.extras?.get("data") as? Bitmap
                    ?: throw IllegalStateException("تصویری دریافت نشد")
                val out = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.JPEG, 90, out)
                val bytes = out.toByteArray()
                val o = JSObject()
                o.put("name", "kaixi_${System.currentTimeMillis()}.jpg")
                o.put("mime", "image/jpeg")
                o.put("size", bytes.size)
                o.put("path", "")
                o.put("content_b64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                invoke.resolve(o)
            }
        }
    }

    /* ------------------------------------------------ share */

    @Command
    fun shareFile(invoke: Invoke) {
        val args = invoke.getArgs()
        val name = args.optString("name", "file.txt")
        val mime = args.optString("mime", "text/plain")
        val text = if (args.has("text")) args.optString("text", "") else null
        val b64 = if (args.has("content_b64")) args.optString("content_b64", "") else null
        bg(invoke) {
            val bytes: ByteArray = when {
                b64 != null && b64.isNotEmpty() -> Base64.decode(b64, Base64.DEFAULT)
                text != null -> text.toByteArray(Charsets.UTF_8)
                else -> throw IllegalStateException("محتوایی برای اشتراک نیست")
            }
            val send = Intent(Intent.ACTION_SEND)
            if (Build.VERSION.SDK_INT >= 29) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, name)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Kaixi")
                }
                val uri = activity.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("ساخت فایل اشتراک ممکن نشد")
                activity.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                send.type = mime
                send.putExtra(Intent.EXTRA_STREAM, uri)
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } else {
                if (!mime.startsWith("text/") && text == null) {
                    throw IllegalStateException("اشتراک فایل باینری روی این نسخهٔ اندروید پشتیبانی نمی‌شود")
                }
                send.type = "text/plain"
                send.putExtra(Intent.EXTRA_SUBJECT, name)
                send.putExtra(Intent.EXTRA_TEXT, String(bytes, Charsets.UTF_8))
            }
            main.post {
                try {
                    activity.startActivity(Intent.createChooser(send, "اشتراک «$name»"))
                    val ret = JSObject()
                    ret.put("shared", true)
                    invoke.resolve(ret)
                } catch (e: Exception) {
                    invoke.reject(e.message ?: "اشتراک ممکن نشد")
                }
            }
        }
    }
}
