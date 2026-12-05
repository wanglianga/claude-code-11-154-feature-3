import React from 'react';
import type { LightingFrameResult } from '../../raster/types';
import { StatRow } from '../controls';

const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(3)} MiB`;

export function LightingStats({ frame }: { frame: LightingFrameResult | null }): React.ReactElement {
  if (!frame) return <div className="inspector-empty">渲染后显示本帧延迟管线计数。</div>;
  return (
    <div className="stats">
      <StatRow label="Z 胜出（写/改写几何缓冲）" value={frame.zWinCount.toLocaleString()}
        hint="远→近提交时含大量改写；首写只发生一次/像素" />
      <StatRow label="首写像素 / Z 落败片元" value={`${frame.firstWrites.toLocaleString()} / ${frame.zLoseCount.toLocaleString()}`}
        hint="最终可见像素数；落败=通过覆盖但被更近面替代" />
      <StatRow label="过度绘制片元（与提交序无关）" value={frame.overdrawnFragments.toLocaleString()}
        hint="zWin+zLose−首写；前向管线下这些片元的灯计算全部收不回" />
      <StatRow label="真实灯求值次数" value={frame.lightEvaluations.toLocaleString()}
        hint="延迟管线：仅最终可见像素 × 可见灯数" />
      <StatRow label="前向方案会浪费的灯求值" value={frame.forwardWastedEvaluations.toLocaleString()}
        hint="过度绘制片元 × 可见灯数；本管线并未实际支付" />
      <StatRow label="隐藏灯（定义保留）" value={frame.hiddenLightCount} />
      <StatRow label="零法线像素（只给环境项）" value={frame.undefinedNormalPixels} />
      <StatRow label="奇点 P=L（像素,灯）对" value={frame.singularPairs} hint="这些灯在这些像素按贡献 0 处理" />
      <StatRow label="截顶通道数" value={frame.clampedChannels} hint="逐通道超过 1 被夹回 [0,1] 的次数" />
      <div className="stat-subhead">字节核算（构建与维护均计入）</div>
      <StatRow label="几何缓冲 G-buffer" value={mb(frame.geometryBytes)}
        hint="世界点+法线+反照率各3f32、面号/mesh 各i32、深度f32 = 48B/像素" />
      <StatRow label="第二遍临时工作集" value={`${frame.scratchBytes} B`} hint="逐像素复用，按峰值一份计" />
      <StatRow label="第一遍遍历结构" value={mb(frame.traversalBytes)} hint="携带世界属性的屏幕片段数组" />
      <StatRow label="常驻峰值合计" value={mb(frame.residentBytes)} hint="颜色帧 + 几何缓冲 + 遍历结构" />
      <StatRow label="候选样本测试 / 裁剪片段" value={`${frame.candidateTests.toLocaleString()} / ${frame.clippedPieceCount}`} />
      <StatRow label="退化 / 背面剔除" value={`${frame.degenerateCount} / ${frame.backFaceCount}`} />
      <StatRow label="渲染耗时" value={`${frame.elapsedMs.toFixed(2)} ms`} />
    </div>
  );
}
