import { useEffect, useRef } from "react";

interface WaveformCanvasProps {
  mode: "idle" | "caller" | "agent" | "interrupted";
  label: string;
}

export function WaveformCanvas({ mode, label }: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let phase = 0;

    const render = () => {
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth || 540;
      const height = canvas.clientHeight || 76;
      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const midY = height / 2;
      ctx.strokeStyle = "rgba(230, 237, 243, 0.08)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.stroke();

      const bars = 64;
      const step = width / bars;
      const color =
        mode === "agent"
          ? "#E59934"
          : mode === "caller"
          ? "#3FB950"
          : mode === "interrupted"
          ? "#F85149"
          : "#303846";

      ctx.fillStyle = color;
      for (let i = 0; i < bars; i++) {
        const amp =
          mode === "idle"
            ? 3
            : mode === "interrupted"
            ? 4 + Math.abs(Math.sin(phase * 3 + i * 0.7)) * 10
            : 6 +
              Math.abs(Math.sin(phase + i * 0.34)) * 18 +
              Math.abs(Math.cos(phase * 1.4 + i * 0.19)) * 10;
        const barH = Math.min(height - 10, amp);
        const x = i * step + step * 0.22;
        const w = Math.max(2, step * 0.54);
        ctx.fillRect(x, midY - barH / 2, w, barH);
      }

      ctx.restore();
      phase += mode === "idle" ? 0.02 : 0.11;
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [mode]);

  return (
    <div className="waveform-box">
      <div className="waveform-header">
        <span>ConversationRelay duplex audio channel</span>
        <span>{label}</span>
      </div>
      <canvas ref={canvasRef} className="waveform-canvas" aria-label="Voice duplex waveform" />
    </div>
  );
}
