import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Camera,
  Circle,
  Eraser,
  Highlighter,
  Image as ImageIcon,
  PenTool,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import type { Point2D, SketchStroke, StrokeTool } from '../types/blackboard';

export const SAMPLE_BACKDROPS = [
  {
    id: 'pcb',
    label: 'Hardware Bench',
    url: '/src/assets/images/sample_pcb_bench_1796512656846.jpg',
  },
  {
    id: 'whiteboard',
    label: 'Chalk Diagram',
    url: '/src/assets/images/sample_arch_whiteboard_1796512657049.jpg',
  },
  {
    id: 'office-planning',
    label: 'Office Planning Wall',
    url: '/api/office/walls/planning.png',
  },
  {
    id: 'office-ideas',
    label: 'Office Ideas Wall',
    url: '/api/office/walls/ideas.png',
  },
  {
    id: 'slate',
    label: 'Blank Slate',
    url: null,
  },
] as const;

const SWATCHES = [
  { name: 'Hologram Cyan', value: '#00E5FF' },
  { name: 'Chalk White', value: '#F8FAFC' },
  { name: 'Caution Amber', value: '#FFB020' },
  { name: 'Nominal Emerald', value: '#34D399' },
  { name: 'Alert Crimson', value: '#FF3B5C' },
];

interface BlackboardCanvasProps {
  strokes: SketchStroke[];
  backdropUrl: string | null;
  authorId: string;
  authorName: string;
  onAddStroke: (stroke: SketchStroke) => void;
  onUndoStroke: () => void;
  onClearStrokes: () => void;
  onBackdropChange: (url: string | null) => void;
  onCanvasReady?: (canvas: HTMLCanvasElement | null) => void;
  onAnalyzeWithJarvis: (snapshotDataUrl: string) => void;
  onSummarizeSession: (snapshotDataUrl: string) => void;
  isBusy: boolean;
}

const LOGICAL_WIDTH = 960;
const LOGICAL_HEIGHT = 600;

