// 纯 Node 性能核查（不涉及 DOM）：node --experimental-strip-types scripts/perf-check.ts
import { renderFrame } from '../src/raster/rasterizer.ts';
import { buildScatteredScene, buildOverlapScene, buildNearClipScene } from '../src/raster/scenes.ts';

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

for (const [name, build] of [
  ['1000 分散小面', buildScatteredScene],
  ['1000 斜细长面+大重叠', buildOverlapScene],
] as const) {
  const scene = build();
  console.log(`\n== ${name}（${scene.resolution}×${scene.resolution}，面数 ${scene.meshes[0].faceIds!.length}）==`);
  for (const strategy of ['direct-bbox', 'tiled-bin'] as const) {
    const f = renderFrame(scene, strategy, 1);
    console.log(
      strategy.padEnd(11),
      `耗时 ${f.elapsedMs.toFixed(1).padStart(7)} ms | 候选测试 ${fmt(f.candidateTests).padStart(12)} |`,
      `分箱引用 ${fmt(f.binReferences).padStart(10)} | 写深度 ${fmt(f.depthWrites).padStart(9)} |`,
      `整块排除 ${fmt(f.tileStats.reduce((s, t) => s + t.blockRejects, 0)).padStart(8)} |`,
      `常驻 ${(f.residentBytes / 1048576).toFixed(2)} MiB`,
    );
  }
  // 等价性核查
  const a = renderFrame(scene, 'direct-bbox', 2);
  const b = renderFrame(scene, 'tiled-bin', 2);
  let mismatch = 0;
  for (let i = 0; i < a.faceIdBuffer.length; i++) if (a.faceIdBuffer[i] !== b.faceIdBuffer[i]) mismatch++;
  console.log('两策略面号缓冲不一致像素数:', mismatch, '| 写深度差:', Math.abs(a.depthWrites - b.depthWrites));
}

const near = buildNearClipScene();
const fn = renderFrame(near, 'direct-bbox', 3);
console.log('\n== 穿越近面 ==');
console.log('面 0 裁剪片段数:', fn.piecesPerFace.get(0), '| 写深度:', fn.depthWrites, '| 退化/背面:', fn.degenerateCount, '/', fn.backFaceCount);
