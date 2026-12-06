import { useState, useRef, useEffect } from "react";
import { Mic, Square, Upload, X, Loader2 } from "lucide-react";

interface VoiceCaptureModalProps {
  onCaptured: (base64: string, filename: string) => Promise<void>;
  onClose: () => void;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result ?? "");
      const comma = dataUrl.indexOf(",");
      resolve(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read audio"));
    reader.readAsDataURL(blob);
  });
}

export default function VoiceCaptureModal({ onCaptured, onClose }: VoiceCaptureModalProps) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
      if (timerRef.current) clearInterval(timerRef.current);
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        cancelledRef.current = true;
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const startRecording = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Microphone recording is not supported on this device. Choose an audio file instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) clearInterval(timerRef.current);
        if (cancelledRef.current) return;
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (blob.size === 0) return;
        setBusy(true);
        try {
          const base64 = await blobToBase64(blob);
          if (cancelledRef.current) return;
          const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
          await onCaptured(base64, `voice-note-${Date.now()}.${ext}`);
          if (!cancelledRef.current) onClose();
        } catch (err) {
          if (!cancelledRef.current) {
            setError(err instanceof Error ? err.message : String(err));
            setBusy(false);
          }
        }
      };
      recorderRef.current = recorder;
      recorder.start();
      setSeconds(0);
      setRecording(true);
      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Microphone permission denied");
    }
  };

  const stopRecording = () => {
    setRecording(false);
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const base64 = await blobToBase64(file);
      await onCaptured(base64, file.name);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const mins = String(Math.floor(seconds / 60)).padStart(2, "0");
  const secs = String(seconds % 60).padStart(2, "0");

  return (
    <div
      onClick={busy ? undefined : onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1300,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(360px, 92vw)",
          background: "var(--surface)",
          border: "1px solid var(--overlay)",
          borderRadius: 12,
          padding: 18,
          display: "flex",
          flexDirection: "column",
          gap: 14,
          boxShadow: "0 16px 48px rgba(0,0,0,0.5)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>
            Voice-to-Note Transcription
          </span>
          {!busy && (
            <button onClick={onClose} style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer" }}>
              <X size={16} />
            </button>
          )}
        </div>

        {error && (
          <div style={{ fontSize: 12, color: "var(--red)", background: "rgba(243,139,168,0.12)", padding: "8px 10px", borderRadius: 6 }}>
            {error}
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, padding: "8px 0" }}>
          {busy ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--mauve)", fontSize: 13 }}>
              <Loader2 size={16} style={{ animation: "spin 1s linear infinite" }} />
              Transcribing audio…
            </div>
          ) : recording ? (
            <>
              <div style={{ fontSize: 22, fontFamily: "monospace", color: "var(--red)", fontWeight: 600 }}>
                {mins}:{secs}
              </div>
              <button
                onClick={stopRecording}
                style={{
                  display: "flex", alignItems: "center", gap: 6,
                  padding: "10px 20px", borderRadius: 24, border: "none",
                  background: "var(--red)", color: "var(--bg)",
                  fontSize: 13, fontWeight: 600, cursor: "pointer",
                }}
              >
                <Square size={14} /> Stop &amp; Transcribe
              </button>
            </>
          ) : (
            <div style={{ display: "flex", gap: 10, width: "100%" }}>
              <button
                onClick={startRecording}
                style={{
                  flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                  padding: "10px 14px", borderRadius: 8, border: "none",
                  background: "var(--mauve)", color: "var(--bg)",
                  fontSize: 13, fontWeight: 600, cursor: "pointer",
                }}
              >
                <Mic size={14} /> Record Voice
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                style={{
                  flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                  padding: "10px 14px", borderRadius: 8, border: "1px solid var(--overlay)",
                  background: "var(--mantle)", color: "var(--text)",
                  fontSize: 13, fontWeight: 500, cursor: "pointer",
                }}
              >
                <Upload size={14} /> Audio File
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*"
                style={{ display: "none" }}
                onChange={handleFileChange}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
