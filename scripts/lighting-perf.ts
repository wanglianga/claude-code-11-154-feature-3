// 多光源延迟管线 Node 性能核查（无 DOM）：
//   ./node_modules/.bin/vite-node scripts/lighting-perf.ts
// 规定场景：512² 视图、20 片重叠三角、64 盏点光，远→近 / 近→远两个提交序。
import { renderLightingFrame } from '../src/raster/lighting.ts';
import {
  buildOverdrawBenchmark,
  buildSlantedPlaneScene,
  buildFormulaExampleScene,
  buildZeroNormalScene,
} from '../src/raster/lightingScenes.ts';
import { inspectLightingPixel } from '../src/raster/lighting.ts';

const fmt = (n: number): string => n.toLocaleString('en-US');
const mib = (n: number): string => (n / 1048576).toFixed(2);

console.log('== 双提交序基准：512² / 20 重叠三角 / 64 点光（单条延迟管线）==');
const frames = [];
for (const order of ['far-to-near', 'near-to-far'] as const) {
  const scene = buildOverdrawBenchmark(order);
  const f = renderLightingFrame(scene, 1);
  frames.push(f);
  console.log(
    order.padEnd(12),
    `耗时 ${f.elapsedMs.toFixed(1).padStart(7)} ms | Z胜出 ${fmt(f.zWinCount).padStart(10)} | 首写 ${fmt(f.firstWrites).padStart(8)} |`,
    `Z落败 ${fmt(f.zLoseCount).padStart(10)} | 过度绘制 ${fmt(f.overdrawnFragments).padStart(10)} |`,
    `真实灯求值 ${fmt(f.lightEvaluations).padStart(10)} | 前向浪费 ${fmt(f.forwardWastedEvaluations).padStart(11)}`,
  );
  console.log(
    ' '.repeat(12),
    `几何缓冲 ${mib(f.geometryBytes).padStart(6)} MiB | 临时 ${f.scratchBytes} B | 遍历结构 ${mib(f.traversalBytes).padStart(6)} MiB |`,
    `常驻峰值 ${mib(f.residentBytes).padStart(6)} MiB | 奇点对 ${f.singularPairs} | 截顶通道 ${f.clampedChannels}`,
  );
}

// 两序最终像素必须逐通道相同
const [far, near] = frames;
let maxDiff = 0;
for (let i = 0; i < far.colorBuffer.length; i++) maxDiff = Math.max(maxDiff, Math.abs(far.colorBuffer[i] - near.colorBuffer[i]));
let faceDiff = 0;
for (let i = 0; i < far.gbuffer.faceId.length; i++) if (far.gbuffer.faceId[i] !== near.gbuffer.faceId[i]) faceDiff++;
console.log('\n两序最终像素最大通道差:', maxDiff.toExponential(2), '| 面号缓冲不一致像素:', faceDiff,
  '| 过度绘制相等:', far.overdrawnFragments === near.overdrawnFragments);

// 教学小例端到端
const ex = buildFormulaExampleScene();
const ef = renderLightingFrame(ex, 2);
const info = inspectLightingPixel(ef, ex, 127, 127)!;
console.log('\n== 公式小例 255 视图正中像素 ==');
console.log('最终线性 RGB:', info.finalColor, '（期望 0.275/0.55/0.825）');
console.log('奇点灯记录:', info.lights.find((l) => l.lightId === 'l-singular'));

const sl = renderLightingFrame(buildSlantedPlaneScene(), 3);
console.log('\n== 非均匀缩放斜面 ==');
console.log('截顶通道:', sl.clampedChannels, '| 前景像素:', sl.firstWrites, '| 灯求值:', sl.lightEvaluations);

const zn = renderLightingFrame(buildZeroNormalScene(), 4);
console.log('\n== 质心零法线 ==');
console.log('法线未定义像素数:', zn.undefinedNormalPixels, '（期望 ≥1，这些像素只拿环境项）');
