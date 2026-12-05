import React, { useState } from 'react';
import { renderLightingFrame } from '../../raster/lighting';
import { buildOverdrawBenchmark } from '../../raster/lightingScenes';
import type { LightingFrameResult } from '../../raster/types';

interface Row {
  order: string;
  zWin: number;
  firstWrites: number;
  zLose: number;
  overdrawn: number;
  lightEval: number;
  forwardWasted: number;
  geometryBytes: number;
  scratchBytes: number;
  residentBytes: number;
  elapsedMs: number;
}

/**
 * 规定基准：512²、20 片重叠三角、64 灯，远→近 / 近→远两个提交序各跑完整管线。
 * 不预排序、不漏贡献：两序几何/灯定义相同，仅 mesh 顺序相反，最终像素必须逐通道相同。
 */
export function LightingBenchmark(): React.ReactElement {
  const [rows, setRows] = useState<Row[]>([]);
  const [pixelDiff, setPixelDiff] = useState<number | null>(null);
  const [running, setRunning] = useState(false);

  const run = async (): Promise<void> => {
    setRunning(true);
    setRows([]);
    setPixelDiff(null);
    await new Promise((r) => setTimeout(r, 30));
    const farScene = buildOverdrawBenchmark('far-to-near');
    const nearScene = buildOverdrawBenchmark('near-to-far');
    const far = renderLightingFrame(farScene, 1);
    const near = renderLightingFrame(nearScene, 2);
    let diff = 0;
    for (let i = 0; i < far.colorBuffer.length; i++) {
      diff = Math.max(diff, Math.abs(far.colorBuffer[i] - near.colorBuffer[i]));
    }
    setPixelDiff(diff);
    setRows([toRow('远→近（远面先交，近面改写 Z）', far), toRow('近→远（近面先交，远面 Z 落败）', near)]);
    setRunning(false);
  };

  return (
    <div className="bench">
      <button className="primary" onClick={run} disabled={running}>
        {running ? '基准运行中（512²/20 面/64 灯 ×2）…' : '运行双提交序光照基准'}
      </button>
      {rows.length > 0 && (
        <>
          <table className="bench-table">
            <thead>
              <tr>
                <th>提交序</th><th>Z 胜出</th><th>首写</th><th>Z 落败</th>
                <th>过度绘制</th><th>真实灯求值</th><th>前向浪费</th><th>G 缓冲</th><th>临时 B</th><th>常驻</th><th>耗时</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.order}>
                  <td>{r.order}</td>
                  <td>{r.zWin.toLocaleString()}</td>
                  <td>{r.firstWrites.toLocaleString()}</td>
                  <td>{r.zLose.toLocaleString()}</td>
                  <td>{r.overdrawn.toLocaleString()}</td>
                  <td>{r.lightEval.toLocaleString()}</td>
                  <td>{r.forwardWasted.toLocaleString()}</td>
                  <td>{(r.geometryBytes / 1048576).toFixed(2)} MiB</td>
                  <td>{r.scratchBytes}</td>
                  <td>{(r.residentBytes / 1048576).toFixed(2)} MiB</td>
                  <td>{r.elapsedMs.toFixed(1)} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={pixelDiff !== null && pixelDiff < 1e-6 ? 'pass-text' : 'error-text'}>
            两序最终像素最大通道差 = {pixelDiff?.toExponential(2)}
            {pixelDiff !== null && pixelDiff < 1e-6 ? '（逐像素相同 ✓）' : '（不一致 ✗）'}
          </p>
          <p className="muted small">
            读法：远→近时 Z 胜出含大量改写、落败为 0；近→远时近面一次胜出、远面全部落败。
            过度绘制片元与真实灯求值两序相同——延迟管线只给最终可见像素算灯，
            “前向浪费”行展示若改用前向管线会在被遮片元上多付的灯求值（本管线未支付）。
          </p>
        </>
      )}
    </div>
  );
}

function toRow(order: string, f: LightingFrameResult): Row {
  return {
    order,
    zWin: f.zWinCount,
    firstWrites: f.firstWrites,
    zLose: f.zLoseCount,
    overdrawn: f.overdrawnFragments,
    lightEval: f.lightEvaluations,
    forwardWasted: f.forwardWastedEvaluations,
    geometryBytes: f.geometryBytes,
    scratchBytes: f.scratchBytes,
    residentBytes: f.residentBytes,
    elapsedMs: f.elapsedMs,
  };
}
