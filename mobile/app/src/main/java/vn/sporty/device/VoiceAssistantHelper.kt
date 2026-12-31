package vn.sporty.device

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import androidx.core.content.ContextCompat
import java.util.Locale
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class VoiceUiState(
    val isListening: Boolean = false,
    val partialText: String = "",
    val rmsLevel: Float = 0f,
    val errorMessage: String? = null,
    val isSpeaking: Boolean = false,
)

class VoiceAssistantHelper(private val context: Context) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false

    private val _state = MutableStateFlow(VoiceUiState())
    val state: StateFlow<VoiceUiState> = _state.asStateFlow()

    fun hasRecordAudioPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun isRecognitionAvailable(): Boolean = SpeechRecognizer.isRecognitionAvailable(context)

    fun startListening(onFinalResult: (String) -> Unit) {
        mainHandler.post {
            if (!hasRecordAudioPermission()) {
                _state.value = _state.value.copy(
                    isListening = false,
                    errorMessage = "Cần cấp quyền Micro để nhập liệu bằng giọng nói tiếng Việt.",
                )
                return@post
            }
            if (!isRecognitionAvailable()) {
                _state.value = _state.value.copy(
                    isListening = false,
                    errorMessage = "Thiết bị chưa bật dịch vụ nhận diện giọng nói Google.",
                )
                return@post
            }

            stopSpeaking()
            recognizer?.destroy()
            val instance = runCatching { SpeechRecognizer.createSpeechRecognizer(context) }.getOrNull()
            if (instance == null) {
                _state.value = _state.value.copy(
                    isListening = false,
                    errorMessage = "Không khởi tạo được bộ thu giọng nói trên thiết bị này.",
                )
                return@post
            }

            instance.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    _state.value = _state.value.copy(
                        isListening = true,
                        partialText = "",
                        rmsLevel = 0.2f,
                        errorMessage = null,
                    )
                }

                override fun onBeginningOfSpeech() {}

                override fun onRmsChanged(rmsdB: Float) {
                    val normalized = ((rmsdB + 2f) / 12f).coerceIn(0.05f, 1f)
                    _state.value = _state.value.copy(rmsLevel = normalized)
                }

                override fun onBufferReceived(buffer: ByteArray?) {}

                override fun onEndOfSpeech() {
                    _state.value = _state.value.copy(isListening = false, rmsLevel = 0f)
                }

                override fun onError(error: Int) {
                    val msg = when (error) {
                        SpeechRecognizer.ERROR_AUDIO -> "Lỗi thu âm thanh từ micro."
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Ứng dụng chưa được cấp quyền Micro."
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                            "Dịch vụ nhận diện giọng nói cần kết nối ổn định hoặc gói tiếng Việt ngoại tuyến."
                        SpeechRecognizer.ERROR_NO_MATCH -> "Chưa nghe rõ nội dung bạn vừa nói. Hãy thử lại nhé."
                        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Hết thời gian chờ giọng nói."
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Bộ nhận diện đang bận, vui lòng thử lại sau giây lát."
                        else -> "Không thể nhận diện giọng nói (mã $error)."
                    }
                    _state.value = _state.value.copy(
                        isListening = false,
                        rmsLevel = 0f,
                        errorMessage = msg,
                    )
                }

                override fun onResults(results: Bundle?) {
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val best = matches?.firstOrNull()?.trim().orEmpty()
                    _state.value = _state.value.copy(
                        isListening = false,
                        rmsLevel = 0f,
                        partialText = "",
                        errorMessage = if (best.isBlank()) "Chưa nhận diện được câu nói." else null,
                    )
                    if (best.isNotBlank()) {
                        onFinalResult(best)
                    }
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    val partial = partialResults
                        ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()
                        ?.trim()
                        .orEmpty()
                    if (partial.isNotBlank()) {
                        _state.value = _state.value.copy(partialText = partial)
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) {}
            })

            recognizer = instance
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "vi-VN")
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "vi-VN")
                putExtra(RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, false)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
            }
            _state.value = _state.value.copy(isListening = true, errorMessage = null, partialText = "")
            runCatching { instance.startListening(intent) }.onFailure {
                _state.value = _state.value.copy(
                    isListening = false,
                    errorMessage = "Không mở được micro lúc này.",
                )
            }
        }
    }

    fun stopListening() {
        mainHandler.post {
            runCatching { recognizer?.stopListening() }
            _state.value = _state.value.copy(isListening = false, rmsLevel = 0f)
        }
    }

    fun clearError() {
        _state.value = _state.value.copy(errorMessage = null)
    }

    fun speak(rawText: String) {
        val clean = rawText
            .replace(Regex("[*_`#>]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
        if (clean.isBlank()) return

        mainHandler.post {
            if (tts == null) {
                tts = TextToSpeech(context) { status ->
                    if (status == TextToSpeech.SUCCESS) {
                        val vn = Locale("vi", "VN")
                        val res = tts?.setLanguage(vn)
                        if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                            tts?.language = Locale.getDefault()
                        }
                        ttsReady = true
                        _state.value = _state.value.copy(isSpeaking = true)
                        tts?.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "sporty_ai_tts")
                    }
                }
            } else if (ttsReady) {
                _state.value = _state.value.copy(isSpeaking = true)
                tts?.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "sporty_ai_tts")
            }
        }
    }

    fun stopSpeaking() {
        mainHandler.post {
            runCatching { tts?.stop() }
            _state.value = _state.value.copy(isSpeaking = false)
        }
    }

    fun release() {
        mainHandler.post {
            runCatching { recognizer?.destroy() }
            recognizer = null
            runCatching {
                tts?.stop()
                tts?.shutdown()
            }
            tts = null
            ttsReady = false
        }
    }
}
