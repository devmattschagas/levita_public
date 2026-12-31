package br.levita.app

import android.app.Presentation
import android.content.Context
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.Display
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

// O controlador continua na Activity do Tauri. Cada saída tem um WebView
// somente de leitura, sem IPC nativo, na mesma origem do BroadcastChannel.
//
// Sem uma janela própria, o Android espelha o tablet no projetor (painel do
// operador, teclado, tela inicial). Por isso cada projetor ligado recebe uma
// "cortina" preta assim que aparece; projetar só troca o conteúdo dela.
abstract class LevitaActivity : TauriActivity() {
    companion object {
        private val EVENT_NAME_REGEX = Regex("^[A-Za-z0-9_]+$")
        private const val ORIGIN = "https://levita.localhost"
        private const val PROJECTION_PATH = "/ui/projection.html"
        private const val MAX_PATH_LENGTH = 2048
        private const val OPEN_TIMEOUT_SECONDS = 5L
        private const val CURTAIN_HTML = "<html><body style=\"margin:0;background:#000\"></body></html>"
    }

    private class Saida(val presentation: Presentation, val view: WebView) {
        @Volatile
        var destroyed: Boolean = false

        fun destruirView() {
            if (destroyed) return
            destroyed = true
            view.stopLoading()
            (view.parent as? ViewGroup)?.removeView(view)
            view.destroy()
        }
    }

    private val outputs = mutableMapOf<Int, Saida>()
    private val manager by lazy { getSystemService(Context.DISPLAY_SERVICE) as DisplayManager }
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
    private fun displays(): Array<Display> = manager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
    private var controller: RustWebView? = null
    private var listenerRegistered = false
    @Volatile
    private var activityDestroyed = false

    private val listener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(id: Int) {
            val screen = displays().find { it.displayId == id } ?: return
            if (cobrir(screen) != null) avisar("levitaDisplayAdded", id)
        }

        // A Presentation de uma tela removida se fecha sozinha (ver cobrir()).
        override fun onDisplayRemoved(id: Int) {}

        override fun onDisplayChanged(id: Int) {}
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        val rust = webView as RustWebView
        controller = rust
        rust.addJavascriptInterface(Screens(), "LevitaDisplays")
        // O WebView vai de ponta a ponta: sem isto, relógio e barra de tarefas
        // cobrem botões e slides. As margens seguem apenas barras e recortes,
        // deixando o teclado sobrepor o layout sem empurrá-lo para cima.
        ViewCompat.setOnApplyWindowInsetsListener(rust) { v, insets ->
            val barras = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            (v.layoutParams as? ViewGroup.MarginLayoutParams)?.let { lp ->
                if (lp.leftMargin != barras.left || lp.topMargin != barras.top ||
                    lp.rightMargin != barras.right || lp.bottomMargin != barras.bottom
                ) {
                    lp.setMargins(barras.left, barras.top, barras.right, barras.bottom)
                    v.layoutParams = lp
                }
            }
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rust)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (activityDestroyed) return
                rust.evaluateJavascript("window.LevitaMotor?.janelas?.back?.() === true") { handled ->
                    if (!activityDestroyed && handled != "true") moveTaskToBack(true)
                }
            }
        })
        if (!listenerRegistered) {
            manager.registerDisplayListener(listener, mainHandler)
            listenerRegistered = true
        }
        displays().forEach { cobrir(it) }
    }

    override fun onResume() {
        super.onResume()
        if (controller != null && !activityDestroyed) displays().forEach { cobrir(it) }
    }

    private fun avisar(evento: String, id: Int) {
        if (activityDestroyed || !EVENT_NAME_REGEX.matches(evento)) return
        controller?.evaluateJavascript("window.dispatchEvent(new CustomEvent('$evento',{detail:$id}))", null)
    }

    private fun cortina(view: WebView) {
        view.stopLoading()
        view.clearHistory()
        view.loadDataWithBaseURL(null, CURTAIN_HTML, "text/html", "utf-8", null)
    }

    // Mostra (ou devolve) a saída de uma tela. Precisa rodar na thread da interface.
    private fun cobrir(screen: Display): Saida? {
        outputs[screen.displayId]?.let { return it }
        if (isFinishing || isDestroyed || activityDestroyed) return null
        val rust = controller ?: return null
        val output = Presentation(this, screen)
        val view = WebView(output.context)
        view.setBackgroundColor(android.graphics.Color.BLACK)
        view.isVerticalScrollBarEnabled = false
        view.isHorizontalScrollBarEnabled = false
        view.overScrollMode = View.OVER_SCROLL_NEVER
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(v: WebView, req: WebResourceRequest): WebResourceResponse {
                if (!activityDestroyed && req.url.scheme == "https" && req.url.authority == "levita.localhost" && req.method == "GET") {
                    Rust.handleRequest(rust.id, req, true)?.let { return it }
                }
                return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), null)
            }
        }
        output.setContentView(view)
        output.window?.addFlags(
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        )
        val saida = Saida(output, view)
        // Fecha quando a tela é desconectada (a Presentation se cancela sozinha).
        output.setOnDismissListener {
            if (outputs[screen.displayId] === saida) {
                outputs.remove(screen.displayId)
                avisar("levitaDisplayClosed", screen.displayId)
            }
            saida.destruirView()
        }
        try {
            output.show()
        } catch (_: WindowManager.InvalidDisplayException) {
            saida.destruirView()
            return null
        }
        outputs[screen.displayId] = saida
        cortina(view)
        return saida
    }

    inner class Screens {
        @JavascriptInterface
        fun list(): String {
            val result = JSONArray()
            val metrics = DisplayMetrics()
            for (screen in displays()) {
                screen.getRealMetrics(metrics)
                result.put(JSONObject().put("id", "android-" + screen.displayId)
                    .put("name", screen.name).put("primary", false)
                    .put("width", metrics.widthPixels).put("height", metrics.heightPixels)
                    .put("scaleFactor", metrics.density.toDouble()).put("x", 0).put("y", 0))
            }
            return result.toString()
        }

        @JavascriptInterface
        fun open(id: Int, path: String): Boolean {
            if (path.length > MAX_PATH_LENGTH || path.contains('\r') || path.contains('\n')) return false
            if (path.substringBefore('?') != PROJECTION_PATH) return false
            if (activityDestroyed) return false
            val task = FutureTask<Boolean> {
                if (activityDestroyed) return@FutureTask false
                val screen = displays().find { it.displayId == id } ?: return@FutureTask false
                val saida = cobrir(screen) ?: return@FutureTask false
                saida.view.loadUrl(ORIGIN + path)
                true
            }
            if (Looper.myLooper() == Looper.getMainLooper()) {
                task.run()
            } else {
                mainHandler.post(task)
            }
            return try {
                task.get(OPEN_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            } catch (_: Exception) {
                task.cancel(false)
                false
            }
        }

        // Parar a projeção volta à cortina preta; o projetor não espelha o tablet.
        @JavascriptInterface
        fun close(id: Int) {
            mainHandler.post { if (!activityDestroyed) outputs[id]?.let { cortina(it.view) } }
        }
    }

    override fun onDestroy() {
        activityDestroyed = true
        if (listenerRegistered) {
            manager.unregisterDisplayListener(listener)
            listenerRegistered = false
        }
        val previous = outputs.values.toList()
        outputs.clear()
        previous.forEach {
            runCatching { it.presentation.dismiss() }
            it.destruirView()
        }
        controller = null
        super.onDestroy()
    }
}
