import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square, X, LogIn, Sparkles, AlertTriangle, Loader2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { API_BASE_URL } from '../utils/apiConfig';

export default function VoiceBookingModal({ isOpen, onClose, onTranscript }) {
  const navigate = useNavigate();
  const [status, setStatus] = useState('ready');
  const [error, setError] = useState('');
  const [hasToken, setHasToken] = useState(() => Boolean(localStorage.getItem('token')));
  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const requestRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    setHasToken(Boolean(localStorage.getItem('token')));
    setStatus('ready');
    setError('');
    return () => {
      requestRef.current?.abort();
      if (recorderRef.current?.state === 'recording') {
        recorderRef.current.onstop = null;
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, [isOpen]);

  async function transcribe(chunks, mimeType, token) {
    const controller = new AbortController();
    requestRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 45000);
    setStatus('processing');
    try {
      if (!token || token !== localStorage.getItem('token')) throw new Error();
      const blob = new Blob(chunks, { type: mimeType });
      if (!blob.size || blob.size > 5_900_000) throw new Error();
      const encoded = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      const extension = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
      const response = await fetch(`${API_BASE_URL}/api/ai/stt/voice-booking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ audio_base64: encoded, filename: `voice.${extension}` }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok || data.success !== true || typeof data.text !== 'string' || !data.text.trim()) {
        throw new Error();
      }
      if (!controller.signal.aborted && token === localStorage.getItem('token')) {
        onTranscript(data.text);
      }
    } catch {
      if (requestRef.current === controller) {
        setError('Không nhận diện được giọng nói. Bạn có thể thử lại hoặc nhập văn bản.');
        setStatus('ready');
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  async function record() {
    setError('');
    const token = localStorage.getItem('token');
    if (!token) {
      setHasToken(false);
      return;
    }
    const lifecycle = new AbortController();
    requestRef.current = lifecycle;
    setStatus('opening');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (lifecycle.signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      const chunks = [];
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        transcribe(chunks, recorder.mimeType, token);
      };
      recorder.start();
      setStatus('recording');
    } catch {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      if (!lifecycle.signal.aborted) {
        setError('Chưa truy cập được micro. Bạn có thể nhập văn bản.');
        setStatus('ready');
      }
    }
  }

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Nhập bằng giọng nói"
        className="w-full max-w-sm rounded-2xl border border-emerald-500/25 bg-[#090d16] shadow-[0_24px_60px_rgba(0,0,0,0.8)] overflow-hidden text-white"
      >
        {/* Header */}
        <header className="px-5 py-3.5 bg-gradient-to-r from-emerald-950/90 via-[#0f172a] to-[#090d16] border-b border-white/10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-400">
              <Mic size={16} />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-white leading-tight">
                Đặt sân bằng giọng nói
              </h2>
              <p className="text-[10.5px] text-cyan-300/80 flex items-center gap-1">
                <Sparkles size={10} />
                <span>Whisper STT tiếng Việt</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X size={17} />
          </button>
        </header>

        <div className="p-5 space-y-4">
          {!hasToken ? (
            <div className="space-y-3.5 text-center">
              <div className="mx-auto w-12 h-12 rounded-2xl bg-cyan-500/15 border border-cyan-400/35 flex items-center justify-center text-cyan-300">
                <LogIn size={22} />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-white">Đăng nhập để dùng giọng nói</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Tính năng nhận diện giọng nói Whisper STT cần tài khoản{' '}
                  <span className="text-emerald-400 font-semibold">SPORTY</span>. Bạn vẫn có thể
                  nhắn tin tư vấn miễn phí ngay trong khung chat!
                </p>
              </div>
              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    navigate('/login');
                  }}
                  className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 hover:from-emerald-400 hover:to-cyan-300 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-all cursor-pointer"
                >
                  <LogIn size={14} />
                  <span>Đăng nhập ngay</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full py-2 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-300 font-semibold text-xs transition-all cursor-pointer"
                >
                  Tiếp tục nhập văn bản
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4 text-center">
              <p className="text-xs text-slate-400 leading-relaxed">
                Nhấn nút bên dưới và nói yêu cầu của bạn, ví dụ:{' '}
                <span className="text-cyan-200 font-medium">
                  &ldquo;Tìm sân bóng đá Quận 7 tối nay lúc 19 giờ&rdquo;
                </span>
              </p>

              {error && (
                <div
                  role="alert"
                  className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-3 py-2 text-xs text-amber-200 flex items-start gap-2 text-left"
                >
                  <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {status === 'processing' && (
                <div
                  role="status"
                  className="py-4 flex flex-col items-center gap-2 text-cyan-200 text-xs font-semibold"
                >
                  <Loader2 size={24} className="animate-spin text-emerald-400" />
                  <span>Đang nhận diện giọng nói…</span>
                </div>
              )}

              {status === 'opening' && (
                <div
                  role="status"
                  className="py-4 flex flex-col items-center gap-2 text-slate-300 text-xs"
                >
                  <Loader2 size={22} className="animate-spin text-cyan-400" />
                  <span>Đang mở micro…</span>
                </div>
              )}

              {status === 'recording' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-center gap-2 text-xs font-bold text-rose-300">
                    <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping" />
                    <span>Đang lắng nghe giọng nói của bạn…</span>
                  </div>
                  <button
                    type="button"
                    className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-lg shadow-rose-600/25 transition-all cursor-pointer"
                    onClick={() => recorderRef.current?.stop()}
                  >
                    <Square size={14} className="fill-white" />
                    <span>Dừng và nhận diện</span>
                  </button>
                </div>
              )}

              {status === 'ready' && (
                <button
                  type="button"
                  className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 hover:from-emerald-400 hover:to-cyan-300 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 transition-all cursor-pointer"
                  onClick={record}
                >
                  <Mic size={15} />
                  <span>Bắt đầu ghi âm</span>
                </button>
              )}

              <button
                type="button"
                className="text-xs text-slate-400 hover:text-cyan-200 underline underline-offset-4 transition-colors cursor-pointer"
                onClick={onClose}
              >
                Nhập văn bản
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
