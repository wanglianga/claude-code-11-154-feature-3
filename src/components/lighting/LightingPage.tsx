import React, { useEffect, useRef, useState } from 'react';
import { LightingCanvas, prependTranslation } from './LightingCanvas';
import { LightingEditor } from './LightingEditor';
import { LightingInspector } from './LightingInspector';
import { LightingStats } from './LightingStats';
import { LightingBenchmark } from './LightingBenchmark';
import { StoragePanel } from '../StoragePanel';
import { renderLightingFrame } from '../../raster/lighting';
import {
  buildFormulaExampleScene,
  buildLightingPlayground,
  buildOverdrawBenchmark,
  buildSlantedPlaneScene,
  buildZeroNormalScene,
} from '../../raster/lightingScenes';
import { runLightingValidations, type ValidationCase } from '../../raster/validation';
import { exportLightingPng } from '../../raster/display';
import { listSavedScenes, isValidScene } from '../../raster/storage';
import type { LightingFrameResult, SavedScene, Scene, Vec3Tuple } from '../../raster/types';

type Tab = 'edit' | 'inspect' | 'stats' | 'validate' | 'storage';

const PRESETS: Array<[string, () => Scene]> = [
  ['交互游乐场', buildLightingPlayground],
  ['非均匀缩放斜面', buildSlantedPlaneScene],
  ['公式小例+奇点', buildFormulaExampleScene],
  ['质心零法线', buildZeroNormalScene],
  ['基准：远→近', () => buildOverdrawBenchmark('far-to-near')],
  ['基准：近→远', () => buildOverdrawBenchmark('near-to-far')],
];

