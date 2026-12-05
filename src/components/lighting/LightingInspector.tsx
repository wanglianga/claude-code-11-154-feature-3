import React from 'react';
import type { LightingFrameResult, LightingPixelInfo, Scene } from '../../raster/types';
import { inspectLightingPixel, wastedFragmentsAt } from '../../raster/lighting';
import { linearToSrgb } from '../../raster/display';

interface Props {
  pixel: { x: number; y: number } | null;
  frame: LightingFrameResult | null;
  scene: Scene;
  frameId: number;
  stale: boolean;
}

const fmt = (v: number): string => (Number.isNaN(v) ? 'NaN' : v.toPrecision(5));
const swatch = (c: { r: number; g: number; b: number }): string =>
  `rgb(${Math.round(linearToSrgb(c.r) * 255)},${Math.round(linearToSrgb(c.g) * 255)},${Math.round(linearToSrgb(c.b) * 255)})`;

export function LightingInspector({ pixel, frame, scene, frameId, stale }: Props): React.ReactElement {
  if (!pixel) return <div className="inspector-empty">点击画布选取一个像素，查看该像素每盏灯的距离、夹角与分量。</div>;
  if (!frame) return <div className="inspector-empty">先渲染一帧。</div>;

  const info: LightingPixelInfo | null = inspectLightingPixel(frame, scene, pixel.x, pixel.y);
  if (!info) {
    return (
      <div className="inspector">
        <div className={`inspector-head${stale ? ' stale' : ''}`}>
          像素 <b>({pixel.x}, {pixel.y})</b> · 解释帧 <b>#{frameId}</b>
        </div>
        <div className="inspector-empty">背景像素：不是任何表面，不发生灯求值。</div>
      </div>
    );
  }

  const wasted = wastedFragmentsAt(frame, pixel.x, pixel.y);
  const visibleLights = scene.lights?.filter((l) => !l.hidden).length ?? 0;

  return (
    <div className="inspector">
      <div className={`inspector-head${stale ? ' stale' : ''}`}>
        <div>
          像素 <b>({pixel.x}, {pixel.y})</b> · 面 {info.faceId} · {info.meshId} · 解释帧 <b>#{frameId}</b>
        </div>
        {stale && <div className="warn">场景已修改但未重渲染：以下解释明确属于旧帧 #{frameId}</div>}
      </div>

      <dl className="trace-grid">
        <dt>世界点 P</dt>
        <dd>({info.worldPos.map(fmt).join(', ')})</dd>
        <dt>世界法线 N</dt>
        <dd>
          {info.normalUndefined
            ? <b className="err-text">插值恰为零向量 → 法线未定义，本像素只给环境项</b>
            : `(${info.normal!.map(fmt).join(', ')})（归一化前长度 ${fmt(info.rawNormalLength)}）`}
        </dd>
        <dt>反照率 a（线性）</dt>
        <dd>({fmt(info.albedo.r)}, {fmt(info.albedo.g)}, {fmt(info.albedo.b)})</dd>
        <dt>环境项 a·ambient</dt>
        <dd>({fmt(info.ambientTerm.r)}, {fmt(info.ambientTerm.g)}, {fmt(info.ambientTerm.b)})</dd>
        <dt>截顶前累加</dt>
        <dd>({fmt(info.rawColor.r)}, {fmt(info.rawColor.g)}, {fmt(info.rawColor.b)})</dd>
        <dt>最终线性 RGB</dt>
        <dd>
          ({fmt(info.finalColor.r)}, {fmt(info.finalColor.g)}, {fmt(info.finalColor.b)})
          <span className="color-swatch" style={{ background: swatch(info.finalColor) }} title="线性 RGB 经 sRGB 编码的色块" />
          <span className="muted"> 无 gamma 工作值，显示时才编码</span>
        </dd>
      </dl>

      <h4 className="inspect-sub">逐灯分解（{info.lights.length} 盏定义，{info.evaluatedLights} 盏实际求和）</h4>
      <div className="trace-list">
        {info.lights.map((l) => (
          <div key={l.lightId} className={`trace-card${l.hidden ? ' outside' : ''}`}>
            <div className="trace-title">
              <span className="face-chip">{l.lightName}</span>
              {l.singular && <span className="status lose">奇点 P=L：贡献 0</span>}
              {l.hidden && <span className="status out">已隐藏：定义保留、不计入求和</span>}
              {!l.singular && !l.hidden && l.ndotl === 0 && <span className="status out">背光/正交：max(N·L,0)=0</span>}
              <span className="color-swatch" style={{ background: swatch(l.rgb) }} title="该灯贡献的线性 RGB" />
            </div>
            <dl className="trace-grid">
              <dt>距离 |L-P| / d²</dt>
              <dd>{fmt(l.distance)} / {fmt(l.distance * l.distance)}</dd>
              <dt>方向 û=(L-P)/d</dt>
              <dd>({l.dir.map(fmt).join(', ')})</dd>
              <dt>夹角项 max(N·û,0)</dt>
              <dd>{fmt(l.ndotl)}</dd>
              <dt>分量 a·I·N·L/d²</dt>
              <dd>({fmt(l.rgb.r)}, {fmt(l.rgb.g)}, {fmt(l.rgb.b)}){l.singular ? '（奇点规则记 0）' : ''}</dd>
            </dl>
          </div>
        ))}
      </div>

      <div className="wasted-box">
        <b>这些工作去了哪里（延迟 vs 前向）</b>
        <p className="muted small">
          本像素最终只对 {visibleLights} 盏可见灯做一次求值。
          {wasted.length > 0
            ? <>另有 <b>{wasted.length}</b> 个被更近面替代的片元曾覆盖此像素；前向管线下它们各自已对全部 {visibleLights} 盏灯算色且无法收回，本延迟管线在这些片元上没有支付任何灯计算。</>
            : '该像素没有落败片元采样（或未落在采样上限内）；全帧过度绘制计数见统计页。'}
        </p>
      </div>
    </div>
  );
}
