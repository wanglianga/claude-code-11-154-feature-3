import React, { useEffect, useMemo, useRef } from 'react';
import { lookAt, perspective, transformPoint, unprojectScreen, multiply } from '../../raster/math';
import { linearBufferToImageData } from '../../raster/display';
import { projectLightMarkers } from '../../raster/lighting';
import type { LightingFrameResult, Scene, Vec3Tuple } from '../../raster/types';

interface Props {
  scene: Scene;
  frame: LightingFrameResult | null;
  selectedPixel: { x: number; y: number } | null;
  selectedLightId: string | null;
  selectedMeshId: string;
  objectDragMode: boolean;
  stale: boolean;
  onPickPixel: (x: number, y: number) => void;
  onDragLight: (lightId: string, worldPos: Vec3Tuple) => void;
  /** delta 为相对拖拽起点锚点的世界位移；baseModel 是拖拽开始时的模型矩阵 */
  onDragObject: (delta: Vec3Tuple, baseModel: number[]) => void;
  onDragEnd: () => void;
}

const HIT_RATIO = 0.022; // 标记拾取半径（占视图边长比例，约 11px/512）

/**
 * 光照画布：图像仍来自自有 CPU 线性颜色帧；叠加可拖拽灯位标记。
 * 拖灯：沿灯当前相机深度平面反投影，只改灯位（照明），几何缓冲不变。
 * 拖物体模式：在空白处按下即拖动当前选中网格，世界点/法线随模型矩阵整体重算。
 */
