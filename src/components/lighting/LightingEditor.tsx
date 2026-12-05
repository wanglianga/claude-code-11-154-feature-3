import React from 'react';
import type { PointLight, RGB, Scene, TriangleMesh, Vec3Tuple } from '../../raster/types';
import { makePointLight } from '../../raster/lightingScenes';
import { NumberField, Section } from '../controls';

interface Props {
  scene: Scene;
  selectedLightId: string | null;
  selectedMeshId: string;
  objectDragMode: boolean;
  onSceneChange: (s: Scene) => void;
  onSelectLight: (id: string | null) => void;
  onSelectMesh: (id: string) => void;
  onToggleDragMode: (v: boolean) => void;
  notify: (msg: string, ok?: boolean) => void;
}

const clampNonNeg = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 0);

export function LightingEditor(props: Props): React.ReactElement {
  const { scene, selectedLightId, selectedMeshId, objectDragMode } = props;
  const lights = scene.lights ?? [];
  const selectedLight = lights.find((l) => l.id === selectedLightId) ?? null;
  const mesh = scene.meshes.find((m) => m.id === selectedMeshId) ?? scene.meshes[0];

  const patchLights = (next: PointLight[]): void => {
    props.onSceneChange({ ...scene, lights: next });
  };

  const updateLight = (id: string, patch: Partial<PointLight>): void => {
    patchLights(lights.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const addLight = (): void => {
    const id = `light-${Date.now().toString(36)}-${lights.length}`;
    const light = makePointLight(id, `点光 ${lights.length + 1}`, [0, 0, -2.5], { r: 3, g: 3, b: 3 });
    patchLights([...lights, light]);
    props.onSelectLight(id);
  };

  const removeLight = (id: string): void => {
    patchLights(lights.filter((l) => l.id !== id));
    if (selectedLightId === id) props.onSelectLight(null);
  };

  const patchAmbient = (ch: keyof RGB, v: number): void => {
    const ambient = { ...(scene.ambient ?? { r: 0, g: 0, b: 0 }), [ch]: Math.max(0, v) };
    props.onSceneChange({ ...scene, ambient });
  };

  const updateMesh = (next: TriangleMesh): void => {
    props.onSceneChange({ ...scene, meshes: scene.meshes.map((m) => (m.id === next.id ? next : m)) });
  };

  const setAlbedo = (vi: number, ch: keyof RGB, v: number): void => {
    if (!mesh) return;
    const val = Math.min(1, Math.max(0, v));
    const vertices = mesh.vertices.map((v, j) =>
      j === vi ? { ...v, color: { ...v.color, [ch]: val } } : v);
    updateMesh({ ...mesh, vertices });
  };

  const nudgeMesh = (axis: 0 | 1 | 2, delta: number): void => {
    if (!mesh) return;
    const t: Vec3Tuple = [0, 0, 0];
    t[axis] = delta;
    // 直接在模型矩阵左乘平移，保证世界点/法线按新矩阵整体重算（法线矩阵重新取逆转置）
    const m = new Float32Array(16);
    m[0] = m[5] = m[10] = m[15] = 1;
    m[12] = t[0]; m[13] = t[1]; m[14] = t[2];
    const cur = new Float32Array(mesh.modelMatrix);
    const out = new Float32Array(16);
    for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += m[k * 4 + row] * cur[col * 4 + k];
      out[col * 4 + row] = sum;
    }
    updateMesh({ ...mesh, modelMatrix: Array.from(out) });
  };

  return (
    <div className="editor">
      <Section title="环境光（线性 RGB，逐通道乘反照率）">
        <div className="grid3">
          {(['r', 'g', 'b'] as const).map((ch) => (
            <NumberField key={ch} label={`环境 ${ch.toUpperCase()}`} step={0.05} min={0}
              value={scene.ambient?.[ch] ?? 0} onChange={(v) => patchAmbient(ch, v)} />
          ))}
        </div>
      </Section>

      <Section
        title={`点光源（${lights.length} 盏，隐藏 ${lights.filter((l) => l.hidden).length} 盏）`}
        extra={<button onClick={addLight}>+ 新增点光</button>}
      >
        <div className="light-list">
          {lights.map((l) => (
            <div key={l.id} className={`light-row${l.id === selectedLightId ? ' selected' : ''}${l.hidden ? ' hidden-row' : ''}`}>
              <button className="light-select" onClick={() => props.onSelectLight(l.id)} title="选中并在画布高亮">
                {l.name}
                {l.hidden && <span className="tag">隐藏·定义保留</span>}
              </button>
              <label className="check small">
                <input type="checkbox" checked={!l.hidden}
                  onChange={(e) => updateLight(l.id, { hidden: !e.target.checked })} />
                参与着色
              </label>
              <button onClick={() => removeLight(l.id)}>删除</button>
            </div>
          ))}
        </div>

        {selectedLight && (
          <div className="light-edit">
            <input
              value={selectedLight.name}
              onChange={(e) => updateLight(selectedLight.id, { name: e.target.value })}
            />
            <div className="grid3">
              {(['x', 'y', 'z'] as const).map((ax, i) => (
                <NumberField key={ax} label={`灯位 L ${ax.toUpperCase()}`} step={0.1}
                  value={selectedLight.pos[i]}
                  onChange={(v) => {
                    const pos: Vec3Tuple = [...selectedLight.pos] as Vec3Tuple;
                    pos[i] = v;
                    updateLight(selectedLight.id, { pos });
                  }} />
              ))}
            </div>
            <div className="grid3">
              {(['r', 'g', 'b'] as const).map((ch) => (
                <NumberField key={ch} label={`强度 I ${ch.toUpperCase()}（≥0，可>1）`} step={0.5} min={0}
                  value={selectedLight.intensity[ch]}
                  onChange={(v) => updateLight(selectedLight.id, {
                    intensity: { ...selectedLight.intensity, [ch]: clampNonNeg(v) },
                  })} />
              ))}
            </div>
            <p className="muted small">
              强度为线性 RGB、允许超过 1，最终逐通道截顶到 [0,1]；拖动画布圆点与编辑灯位等价，只改照明。
            </p>
          </div>
        )}
      </Section>

      <Section title="物体（拖物体同时改变世界点/法线与可见性）">
        <select value={mesh?.id ?? ''} onChange={(e) => props.onSelectMesh(e.target.value)}>
          {scene.meshes.map((m) => (
            <option key={m.id} value={m.id}>{m.name}（{m.indices.length / 3} 面）</option>
          ))}
        </select>
        <div className="row-actions">
          <label className="check">
            <input type="checkbox" checked={mesh?.visible ?? false}
              onChange={(e) => mesh && updateMesh({ ...mesh, visible: e.target.checked })} />
            可见
          </label>
          <label className="check">
            <input type="checkbox" checked={objectDragMode}
              onChange={(e) => props.onToggleDragMode(e.target.checked)} />
            拖物体模式（画布空白处平移该网格）
          </label>
        </div>
        <div className="camera-nudge">
          <span>平移：</span>
          {([0, 1, 2] as const).map((axis) => (
            <React.Fragment key={axis}>
              <button onClick={() => nudgeMesh(axis, -0.2)}>{['−X', '−Y', '−Z'][axis]}</button>
              <button onClick={() => nudgeMesh(axis, 0.2)}>{['+X', '+Y', '+Z'][axis]}</button>
            </React.Fragment>
          ))}
        </div>
        {mesh && (
          <div className="vertex-list">
            <div className="muted small">线性 RGB 反照率 a（前 {Math.min(8, mesh.vertices.length)} 个顶点，[0,1]）</div>
            {mesh.vertices.slice(0, 8).map((vtx, vi) => (
              <div className="vertex-row" key={vi}>
                <span className="mono">v{vi} n=({vtx.normal?.map((x) => x.toFixed(2)).join(',') ?? '缺法线'})</span>
                {(['r', 'g', 'b'] as const).map((ch) => (
                  <input key={ch} type="number" min={0} max={1} step={0.05} value={vtx.color[ch]}
                    onChange={(e) => setAlbedo(vi, ch, parseFloat(e.target.value) || 0)} />
                ))}
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
