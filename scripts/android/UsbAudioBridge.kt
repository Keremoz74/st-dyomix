package __PKG__

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbManager
import android.os.Build
import android.util.Base64
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * USB side of the app's own USB Audio Class driver (the streaming runs in Rust, src-tauri/src/usbcore.rs).
 * Android's audio system gives apps two channels at most; to get every channel of a digital mixer the app
 * asks for permission to the device, opens it, claims its audio interfaces (detaching the kernel driver)
 * and hands the file descriptor + raw descriptors to the web view (window.OzmixUsb).
 */
class UsbAudioBridge(private val act: MainActivity) {
  private val mgr = act.getSystemService(Context.USB_SERVICE) as UsbManager
  private var conn: UsbDeviceConnection? = null
  private var dev: UsbDevice? = null
  @Volatile private var state = "idle"
  private val permAction = act.packageName + ".USB_PERMISSION"

  private val events = ArrayList<String>()
  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
      @Suppress("DEPRECATION") val ed: UsbDevice? = i.getParcelableExtra(UsbManager.EXTRA_DEVICE)
      synchronized(events) {
        events.add(java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date()) + " " + (i.action ?: "").substringAfterLast('.') + " " + (ed?.let { "${it.manufacturerName ?: ""} ${it.productName ?: ""} ${it.deviceName}" } ?: ""))
        if (events.size > 30) events.removeAt(0)
      }
      when (i.action) {
        permAction -> {
          val d = dev
          if (d != null && (i.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false) || mgr.hasPermission(d))) doOpen(d) else state = "denied"
        }
        UsbManager.ACTION_USB_DEVICE_DETACHED -> {
          @Suppress("DEPRECATION") val d: UsbDevice? = i.getParcelableExtra(UsbManager.EXTRA_DEVICE)
          if (d != null && d.deviceName == dev?.deviceName) { closeConn(); state = "detached" }
        }
        UsbManager.ACTION_USB_DEVICE_ATTACHED -> {}
      }
      act.notifyJs()
    }
  }

  init {
    val f = IntentFilter()
    f.addAction(permAction)
    f.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
    f.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
    ContextCompat.registerReceiver(act, receiver, f, ContextCompat.RECEIVER_EXPORTED)
  }

  private fun isAudio(d: UsbDevice): Boolean {
    for (k in 0 until d.interfaceCount) if (d.getInterface(k).interfaceClass == UsbConstants.USB_CLASS_AUDIO) return true
    return false
  }

  /** Attached USB devices that have audio interfaces (JSON array). */
  @JavascriptInterface
  fun devices(): String {
    val arr = JSONArray()
    for (d in mgr.deviceList.values) {
      if (!isAudio(d)) continue
      val o = JSONObject()
      o.put("name", d.deviceName)
      o.put("product", d.productName ?: "USB audio")
      o.put("maker", d.manufacturerName ?: "")
      o.put("vid", d.vendorId)
      o.put("pid", d.productId)
      arr.put(o)
    }
    return arr.toString()
  }

  /** Diagnostics: every USB device Android sees (any class), with its interface classes and endpoints. */
  @JavascriptInterface
  fun allDevices(): String {
    val arr = JSONArray()
    for (d in mgr.deviceList.values) {
      val o = JSONObject()
      o.put("name", d.deviceName)
      o.put("product", d.productName ?: "")
      o.put("maker", d.manufacturerName ?: "")
      o.put("vid", d.vendorId)
      o.put("pid", d.productId)
      o.put("cls", d.deviceClass)
      o.put("audio", isAudio(d))
      o.put("perm", mgr.hasPermission(d))
      val ifs = JSONArray()
      for (k in 0 until d.interfaceCount) {
        val f = d.getInterface(k)
        ifs.put("${f.id}/${f.alternateSetting}: class ${f.interfaceClass}.${f.interfaceSubclass} ep ${f.endpointCount}")
      }
      o.put("ifaces", ifs)
      arr.put(o)
    }
    return arr.toString()
  }

  /** Diagnostics: does this tablet support USB host mode at all. */
  @JavascriptInterface
  fun host(): String {
    val o = JSONObject()
    o.put("usbHost", act.packageManager.hasSystemFeature("android.hardware.usb.host"))
    o.put("sdk", Build.VERSION.SDK_INT)
    o.put("model", Build.MANUFACTURER + " " + Build.MODEL)
    o.put("count", mgr.deviceList.size)
    // what Android's audio system sees (this works even when the USB list is empty)
    val am = act.getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager
    val aud = JSONArray()
    for (d in am.getDevices(android.media.AudioManager.GET_DEVICES_ALL)) {
      val t = d.type
      if (t == android.media.AudioDeviceInfo.TYPE_BUILTIN_EARPIECE || t == android.media.AudioDeviceInfo.TYPE_TELEPHONY) continue
      aud.put("${if (d.isSource) "IN " else "OUT"} type $t ${d.productName} ch ${d.channelCounts.joinToString(",")} idx ${d.channelIndexMasks.joinToString(",") { Integer.toBinaryString(it).length.toString() }} sr ${d.sampleRates.joinToString(",")}")
    }
    o.put("audio", aud)
    synchronized(events) { o.put("events", JSONArray(events)) }
    val bus = JSONArray()
    try { java.io.File("/dev/bus/usb").walk().maxDepth(2).forEach { if (it.isFile) bus.put(it.path) } } catch (e: Exception) { bus.put("error: " + e.message) }
    o.put("bus", bus)
    return o.toString()
  }

  /** Opens a device (asks the user for permission the first time). Returns the state. */
  @JavascriptInterface
  fun open(name: String): String {
    val d = mgr.deviceList[name] ?: mgr.deviceList.values.firstOrNull { isAudio(it) } ?: return "none"
    dev = d
    if (mgr.hasPermission(d)) {
      doOpen(d)
    } else {
      state = "asking"
      val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      val pi = PendingIntent.getBroadcast(act, 0, Intent(permAction).setPackage(act.packageName), flags)
      act.runOnUiThread { mgr.requestPermission(d, pi) }
    }
    return state
  }

  private fun doOpen(d: UsbDevice) {
    try {
      closeConn()
      val c = mgr.openDevice(d)
      if (c == null) { state = "error: Android could not open the device"; return }
      val claimed = HashSet<Int>()
      var ok = true
      for (k in 0 until d.interfaceCount) {
        val f = d.getInterface(k)
        if (f.interfaceClass == UsbConstants.USB_CLASS_AUDIO && claimed.add(f.id)) ok = c.claimInterface(f, true) && ok
      }
      conn = c
      state = if (ok) "open" else "open-partial"
    } catch (e: Exception) {
      state = "error: " + e.message
    }
  }

  /** State, file descriptor and raw descriptors of the open device (JSON). */
  @JavascriptInterface
  fun status(): String {
    val o = JSONObject()
    o.put("state", state)
    o.put("cache", act.cacheDir.absolutePath)
    o.put("sdk", Build.VERSION.SDK_INT)
    o.put("model", Build.MANUFACTURER + " " + Build.MODEL)
    val c = conn
    val d = dev
    if (c != null && d != null && state.startsWith("open")) {
      o.put("fd", c.fileDescriptor)
      o.put("desc", Base64.encodeToString(c.rawDescriptors, Base64.NO_WRAP))
      o.put("product", d.productName ?: "USB audio")
      o.put("maker", d.manufacturerName ?: "")
      o.put("name", d.deviceName)
    }
    return o.toString()
  }

  @JavascriptInterface
  fun close() { closeConn(); state = "idle" }

  private fun closeConn() {
    try { conn?.close() } catch (_: Exception) {}
    conn = null
  }
}
