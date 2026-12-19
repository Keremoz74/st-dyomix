package __PKG__

import android.content.Intent
import android.hardware.usb.UsbManager
import android.os.Bundle
import android.webkit.WebView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private var web: WebView? = null
  private var usb: UsbAudioBridge? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    immersive()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // The app lays itself out for the screen: ignore the system font size (it made the bars overflow).
    webView.settings.textZoom = 100
    web = webView
    // USB audio driver bridge: lets the DAW open digital mixers / audio interfaces with all their channels
    val b = UsbAudioBridge(this)
    usb = b
    webView.addJavascriptInterface(b, "OzmixUsb")
    // the bridge only appears in pages loaded after it was added
    if (webView.url != null && webView.url != "about:blank") webView.reload()
  }

  /** Tells the web view that something changed on the USB side (device plugged in, permission answered, unplugged). */
  fun notifyJs() {
    runOnUiThread { web?.evaluateJavascript("window.__ozmixUsb && window.__ozmixUsb()", null) }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (intent.action == UsbManager.ACTION_USB_DEVICE_ATTACHED) notifyJs()
  }

  override fun onResume() {
    super.onResume()
    immersive()
    if (intent?.action == UsbManager.ACTION_USB_DEVICE_ATTACHED) notifyJs()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) immersive()
  }

  // Full screen (sticky immersive): taps and drags at the top of the app don't pull down the notification shade.
  private fun immersive() {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    val c = WindowInsetsControllerCompat(window, window.decorView)
    c.hide(WindowInsetsCompat.Type.systemBars())
    c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
  }
}