function drawStrokeOnContext(ctx: CanvasRenderingContext2D, stroke: SketchStroke) {
  if (stroke.points.length < 1) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (stroke.tool === 'eraser') {
    ctx.strokeStyle = '#0F1520';
    ctx.lineWidth = stroke.width * 4;
  } else if (stroke.tool === 'highlighter') {
    ctx.strokeStyle = stroke.color;
    ctx.globalAlpha = 0.34;
    ctx.lineWidth = stroke.width * 5;
  } else {
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
  }

  const pts = stroke.points;
  const start = pts[0];
  const end = pts[pts.length - 1];

  if (stroke.tool === 'circle' && pts.length >= 2) {
    const r = Math.hypot(end.x - start.x, end.y - start.y);
    ctx.beginPath();
    ctx.arc(start.x, start.y, Math.max(4, r), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (stroke.tool === 'rect' && pts.length >= 2) {
    ctx.beginPath();
    ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
    ctx.restore();
    return;
  }

  if (stroke.tool === 'arrow' && pts.length >= 2) {
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const headLen = 14 + stroke.width;
    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(
      end.x - headLen * Math.cos(angle - Math.PI / 6),
      end.y - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(
      end.x - headLen * Math.cos(angle + Math.PI / 6),
      end.y - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  for (let i = 1; i < pts.length; i += 1) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const midX = (prev.x + curr.x) / 2;
    const midY = (prev.y + curr.y) / 2;
    ctx.quadraticCurveTo(prev.x, prev.y, midX, midY);
  }
  ctx.lineTo(end.x, end.y);
  ctx.stroke();
  ctx.restore();
}

export const BlackboardCanvas: React.FC<BlackboardCanvasProps> = ({
  strokes,
  backdropUrl,
  authorId,
  authorName,
  onAddStroke,
  onUndoStroke,
  onClearStrokes,
  onBackdropChange,
  onCanvasReady,
  onAnalyzeWithJarvis,
  onSummarizeSession,
  isBusy,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const backdropImgRef = useRef<HTMLImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tool, setTool] = useState<StrokeTool>('circle');
  const [color, setColor] = useState<string>('#60A5FA');
  const [lineWidth, setLineWidth] = useState<number>(3);
  const [draftStroke, setDraftStroke] = useState<SketchStroke | null>(null);
  const [backdropLoadedKey, setBackdropLoadedKey] = useState<number>(0);

  const isDrawingRef = useRef(false);

  useEffect(() => {
    onCanvasReady?.(canvasRef.current);
    return () => onCanvasReady?.(null);
  }, [onCanvasReady]);

  // Load backdrop image into offscreen Image for sharp canvas compositing
  useEffect(() => {
    if (!backdropUrl) {
      backdropImgRef.current = null;
      setBackdropLoadedKey((k) => k + 1);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      backdropImgRef.current = img;
      setBackdropLoadedKey((k) => k + 1);
    };
    img.onerror = () => {
      backdropImgRef.current = null;
      setBackdropLoadedKey((k) => k + 1);
    };
    img.src = backdropUrl;
  }, [backdropUrl]);

  // Render full blackboard scene (background, dot-grid or photo, committed strokes, draft stroke)
  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    ctx.fillStyle = '#0F1520';
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    // Draw subtle architectural grid
    ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
    for (let x = 24; x < LOGICAL_WIDTH; x += 32) {
      for (let y = 24; y < LOGICAL_HEIGHT; y += 32) {
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }

    // Draw backdrop photo if loaded
    const img = backdropImgRef.current;
    if (img && img.naturalWidth > 0) {
      const scale = Math.min(LOGICAL_WIDTH / img.naturalWidth, LOGICAL_HEIGHT / img.naturalHeight);
      const drawW = img.naturalWidth * scale;
      const drawH = img.naturalHeight * scale;
      const offsetX = (LOGICAL_WIDTH - drawW) / 2;
      const offsetY = (LOGICAL_HEIGHT - drawH) / 2;
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
      ctx.restore();
    }

    for (const stroke of strokes) {
      drawStrokeOnContext(ctx, stroke);
    }

    if (draftStroke) {
      drawStrokeOnContext(ctx, draftStroke);
    }
  }, [strokes, draftStroke, backdropLoadedKey]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas]);

  const getLogicalPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point2D => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * LOGICAL_WIDTH),
      y: Math.round(((e.clientY - rect.top) / rect.height) * LOGICAL_HEIGHT),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    const pt = getLogicalPoint(e);
    setDraftStroke({
      id: `str-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      authorId,
      authorName,
      tool,
      color,
      width: lineWidth,
      points: [pt],
      createdAt: Date.now(),
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    const pt = getLogicalPoint(e);
    setDraftStroke((prev) => {
      if (!prev) return prev;
      if (tool === 'circle' || tool === 'rect' || tool === 'arrow') {
        return { ...prev, points: [prev.points[0], pt] };
      }
      return { ...prev, points: [...prev.points, pt] };
    });
  };

  const finishStroke = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    setDraftStroke((prev) => {
      if (prev && prev.points.length >= 2) {
        onAddStroke(prev);
      }
      return null;
    });
  };

  const captureSnapshot = (): string => {
    const canvas = canvasRef.current;
    if (!canvas) return '';
    return canvas.toDataURL('image/jpeg', 0.86);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onBackdropChange(reader.result);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const tools: Array<{ id: StrokeTool; label: string; shortLabel: string; icon: React.ReactNode }> = [
    { id: 'pen', label: 'Chalk Pen', shortLabel: 'Pen', icon: <PenTool className="w-3.5 h-3.5" /> },
    { id: 'circle', label: 'Circle Callout', shortLabel: 'Circle', icon: <Circle className="w-3.5 h-3.5" /> },
    { id: 'arrow', label: 'Pointer Arrow', shortLabel: 'Arrow', icon: <ArrowUpRight className="w-3.5 h-3.5" /> },
    { id: 'rect', label: 'Bounding Box', shortLabel: 'Box', icon: <Square className="w-3.5 h-3.5" /> },
    { id: 'highlighter', label: 'Highlight', shortLabel: 'Mark', icon: <Highlighter className="w-3.5 h-3.5" /> },
    { id: 'eraser', label: 'Eraser', shortLabel: 'Erase', icon: <Eraser className="w-3.5 h-3.5" /> },
  ];

  return (
    <section
      aria-label="Collaborative Blackboard Sketching Canvas"
      className="flex flex-col hud-panel overflow-hidden"
    >
      {/* Top Workspace Action Strip */}
      <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-cyan-500/20">
        <div className="flex items-center gap-1" role="toolbar" aria-label="Drawing tools">
          {tools.map((item) => {
            const active = tool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTool(item.id)}
                aria-label={item.label}
                aria-pressed={active}
                title={item.label}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-cyan-400 text-[#050A0E] font-semibold'
                    : 'text-cyan-200/80 hover:bg-cyan-500/15 hover:text-cyan-50'
                }`}
              >
                {item.icon}
                <span className="hidden sm:inline">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Swatches & Stroke Width */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5" role="group" aria-label="Chalk colors">
            {SWATCHES.map((sw) => (
              <button
                key={sw.value}
                type="button"
                aria-label={`Color ${sw.name}`}
                aria-pressed={color === sw.value}
                onClick={() => setColor(sw.value)}
                className={`w-5 h-5 rounded-full transition-transform ${
                  color === sw.value
                    ? 'ring-2 ring-white ring-offset-2 ring-offset-[#141B29] scale-105'
                    : 'opacity-80 hover:opacity-100'
                }`}
                style={{ backgroundColor: sw.value }}
              />
            ))}
          </div>

          <div className="h-4 w-px bg-slate-800" aria-hidden="true" />

          <label className="flex items-center gap-1.5 text-xs text-slate-400">
            <span className="sr-only">Stroke width</span>
            <input
              type="range"
              min={2}
              max={8}
              value={lineWidth}
              onChange={(e) => setLineWidth(Number(e.target.value))}
              aria-label="Stroke width"
              className="w-14 accent-blue-500"
            />
            <span className="font-mono tabular-nums w-6 text-right">{lineWidth}px</span>
          </label>

          <div className="h-4 w-px bg-slate-800" aria-hidden="true" />

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={onUndoStroke}
              disabled={strokes.length === 0}
              aria-label="Undo last stroke"
              className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40 transition-colors"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClearStrokes}
              disabled={strokes.length === 0}
              aria-label="Clear all strokes"
              className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-red-300 disabled:opacity-40 transition-colors"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Interactive Canvas Surface */}
      <div className="relative w-full aspect-[16/10] blackboard-surface overflow-hidden">
        <canvas
          ref={canvasRef}
          width={LOGICAL_WIDTH}
          height={LOGICAL_HEIGHT}
          data-testid="blackboard-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          className="w-full h-full touch-none cursor-crosshair block"
        />
      </div>

      {/* Bottom Sensor & Jarvis Action Bar */}
      <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 px-3.5 py-2.5 border-t border-cyan-500/20 bg-[#04090D]/80">
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-xs font-mono text-cyan-300/75 mr-1 flex items-center gap-1.5 whitespace-nowrap">
            <Camera className="w-3.5 h-3.5 text-cyan-300" />
            Feed:
          </span>
          {SAMPLE_BACKDROPS.map((item) => {
            const active = backdropUrl === item.url;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onBackdropChange(item.url)}
                className={`px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-cyan-500/20 text-cyan-50 border border-cyan-400/40'
                    : 'text-cyan-300/70 hover:text-cyan-100 hover:bg-cyan-500/10 border border-transparent'
                }`}
              >
                {item.label}
              </button>
            );
          })}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={handleFileUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-cyan-200 hover:text-cyan-50 hover:bg-cyan-500/10 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onSummarizeSession(captureSnapshot())}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-cyan-100 border border-cyan-500/30 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            Summarize Session
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onAnalyzeWithJarvis(captureSnapshot())}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#050A0E] bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Analyze Sketch
          </button>
        </div>
      </div>
    </section>
  );
};
