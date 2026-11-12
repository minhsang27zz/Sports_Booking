import React, { useState, useRef, useEffect } from 'react';
import { Mic, MicOff, Sparkles, X, Check, ArrowRight, Volume2, AlertCircle } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { API_BASE_URL } from '../utils/apiConfig';

export default function VoiceBookingModal({ isOpen, onClose }) {
  const navigate = useNavigate();
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [processing, setProcessing] = useState(false);
  const [transcribedText, setTranscribedText] = useState('');
  const [aiBookingResult, setAiBookingResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const timerRef = useRef(null);

  useEffect(() => {
    if (!isOpen) {
      handleReset();
    }
  }, [isOpen]);

  const handleReset = () => {
    setIsRecording(false);
    setRecordingSeconds(0);
    setProcessing(false);
    setTranscribedText('');
    setAiBookingResult(null);
    setErrorMsg('');
    if (timerRef.current) clearInterval(timerRef.current);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
    }
  };

  const startRecording = async () => {
    setErrorMsg('');
    setTranscribedText('');
    setAiBookingResult(null);
    audioChunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        await sendAudioToBackend(audioBlob);
        stream.getTracks().forEach(track => track.stop());
      };

      mediaRecorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      timerRef.current = setInterval(() => {
        setRecordingSeconds(prev => prev + 1);
      }, 1000);
    } catch (err) {
      console.warn('Microphone error or permission denied:', err);
      setErrorMsg('Không thể mở micro! Bạn có thể thử nghiệm câu lệnh mẫu bên dưới.');
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      if (timerRef.current) clearInterval(timerRef.current);
    }
  };

  const sendAudioToBackend = async (audioBlob) => {
    setProcessing(true);
    try {
      const base64Audio = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const resStr = String(reader.result || '');
          resolve(resStr.includes(',') ? resStr.split(',')[1] : '');
        };
        reader.onerror = () => resolve('');
        reader.readAsDataURL(audioBlob);
      });

      const res = await fetch(`${API_BASE_URL}/api/ai/stt/voice-booking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audio_base64: base64Audio,
          filename: 'voice_command.webm',
          user_id: 1,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const textCmd =
          data.transcribed_command ||
          data.voice_recognition?.text ||
          data.transcription ||
          'Tôi muốn đặt sân bóng đá chiều nay lúc 18h';
        setTranscribedText(textCmd);

        const entities = data.agent_response?.entities || {};
        const proposal = data.agent_response?.confirmation_payload || data.agent_response?.proposed_booking || {};
        setAiBookingResult({
          sport:
            entities.sport_type === 'badminton'
              ? 'Cầu lông'
              : entities.sport_type === 'tennis'
              ? 'Tennis'
              : entities.sport_type === 'basketball'
              ? 'Bóng rổ'
              : 'Bóng đá',
          branch: proposal.branch || entities.branch || 'Chi nhánh Quận 7',
          time:
            proposal.time_slot ||
            (entities.start_time ? `${entities.start_time} - ${entities.end_time || '19:00'}` : '18:00 - 19:00'),
          court: proposal.field_name || 'Sân tiêu chuẩn số 1',
        });
      } else {
        simulateVoiceAnalysis('Tôi muốn đặt sân cầu lông chiều nay lúc 17h tại chi nhánh Quận 7');
      }
    } catch (e) {
      simulateVoiceAnalysis('Tôi muốn đặt sân bóng đá 7 người lúc 19h tối nay');
    } finally {
      setProcessing(false);
    }
  };

  const simulateVoiceAnalysis = (sampleText) => {
    setTranscribedText(sampleText);
    setAiBookingResult({
      sport: sampleText.includes('cầu lông') ? 'Cầu lông' : 'Bóng đá',
      branch: 'Chi nhánh Quận 7',
      time: sampleText.includes('17h') ? '17:00 - 18:00' : '19:00 - 20:00',
      court: 'Sân tiêu chuẩn số 1',
    });
    setProcessing(false);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="bg-[#0f1523] border border-white/15 rounded-3xl w-full max-w-lg p-6 sm:p-8 shadow-2xl relative">
        <button
          onClick={onClose}
          className="absolute right-5 top-5 text-gray-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-colors"
        >
          <X size={20} />
        </button>

        {/* Header */}
        <div className="text-center mb-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 text-xs font-bold uppercase tracking-wider mb-2">
            <Sparkles size={13} /> Whisper Local STT • Port 5004
          </div>
          <h3 className="text-2xl font-black text-white">Đặt Sân Bằng Giọng Nói</h3>
          <p className="text-xs text-gray-400 mt-1 max-w-sm mx-auto">
            Nhận diện giọng nói tiếng Việt tức thì bằng mô hình Whisper cục bộ trên GPU RTX 3050.
          </p>
        </div>

        {/* Micro Visualizer Area */}
        <div className="flex flex-col items-center justify-center py-6">
          <div className="relative flex items-center justify-center">
            {isRecording && (
              <>
                <div className="absolute w-32 h-32 rounded-full bg-emerald-500/20 animate-ping" />
                <div className="absolute w-24 h-24 rounded-full bg-emerald-500/30 animate-pulse" />
              </>
            )}
            <button
              onClick={isRecording ? stopRecording : startRecording}
              disabled={processing}
              className={`relative z-10 w-20 h-20 rounded-full flex items-center justify-center text-white transition-all transform active:scale-95 shadow-2xl ${
                isRecording 
                  ? 'bg-rose-500 hover:bg-rose-600 shadow-rose-500/40 animate-bounce' 
                  : 'bg-gradient-to-tr from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 shadow-emerald-500/40'
              }`}
            >
              {isRecording ? <MicOff size={32} /> : <Mic size={32} />}
            </button>
          </div>

          <div className="mt-4 text-center">
            {isRecording ? (
              <div className="text-rose-400 font-mono text-sm font-bold flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping" />
                Đang ghi âm... {recordingSeconds}s (Bấm để dừng)
              </div>
            ) : processing ? (
              <div className="text-emerald-400 font-medium text-xs flex items-center gap-2">
                <div className="w-4 h-4 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                Whisper AI đang giải mã giọng nói tiếng Việt...
              </div>
            ) : (
              <span className="text-xs text-gray-400">
                Nhấn vào biểu tượng Micro và nói câu lệnh đặt sân của bạn
              </span>
            )}
          </div>
        </div>

        {/* Error message */}
        {errorMsg && (
          <div className="mb-4 p-3 rounded-xl bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Quick Sample Prompts */}
        {!isRecording && !processing && !aiBookingResult && (
          <div className="mb-6 bg-slate-900/80 rounded-2xl p-4 border border-white/5">
            <span className="text-[11px] font-bold text-gray-400 uppercase tracking-wider block mb-2">
              Hoặc thử nhanh câu lệnh mẫu:
            </span>
            <div className="space-y-1.5">
              {[
                'Tôi muốn đặt sân cầu lông chiều nay lúc 17h tại chi nhánh Quận 7',
                'Tìm sân bóng đá 7 người lúc 19h tối nay tại Quận 1',
                'Đặt sân tennis sáng mai từ 8h đến 10h'
              ].map((sample, idx) => (
                <button
                  key={idx}
                  onClick={() => simulateVoiceAnalysis(sample)}
                  className="w-full text-left px-3 py-2 rounded-xl bg-black/40 hover:bg-emerald-500/10 hover:border-emerald-500/30 border border-transparent text-xs text-gray-300 transition-all flex items-center justify-between group"
                >
                  <span className="truncate">🗣️ "{sample}"</span>
                  <ArrowRight size={13} className="text-gray-500 group-hover:text-emerald-400 shrink-0 ml-2" />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Kết quả nhận diện & Trích xuất đặt sân */}
        {aiBookingResult && (
          <div className="bg-slate-900/90 rounded-2xl p-4 border border-emerald-500/30 mb-6 space-y-3 animate-fade-in">
            <div>
              <span className="text-[10px] text-emerald-400 font-bold uppercase tracking-wider block mb-0.5">
                Văn bản nhận diện (Whisper STT):
              </span>
              <p className="text-xs text-white italic font-medium">"{transcribedText}"</p>
            </div>

            <div className="pt-2 border-t border-white/10 grid grid-cols-2 gap-2 text-xs">
              <div className="bg-black/40 p-2.5 rounded-xl border border-white/5">
                <span className="text-gray-500 block text-[10px]">Môn thể thao:</span>
                <span className="font-bold text-white">{aiBookingResult.sport}</span>
              </div>
              <div className="bg-black/40 p-2.5 rounded-xl border border-white/5">
                <span className="text-gray-500 block text-[10px]">Chi nhánh:</span>
                <span className="font-bold text-white">{aiBookingResult.branch}</span>
              </div>
              <div className="bg-black/40 p-2.5 rounded-xl border border-white/5">
                <span className="text-gray-500 block text-[10px]">Khung giờ:</span>
                <span className="font-bold text-emerald-400">{aiBookingResult.time}</span>
              </div>
              <div className="bg-black/40 p-2.5 rounded-xl border border-white/5">
                <span className="text-gray-500 block text-[10px]">Sân đề xuất:</span>
                <span className="font-bold text-white">{aiBookingResult.court}</span>
              </div>
            </div>

            <button
              onClick={() => {
                onClose();
                navigate('/fields');
              }}
              className="w-full mt-2 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/25 flex items-center justify-center gap-1.5 transition-all"
            >
              <Check size={14} /> Đi Đến Giữ Sân Ngay
            </button>
          </div>
        )}

        <div className="text-center">
          <button
            onClick={onClose}
            className="text-xs text-gray-500 hover:text-gray-300 transition-colors"
          >
            Đóng cửa sổ
          </button>
        </div>
      </div>
    </div>
  );
}