export function LightingPage(): React.ReactElement {
  const [scene, setScene] = useState<Scene>(() => buildLightingPlayground());
  const [frame, setFrame] = useState<LightingFrameResult | null>(null);
  const [selectedPixel, setSelectedPixel] = useState<{ x: number; y: number } | null>(null);
  const [selectedLightId, setSelectedLightId] = useState<string | null>(null);
  const [selectedMeshId, setSelectedMeshId] = useState<string>(() => scene.meshes[0]?.id ?? '');
  const [objectDragMode, setObjectDragMode] = useState(false);
  const [tab, setTab] = useState<Tab>('edit');
  const [stale, setStale] = useState(false);
  const [autoRender, setAutoRender] = useState(true);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const [validations, setValidations] = useState<ValidationCase[]>([]);
  const frameSeq = useRef(0);
  const autoTimer = useRef<number | null>(null);

  const notify = (msg: string, ok = true): void => {
    setToast({ msg, ok });
    window.setTimeout(() => setToast(null), 3600);
  };

  const doRender = (next: Scene): void => {
    try {
      frameSeq.current += 1;
      const f = renderLightingFrame(next, frameSeq.current);
      setFrame(f);
      setStale(false);
    } catch (e) {
      frameSeq.current -= 1;
      notify(`渲染被拒绝：${e instanceof Error ? e.message : String(e)}`, false);
    }
  };

  const updateScene = (next: Scene): void => {
    setScene(next);
    setStale(true);
    if (autoRender) {
      if (autoTimer.current) window.clearTimeout(autoTimer.current);
      autoTimer.current = window.setTimeout(() => doRender(next), 120);
    }
  };

  // 首次挂载先渲染一帧
  useEffect(() => {
    doRender(scene);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadPreset = (builder: () => Scene): void => {
    const s = builder();
    setScene(s);
    setSelectedPixel(null);
    setSelectedLightId(null);
    setSelectedMeshId(s.meshes[0]?.id ?? '');
    setStale(true);
    doRender(s);
  };

  const handleDragLight = (lightId: string, worldPos: Vec3Tuple): void => {
    const lights = (scene.lights ?? []).map((l) => (l.id === lightId ? { ...l, pos: worldPos } : l));
    updateScene({ ...scene, lights });
  };

  const handleDragObject = (delta: Vec3Tuple, baseModel: number[]): void => {
    const meshes = scene.meshes.map((m) =>
      m.id === selectedMeshId ? { ...m, modelMatrix: prependTranslation(baseModel, delta) } : m);
    updateScene({ ...scene, meshes });
  };

  const restore = (rec: SavedScene): void => {
    setScene(rec.scene);
    setSelectedPixel(rec.selectedPixel ?? null);
    setSelectedMeshId(rec.scene.meshes[0]?.id ?? '');
    setStale(true);
    doRender(rec.scene);
    setTab('inspect');
  };

  // 挂载时若已有同库保存记录，给出提示但不强制覆盖当前预设
  useEffect(() => {
    listSavedScenes()
      .then((items) => {
        const rec = items[0];
        if (rec && isValidScene(rec.scene) && rec.scene.lights) notify(`检测到含灯光的保存「${rec.name}」，可在保存/恢复标签载入`);
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inspectorScene = scene;

  return (
    <div className="lighting-page">
      <div className="preset-row">
        {PRESETS.map(([name, builder]) => (
          <button key={name} onClick={() => loadPreset(builder)}>{name}</button>
        ))}
        <span className="spacer" />
        <label className="check">
          <input type="checkbox" checked={autoRender} onChange={(e) => setAutoRender(e.target.checked)} />
          自动渲染
        </label>
        <button className="primary" onClick={() => doRender(scene)}>渲染一帧</button>
        <button disabled={!frame} onClick={() => frame && exportLightingPng(frame)}>导出线性颜色 PNG</button>
      </div>

      <div className="main">
        <div className="left-pane">
          <LightingCanvas
            scene={scene}
            frame={frame}
            selectedPixel={selectedPixel}
            selectedLightId={selectedLightId}
            selectedMeshId={selectedMeshId}
            objectDragMode={objectDragMode}
            stale={stale}
            onPickPixel={(x, y) => {
              setSelectedPixel({ x, y });
              setTab('inspect');
            }}
            onDragLight={handleDragLight}
            onDragObject={handleDragObject}
            onDragEnd={() => undefined}
          />
          <p className="canvas-hint">
            单条延迟管线：第一遍只写 Z 与几何缓冲（世界 P / 插值法线 / 反照率），第二遍仅对最终可见像素逐灯求值；
            被遮住的片元不花灯计算，代价是每像素多存 48 字节几何属性。
          </p>
        </div>

        <aside className="right-pane">
          <nav className="tabs">
            {([
              ['edit', '点灯/物体编辑'],
              ['inspect', '像素逐灯解释'],
              ['stats', '计数/基准'],
              ['validate', '内置验证'],
              ['storage', '保存/恢复'],
            ] as Array<[Tab, string]>).map(([key, label]) => (
              <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}</button>
            ))}
          </nav>
          <div className="tab-body">
            {tab === 'edit' && (
              <LightingEditor
                scene={scene}
                selectedLightId={selectedLightId}
                selectedMeshId={selectedMeshId}
                objectDragMode={objectDragMode}
                onSceneChange={updateScene}
                onSelectLight={setSelectedLightId}
                onSelectMesh={setSelectedMeshId}
                onToggleDragMode={setObjectDragMode}
                notify={notify}
              />
            )}
            {tab === 'inspect' && (
              <LightingInspector
                pixel={selectedPixel}
                frame={frame}
                scene={inspectorScene}
                frameId={frame?.frameId ?? 0}
                stale={stale}
              />
            )}
            {tab === 'stats' && (
              <>
                <LightingStats frame={frame} />
                <LightingBenchmark />
              </>
            )}
            {tab === 'validate' && (
              <div className="validate">
                <button className="primary" onClick={() => setValidations(runLightingValidations())}>
                  运行光照内置数值验证
                </button>
                <ul className="validation-list">
                  {validations.map((v) => (
                    <li key={v.name} className={v.pass ? 'pass' : 'fail'}>
                      <b>{v.pass ? '✓' : '✗'} {v.name}</b>
                      <span className="muted">{v.detail}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {tab === 'storage' && (
              <StoragePanel scene={scene} frameId={frame?.frameId ?? 0}
                selectedPixel={selectedPixel} onRestore={restore} notify={notify} />
            )}
          </div>
        </aside>
      </div>

      {toast && <div className={`toast ${toast.ok ? 'ok' : 'err'}`}>{toast.msg}</div>}
    </div>
  );
}
