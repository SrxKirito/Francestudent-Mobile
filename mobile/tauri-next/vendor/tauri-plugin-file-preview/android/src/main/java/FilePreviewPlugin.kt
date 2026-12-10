package org.francestudent.filepreview

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File
import java.util.Locale
import kotlin.concurrent.thread

@InvokeArg
class FileRequest { var path: String = "" }

@TauriPlugin
class FilePreviewPlugin(private val activity: Activity) : Plugin(activity) {
    private var activeExport: Invoke? = null
    private val exported = LinkedHashMap<Uri, String>()

    private fun source(invoke: Invoke): File {
        val root = File(activity.cacheDir, "frst-exports").canonicalFile
        val file = File(invoke.parseArgs(FileRequest::class.java).path).canonicalFile
        require(file.parentFile?.parentFile == root && file.isFile)
        return file
    }

    private fun mime(file: File): String = MimeTypeMap.getSingleton()
        .getMimeTypeFromExtension(file.extension.lowercase(Locale.ROOT)) ?: "application/octet-stream"

    @Command
    fun exportFile(invoke: Invoke) = activity.runOnUiThread {
        if (activeExport != null) {
            invoke.reject("Un export est déjà en cours.")
            return@runOnUiThread
        }
        try {
            val file = source(invoke)
            activeExport = invoke
            startActivityForResult(invoke, Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = mime(file)
                putExtra(Intent.EXTRA_TITLE, file.name)
            }, "exportResult")
        } catch (_: Exception) {
            activeExport = null
            invoke.reject("Impossible d’ouvrir le sélecteur d’enregistrement.")
        }
    }

    @ActivityCallback
    fun exportResult(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri?.scheme != "content") {
            activeExport = null
            invoke.reject("Enregistrement annulé.")
            return
        }
        thread(name = "frst-export") {
            try {
                val file = source(invoke)
                val contentType = mime(file)
                file.inputStream().use { input ->
                    val output = activity.contentResolver.openOutputStream(uri, "wt")
                        ?: error("Destination indisponible")
                    output.use { input.copyTo(it) }
                }
                activity.runOnUiThread {
                    activeExport = null
                    exported[uri] = contentType
                    if (exported.size > 16) exported.remove(exported.keys.first())
                    invoke.resolveObject(uri.toString())
                }
            } catch (_: Exception) {
                activity.runOnUiThread {
                    activeExport = null
                    invoke.reject("Impossible d’écrire le fichier sélectionné.")
                }
            }
        }
    }

    @Command
    fun open(invoke: Invoke) = activity.runOnUiThread {
        try {
            val uri = Uri.parse(invoke.parseArgs(FileRequest::class.java).path)
            val contentType = exported[uri] ?: error("Fichier non exporté")
            activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, contentType)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
            invoke.resolve()
        } catch (_: Exception) {
            invoke.reject("Aucune application ne peut ouvrir ce fichier.")
        }
    }
}
