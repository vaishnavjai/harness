/** @jsxImportSource react */
import { useEffect, useRef } from "react";

type Props = {
  analyser: AnalyserNode | null;
  /** The assistant is speaking right now. */
  active: boolean;
  width?: number;
  height?: number;
  bars?: number;
};

/**
 * Frequency bars for the assistant's voice. Drawn in the theme's text colour (read from the
 * canvas' computed style), a flat low line when nothing is playing, and one still frame when
 * the user prefers reduced motion.
 */
export function BbffVoiceVisualizer({ analyser, active, width = 320, height = 80, bars = 32 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let ctx2d: CanvasRenderingContext2D | null = null;
    try {
      ctx2d = canvas.getContext("2d");
    } catch {
      ctx2d = null;
    }
    if (!ctx2d) return undefined;
    const context = ctx2d;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    context.scale(dpr, dpr);
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const color = getComputedStyle(canvas).color || "currentColor";
    const data = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;

    let raf = 0;
    let stopped = false;

    const draw = () => {
      if (stopped) return;
      context.clearRect(0, 0, width, height);
      const barWidth = (width / bars) * 0.7;
      const gap = (width / bars) * 0.3;
      const values: number[] = [];
      if (reduced || !analyser || !data) {
        for (let i = 0; i < bars; i++) values.push(active ? 0.25 : 0.1);
      } else {
        analyser.getByteFrequencyData(data as Uint8Array<ArrayBuffer>);
        const usable = Math.floor(data.length * 0.6);
        for (let i = 0; i < bars; i++) {
          const v = data[Math.floor((i / bars) * usable)]! / 255;
          values.push(active ? v : Math.max(0.05, v * 0.2));
        }
      }
      context.fillStyle = color;
      context.globalAlpha = active ? 1 : 0.35;
      for (let i = 0; i < bars; i++) {
        const h = Math.max(2, values[i]! * height);
        const x = i * (barWidth + gap);
        const y = (height - h) / 2;
        context.beginPath();
        if (typeof context.roundRect === "function") context.roundRect(x, y, barWidth, h, Math.min(barWidth / 2, 3));
        else context.rect(x, y, barWidth, h);
        context.fill();
      }
      context.globalAlpha = 1;
      if (!reduced && typeof requestAnimationFrame === "function") raf = requestAnimationFrame(draw);
    };

    draw();
    return () => {
      stopped = true;
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
    };
  }, [analyser, active, bars, width, height]);

  return <canvas ref={canvasRef} style={{ width, height }} className="text-primary" aria-hidden="true" />;
}
