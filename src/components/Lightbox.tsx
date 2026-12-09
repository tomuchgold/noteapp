/**
 * v0.32：编辑器内图片灯箱——点缩略图弹出大图。
 * 支持：滚轮/按钮缩放、拖拽平移、适应窗口/1:1、旋转 90°、Esc 关闭。
 * 纯展示组件，文件操作（复制/另存/在系统中显示）由上层右键菜单负责。
 */
import { useCallback, useEffect, useRef, useState } from "react";

interface Props {
  src: string;
  alt: string;
  onClose: () => void;
}

type FitMode = "fit" | "actual";

export default function Lightbox({ src, alt, onClose }: Props) {
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [fit, setFit] = useState<FitMode>("fit");
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const reset = useCallback(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setFit("fit");
  }, []);

  const close = useCallback(() => {
    reset();
    onClose();
  }, [reset, onClose]);

  // 键盘：Esc 关闭 / +/- 缩放 / 0 适应 / 1 原始 / R 旋转
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setScale((s) => Math.min(8, s * 1.2));
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        setScale((s) => Math.max(0.1, s / 1.2));
      } else if (e.key === "0") {
        e.preventDefault();
        setFit("fit");
        setScale(1);
        setOffset({ x: 0, y: 0 });
      } else if (e.key === "1") {
        e.preventDefault();
        setFit("actual");
        setScale(1);
        setOffset({ x: 0, y: 0 });
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        setRotation((r) => (r + 90) % 360);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  // 滚轮缩放（阻止页面滚动）
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setFit("actual");
      setScale((s) => {
        const next = e.deltaY < 0 ? s * 1.12 : s / 1.12;
        return Math.max(0.1, Math.min(8, next));
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  };
  const onMouseMove = (e: React.MouseEvent) => {
    const d = dragRef.current;
    if (!d) return;
    setOffset({ x: d.ox + (e.clientX - d.x), y: d.oy + (e.clientY - d.y) });
  };
  const onMouseUp = () => {
    dragRef.current = null;
  };

  const zoom = (dir: 1 | -1) => {
    setFit("actual");
    setScale((s) => Math.max(0.1, Math.min(8, dir > 0 ? s * 1.2 : s / 1.2)));
  };
  const toggleFit = () => {
    setFit((f) => (f === "fit" ? "actual" : "fit"));
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };
  const rotate = (dir: 1 | -1) => {
    setRotation((r) => (r + dir * 90 + 360) % 360);
  };

  return (
    <div className="lightbox-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="lightbox-panel" role="dialog" aria-label="图片大图预览">
        <div className="lightbox-head">
          <span className="lightbox-title" title={alt}>🖼 {alt || "图片"}</span>
          {natural && <span className="lightbox-dim">{natural.w} × {natural.h}</span>}
          <button className="lightbox-x" title="关闭 (Esc)" onClick={close}>×</button>
        </div>
        <div
          ref={stageRef}
          className={`lightbox-stage ${fit === "fit" ? "fit" : "actual"}`}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={onMouseUp}
          onMouseLeave={onMouseUp}
        >
          <img
            className="lightbox-img"
            src={src}
            alt={alt}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              setNatural({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale}) rotate(${rotation}deg)`,
            }}
          />
        </div>
        <div className="lightbox-toolbar">
          <button title="缩小 (-)" onClick={() => zoom(-1)}>−</button>
          <span className="lightbox-zoom">{Math.round(scale * 100)}%</span>
          <button title="放大 (+)" onClick={() => zoom(1)}>＋</button>
          <span className="lightbox-sep" />
          <button
            title={fit === "fit" ? "查看原始尺寸 (1)" : "适应窗口 (0)"}
            onClick={toggleFit}
          >
            {fit === "fit" ? "原始尺寸" : "适应窗口"}
          </button>
          <button title="向左旋转 90°" onClick={() => rotate(-1)}>↺</button>
          <button title="向右旋转 90° (R)" onClick={() => rotate(1)}>↻</button>
          <span className="lightbox-sep" />
          <button title="复位" onClick={reset}>复位</button>
        </div>
        <div className="lightbox-hint">滚轮缩放 · 拖拽平移 · Esc 关闭 · +/- 缩放 · 0 适应 · 1 原始 · R 旋转</div>
      </div>
    </div>
  );
}