export function LightingCanvas(props: Props): React.ReactElement {
  const { scene, frame, selectedPixel, selectedLightId, selectedMeshId, objectDragMode, stale } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<
    | { kind: 'light'; lightId: string; anchor: Vec3Tuple }
    | { kind: 'object'; anchor: Vec3Tuple; baseModel: number[] }
    | null
  >(null);

  const markers = useMemo(() => projectLightMarkers(scene), [scene]);
  const size = scene.resolution;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !frame) return;
    const ctx = canvas.getContext('2d')!;
    ctx.putImageData(linearBufferToImageData(frame.width, frame.height, frame.colorBuffer), 0, 0);
  }, [frame]);

  const viewProj = useMemo(() => {
    const view = lookAt(scene.camera.eye, scene.camera.target, scene.camera.up);
    const proj = perspective(scene.camera.fovYDeg, scene.camera.aspect, scene.camera.near, scene.camera.far);
    return { view, proj };
  }, [scene.camera]);

  const eventToPixel = (e: React.PointerEvent): { px: number; py: number; nx: number; ny: number } => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * size;
    const nyTop = ((e.clientY - rect.top) / rect.height) * size;
    return { px: Math.floor(nx), py: size - 1 - Math.floor(nyTop), nx, ny: size - nyTop };
  };

  const hitLight = (nx: number, ny: number): string | null => {
    const r = HIT_RATIO * size;
    let best: string | null = null;
    let bestD = r;
    for (const m of markers) {
      if (m.behind) continue;
      const d = Math.hypot(m.sx - nx, m.sy - ny);
      if (d <= bestD) {
        bestD = d;
        best = m.light.id;
      }
    }
    return best;
  };

  const handleDown = (e: React.PointerEvent): void => {
    const { px, py, nx, ny } = eventToPixel(e);
    const lightId = hitLight(nx, ny);
    if (lightId) {
      const light = scene.lights!.find((l) => l.id === lightId)!;
      dragRef.current = { kind: 'light', lightId, anchor: [...light.pos] as Vec3Tuple };
      canvasRef.current?.setPointerCapture(e.pointerId);
      return;
    }
    if (objectDragMode) {
      const selected = scene.meshes.find((m) => m.id === selectedMeshId && m.visible)
        ?? scene.meshes.find((m) => m.visible)
        ?? scene.meshes[0];
      const o4 = transformPoint(new Float32Array(selected.modelMatrix), [0, 0, 0]);
      dragRef.current = {
        kind: 'object',
        anchor: [o4[0] / o4[3], o4[1] / o4[3], o4[2] / o4[3]],
        baseModel: [...selected.modelMatrix],
      };
      canvasRef.current?.setPointerCapture(e.pointerId);
      return;
    }
    props.onPickPixel(px, py);
  };

  const handleMove = (e: React.PointerEvent): void => {
    const drag = dragRef.current;
    if (!drag) return;
    const { px, py } = eventToPixel(e);
    const world = unprojectScreen(px, py, size, drag.anchor, viewProj.view, viewProj.proj);
    if (drag.kind === 'light') {
      props.onDragLight(drag.lightId, world);
    } else {
      const delta: Vec3Tuple = [world[0] - drag.anchor[0], world[1] - drag.anchor[1], world[2] - drag.anchor[2]];
      props.onDragObject(delta, drag.baseModel);
    }
  };

  const handleUp = (e: React.PointerEvent): void => {
    if (dragRef.current) {
      dragRef.current = null;
      props.onDragEnd();
    }
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* 指针已释放 */
    }
  };

  const pixelMarker = selectedPixel && frame
    ? {
        left: ((selectedPixel.x + 0.5) / frame.width) * 100,
        top: ((frame.height - 0.5 - selectedPixel.y) / frame.height) * 100,
      }
    : null;

  return (
    <div className="canvas-wrap">
      <div className="canvas-frame-bar">
        {frame ? (
          <span>
            光照帧 <b>#{frame.frameId}</b> · 延迟两遍管线 · {frame.width}×{frame.height} ·{' '}
            {scene.lights?.filter((l) => !l.hidden).length ?? 0} 盏可见灯
          </span>
        ) : (
          <span>尚未渲染</span>
        )}
        {stale && <span className="stale-badge">有未渲染修改（像素解释仍指旧帧）</span>}
      </div>
      <div className="canvas-stage">
        <div className="canvas-box">
          <canvas
            ref={canvasRef}
            width={frame?.width ?? size}
            height={frame?.height ?? size}
            onPointerDown={handleDown}
            onPointerMove={handleMove}
            onPointerUp={handleUp}
            style={{ cursor: objectDragMode ? 'move' : 'crosshair', touchAction: 'none' }}
          />
          {markers.map((m) => {
            if (m.behind || !Number.isFinite(m.sx)) return null;
            const selected = m.light.id === selectedLightId;
            return (
              <div
                key={m.light.id}
                className={`light-marker${selected ? ' selected' : ''}${m.light.hidden ? ' hidden' : ''}${!m.inside ? ' offscreen' : ''}`}
                style={{
                  left: `${(m.sx / size) * 100}%`,
                  top: `${((size - m.sy) / size) * 100}%`,
                }}
                title={`${m.light.name}（拖我只改照明；${m.light.hidden ? '已隐藏，定义保留' : '可见'}）`}
              >
                <span className="light-dot" />
              </div>
            );
          })}
          {pixelMarker && (
            <div className="pixel-marker" style={{ left: `${pixelMarker.left}%`, top: `${pixelMarker.top}%` }} />
          )}
        </div>
      </div>
      <p className="canvas-hint">
        圆点为点光世界位置（空心=已隐藏但定义保留）。拖动圆点只改照明；开启“拖物体”后拖空白处平移网格，
        世界点/法线/可见性随模型矩阵整体重算，绝不把旧几何套到新模型上。点击空白像素查看逐灯解释。
      </p>
    </div>
  );
}

export function translationMatrix(d: Vec3Tuple): Float32Array {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  m[12] = d[0];
  m[13] = d[1];
  m[14] = d[2];
  return m;
}

/** 左乘平移：M' = T(d)·M，返回普通数组（场景存储口径） */
export function prependTranslation(model: number[], d: Vec3Tuple): number[] {
  return Array.from(multiply(translationMatrix(d), new Float32Array(model)));
}
