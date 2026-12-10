package io.affex.stt

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.appcompat.app.AppCompatActivity
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.Locale

@InvokeArg
class ListenConfig {
    var language: String? = null
    var interimResults = false
}

@InvokeArg
class PlaybackRequest {
    var sequence = 0L
    var text = ""
    var language = ""
}

@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")])
class SttPlugin(private val activity: Activity) : Plugin(activity) {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var engine: TextToSpeech? = null
    private var engineReady = false
    private var playback: Pair<PlaybackRequest, Invoke>? = null
    private var lastSequence = 0L
    private val finishDictation = Runnable { clearRecognition() }

    @Command
    fun isAvailable(invoke: Invoke) {
        invoke.resolve(JSObject().put("available", SpeechRecognizer.isRecognitionAvailable(activity)))
    }

    @Command
    @PermissionCallback
    fun checkPermission(invoke: Invoke) {
        val state = when (getPermissionState("microphone")) {
            PermissionState.GRANTED -> "granted"
            PermissionState.DENIED -> "denied"
            else -> "unknown"
        }
        invoke.resolve(JSObject().put("microphone", state).put("speechRecognition", state))
    }

    @Command
    fun requestPermission(invoke: Invoke) = activity.runOnUiThread {
        if (getPermissionState("microphone") == PermissionState.GRANTED) checkPermission(invoke)
        else requestPermissionForAlias("microphone", invoke, "checkPermission")
    }

    @Command
    fun getSupportedLanguages(invoke: Invoke) {
        val languages = org.json.JSONArray()
        for (locale in Locale.getAvailableLocales().distinctBy { it.toLanguageTag() }) {
            languages.put(JSObject().put("code", locale.toLanguageTag()).put("name", locale.displayName))
        }
        invoke.resolve(JSObject().put("languages", languages))
    }

    @Command
    fun startListening(invoke: Invoke) = activity.runOnUiThread {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            invoke.reject("Autorisation du microphone requise.")
            return@runOnUiThread
        }
        if (!SpeechRecognizer.isRecognitionAvailable(activity) || recognizer != null) {
            invoke.reject("Reconnaissance vocale indisponible ou déjà active.")
            return@runOnUiThread
        }
        try {
            val config = invoke.parseArgs(ListenConfig::class.java)
            endPlayback()
            val current = SpeechRecognizer.createSpeechRecognizer(activity)
            recognizer = current
            current.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = state(current, "listening")
                override fun onBeginningOfSpeech() = Unit
                override fun onRmsChanged(rmsdB: Float) = Unit
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = state(current, "processing")
                override fun onEvent(eventType: Int, params: Bundle?) = Unit
                override fun onPartialResults(results: Bundle?) = report(current, results, false)
                override fun onResults(results: Bundle?) {
                    if (recognizer !== current) return
                    report(current, results, true)
                    clearRecognition()
                }
                override fun onError(error: Int) {
                    if (recognizer !== current) return
                    if (error != SpeechRecognizer.ERROR_NO_MATCH && error != SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                        trigger("error", JSObject().put("message", "La dictée a été interrompue (Android $error)."))
                    }
                    clearRecognition()
                }
            })
            current.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, config.language ?: Locale.getDefault().toLanguageTag())
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, config.interimResults)
            })
            invoke.resolve()
        } catch (_: Exception) {
            clearRecognition()
            invoke.reject("Impossible de démarrer la dictée.")
        }
    }

    @Command
    fun stopListening(invoke: Invoke) = activity.runOnUiThread {
        try {
            if (recognizer != null) {
                main.removeCallbacks(finishDictation)
                main.postDelayed(finishDictation, 4000)
                recognizer?.stopListening()
            }
            invoke.resolve()
        } catch (_: Exception) {
            clearRecognition()
            invoke.reject("Impossible d’arrêter la dictée.")
        }
    }

    private fun state(current: SpeechRecognizer, value: String) {
        if (recognizer === current) trigger("stateChange", JSObject().put("state", value))
    }

    private fun report(current: SpeechRecognizer, results: Bundle?, final: Boolean) {
        if (recognizer !== current) return
        val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: return
        trigger("result", JSObject().put("transcript", text).put("isFinal", final))
    }

    private fun clearRecognition() {
        main.removeCallbacks(finishDictation)
        val previous = recognizer ?: return
        recognizer = null
        previous.destroy()
        trigger("stateChange", JSObject().put("state", "idle"))
    }

    @Command
    fun speakText(invoke: Invoke) = activity.runOnUiThread {
        try {
            val request = invoke.parseArgs(PlaybackRequest::class.java)
            if (request.sequence <= lastSequence) {
                invoke.resolve()
                return@runOnUiThread
            }
            lastSequence = request.sequence
            endPlayback()
            if (recognizer != null) {
                invoke.reject("La dictée est déjà active.")
                return@runOnUiThread
            }
            playback = request to invoke
            if (engine == null) {
                engine = TextToSpeech(activity.applicationContext) { status ->
                    main.post {
                        if (engine == null) return@post
                        engineReady = status == TextToSpeech.SUCCESS
                        if (engineReady) play() else {
                            endPlayback("Le moteur de lecture Android est indisponible.")
                            engine?.shutdown()
                            engine = null
                        }
                    }
                }
            } else if (engineReady) play()
        } catch (_: Exception) {
            if (playback?.second === invoke) endPlayback("Impossible de démarrer la lecture.")
            else invoke.reject("Impossible de démarrer la lecture.")
        }
    }

    private fun play() {
        val (request, _) = playback ?: return
        val tts = engine ?: return
        if (tts.setLanguage(Locale.forLanguageTag(request.language)) < 0) {
            endPlayback("Cette langue n’est pas disponible pour la lecture Android.")
            return
        }
        val sequence = request.sequence
        val id = "$sequence:"
        val chunkSize = TextToSpeech.getMaxSpeechInputLength() / 2
        var remaining = request.text.codePointCount(0, request.text.length)
        var offset = 0
        var index = 0
        val lastIndex = (remaining - 1) / chunkSize
        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) = Unit
            override fun onDone(utteranceId: String?) {
                if (utteranceId == "$id$lastIndex") complete(sequence)
            }
            @Deprecated("Required by Android")
            override fun onError(utteranceId: String?) = complete(sequence, "La lecture Android a échoué.")
        })
        while (offset < request.text.length) {
            val count = minOf(chunkSize, remaining)
            val end = request.text.offsetByCodePoints(offset, count)
            remaining -= count
            val result = tts.speak(request.text.substring(offset, end), TextToSpeech.QUEUE_ADD, null, "$id$index")
            if (result != TextToSpeech.SUCCESS) {
                endPlayback("La lecture Android a échoué.")
                return
            }
            offset = end
            index++
        }
    }

    private fun complete(sequence: Long, error: String? = null) {
        main.post { if (playback?.first?.sequence == sequence) endPlayback(error) }
    }

    private fun endPlayback(error: String? = null) {
        val (_, invoke) = playback ?: return
        playback = null
        engine?.stop()
        if (error == null) invoke.resolve() else invoke.reject(error)
    }

    @Command
    fun stopSpeaking(invoke: Invoke) = activity.runOnUiThread {
        val request = invoke.parseArgs(PlaybackRequest::class.java)
        if (request.sequence > lastSequence) {
            lastSequence = request.sequence
            endPlayback()
        }
        invoke.resolve()
    }

    override fun onStop(activity: AppCompatActivity) {
        clearRecognition()
        endPlayback()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        onStop(activity)
        engine?.shutdown()
        engine = null
        engineReady = false
    }
}
