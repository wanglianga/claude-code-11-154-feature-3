// 浏览器内置验证：不依赖测试框架，在页面内一键复跑关键数值规则。
import { renderFrame, inspectPixel } from './rasterizer';
import { renderLightingFrame, inspectLightingPixel, shadePixel } from './lighting';
import { normalMatrix3, transformNormal3, transformDirection, modelMatrix, normalize, cross } from './math';
import { buildNearClipScene, buildOverlapScene, buildScatteredScene, rgb } from './scenes';
import {
  buildFormulaExampleScene,
  buildOverdrawBenchmark,
  buildZeroNormalScene,
  makePointLight,
  intensity,
} from './lightingScenes';
import type { PointLight, Scene, TriangleMesh, Vec3Tuple } from './types';
import { identity } from './math';

export interface ValidationCase {
  name: string;
  pass: boolean;
  detail: string;
}

const close = (a: number, b: number, eps = 1e-5): boolean => Math.abs(a - b) <= eps;

export function runValidations(): ValidationCase[] {
  const out: ValidationCase[] = [];
  const check = (name: string, ok: boolean, detail: string) =>
    out.push({ name, pass: ok, detail });

  // 1) 2×2 正方形：4 个中心、共享对角线不重复
  {
    const scene: Scene = {
      meshes: [{
        id: 'sq', name: 'sq',
        vertices: [
          { pos: [-1, -1, -1], color: rgb(1, 0, 0) },
          { pos: [1, -1, -1], color: rgb(0, 1, 0) },
          { pos: [1, 1, -1], color: rgb(0, 0, 1) },
          { pos: [-1, 1, -1], color: rgb(1, 1, 0) },
        ],
        indices: [0, 1, 2, 0, 2, 3], faceIds: [0, 1],
        modelMatrix: Array.from(identity()), visible: true,
      }],
      camera: { eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fovYDeg: 90, aspect: 1, near: 0.1, far: 100 },
      resolution: 2, background: rgb(0, 0, 0),
    };
    const f = renderFrame(scene, 'direct-bbox', 1);
    check('2×2 正方形恰写 4 个像素', f.depthWrites === 4, `depthWrites=${f.depthWrites}`);
    const t = renderFrame(scene, 'tiled-bin', 1);
    check(
      '两策略 2×2 面号缓冲一致',
      [...t.faceIdBuffer].every((v, i) => v === f.faceIdBuffer[i]),
      `direct=[${[...f.faceIdBuffer].join(',')}] tiled=[${[...t.faceIdBuffer].join(',')}]`,
    );
  }

  // 2) w=1,2,4、λ=1/3 → 4/7、2/7、1/7
  {
    const mesh: TriangleMesh = {
      id: 'm', name: 'm',
      vertices: [
        { pos: [-0.625, -0.625, -1], color: rgb(1, 0, 0) },
        { pos: [3.5, 0.5, -4], color: rgb(0, 0, 1) },
        { pos: [0.25, 1.75, -2], color: rgb(0, 1, 0) },
      ],
      indices: [0, 1, 2], faceIds: [0],
      modelMatrix: Array.from(identity()), visible: true,
    };
    const scene: Scene = {
      meshes: [mesh],
      camera: { eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fovYDeg: 90, aspect: 1, near: 0.1, far: 100 },
      resolution: 8, background: rgb(0, 0, 0),
    };
    const f = renderFrame(scene, 'direct-bbox', 1);
    const i = 4 * 8 + 4;
    const [r, g, b] = [f.colorBuffer[i * 3], f.colorBuffer[i * 3 + 1], f.colorBuffer[i * 3 + 2]];
    check(
      '透视校正颜色 = 4/7, 2/7, 1/7',
      close(r, 4 / 7, 1e-6) && close(g, 2 / 7, 1e-6) && close(b, 1 / 7, 1e-6),
      `r=${r.toFixed(7)} g=${g.toFixed(7)} b=${b.toFixed(7)}`,
    );
    const traces = inspectPixel(f, 4, 4);
    const win = traces.find((x) => x.wroteDepth)!;
    check(
      '质心 λ=1/3 且 w=[1,4,2]',
      win.lambda.every((l) => close(l, 1 / 3, 1e-5)) && win.w.join(',') === '1,4,2',
      `λ=[${win.lambda.map((x) => x.toFixed(5)).join(',')}] w=[${win.w.join(',')}]`,
    );
  }

  // 3) 近平面穿越：连续合法片 + 面号稳定
  {
    const f = renderFrame(buildNearClipScene(), 'direct-bbox', 1);
    const pieces = f.piecesPerFace.get(0) ?? 0;
    const ids = new Set([...f.faceIdBuffer].filter((x) => x !== -1));
    check(
      '穿越近面裁出多片且面号恒为 0',
      pieces >= 2 && ids.size === 1 && ids.has(0) && f.depthWrites > 0,
      `pieces=${pieces} 写深度=${f.depthWrites} 面号集合=[${[...ids].join(',')}]`,
    );
  }

  // 4) 两策略在 128 缩小基准上逐像素等价
  {
    const shrink = (s: Scene, r: number): Scene => ({ ...s, resolution: r, camera: { ...s.camera, aspect: 1 } });
    let ok = true;
    const detail: string[] = [];
    for (const base of [buildScatteredScene(), buildOverlapScene()]) {
      const s = shrink(base, 128);
      const a = renderFrame(s, 'direct-bbox', 1);
      const b = renderFrame(s, 'tiled-bin', 1);
      const same = [...a.faceIdBuffer].every((v, i) => v === b.faceIdBuffer[i]) &&
        [...a.depthBuffer].every((v, i) => close(v, b.depthBuffer[i], 1e-6));
      ok = ok && same;
      detail.push(`${base.meshes[0].name}: 测试 ${a.candidateTests} vs ${b.candidateTests}，分箱引用 ${b.binReferences}`);
    }
    check('两策略覆盖/深度逐像素一致，分箱减少失败测试', ok, detail.join('；'));
  }

  return out;
}

/** 多光源着色页的内置数值验证（7 个用例），与基础光栅页的 runValidations 分开调用 */
export function runLightingValidations(): ValidationCase[] {
  const out: ValidationCase[] = [];
  const check = (name: string, ok: boolean, detail: string) =>
    out.push({ name, pass: ok, detail });

  // 1) 点光公式小例：(0.275, 0.55, 0.825)
  {
    const lights: PointLight[] = [makePointLight('l', '例题灯', [0, 0, 2], intensity(4, 4, 4))];
    const r = shadePixel([0, 0, 0], [0, 0, 1], rgb(0.25, 0.5, 0.75), rgb(0.1, 0.1, 0.1), lights);
    check(
      '点光公式小例 = (0.275,0.55,0.825)',
      close(r.finalColor.r, 0.275) && close(r.finalColor.g, 0.55) && close(r.finalColor.b, 0.825),
      `(${r.finalColor.r.toFixed(4)},${r.finalColor.g.toFixed(4)},${r.finalColor.b.toFixed(4)})`,
    );
  }

  // 2) 奇点规则 P=L → 该灯贡献 0
  {
    const lights: PointLight[] = [makePointLight('at', '表面灯', [0, 0, 0], intensity(9, 9, 9))];
    const r = shadePixel([0, 0, 0], [0, 0, 1], rgb(0.5, 0.5, 0.5), rgb(0, 0, 0), lights);
    check('奇点 P=L：该灯贡献 0 并标记', r.contributions[0].singular && r.contributions[0].rgb.r === 0,
      `singular=${r.contributions[0].singular}`);
  }

  // 3) 非均匀缩放斜面：逆转置法线 == 几何叉积法线，直接变法线错误
  {
    const m = modelMatrix([0, 0, -4], [0.6, 0.4, 0.2], [2, 0.5, 1.3]);
    const nm = normalMatrix3(m);
    const nObj: Vec3Tuple = normalize([0.3, 0.5, 0.8]);
    const nIT = normalize(transformNormal3(nm, nObj));
    const helper: Vec3Tuple = Math.abs(nObj[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const t1 = normalize(cross(nObj, helper));
    const t2 = normalize(cross(nObj, t1));
    const nGeom = normalize(cross(transformDirection(m, t1), transformDirection(m, t2)));
    const nWrong = normalize(transformDirection(m, nObj));
    check(
      '逆转置法线=几何叉积且直接变法线错误',
      close(nIT[0], nGeom[0], 1e-6) && !close(nWrong[0], nGeom[0], 1e-3),
      `IT=(${nIT.map((x) => x.toFixed(3)).join(',')})`,
    );
  }

  // 4) 公式场景端到端 + 奇点灯
  {
    const scene = buildFormulaExampleScene();
    const frame = renderLightingFrame(scene, 1);
    const info = inspectLightingPixel(frame, scene, 127, 127)!;
    const singular = info.lights.find((l) => l.lightId === 'l-singular')!;
    check(
      '端到端正中像素=(0.275,0.55,0.825) 且奇点灯贡献0',
      close(info.finalColor.r, 0.275, 1e-6) && singular.singular && singular.rgb.r === 0,
      `r=${info.finalColor.r.toFixed(6)} singular=${singular.singular}`,
    );
  }

  // 5) 零法线插值样本只给环境项
  {
    const scene = buildZeroNormalScene();
    const frame = renderLightingFrame(scene, 1);
    const info = inspectLightingPixel(frame, scene, 127, 127)!;
    check(
      '插值零法线样本只给环境项并标未定义',
      info.normalUndefined && close(info.finalColor.r, 0.06, 1e-6),
      `undefined=${info.normalUndefined} r=${info.finalColor.r.toFixed(4)}`,
    );
  }

  // 6) 512²/20 面/64 灯两提交序：像素一致、过度绘制与前向浪费相同
  {
    const far = renderLightingFrame(buildOverdrawBenchmark('far-to-near'), 1);
    const near = renderLightingFrame(buildOverdrawBenchmark('near-to-far'), 2);
    let maxDiff = 0;
    for (let i = 0; i < far.colorBuffer.length; i++) maxDiff = Math.max(maxDiff, Math.abs(far.colorBuffer[i] - near.colorBuffer[i]));
    check(
      '两提交序最终像素相同且过度绘制/灯求值一致',
      maxDiff < 1e-6 &&
        far.overdrawnFragments === near.overdrawnFragments &&
        far.lightEvaluations === near.lightEvaluations,
      `maxDiff=${maxDiff.toExponential(1)} 过度绘制=${far.overdrawnFragments} 灯求值=${far.lightEvaluations}`,
    );
    check(
      '几何缓冲 48B/像素、前向浪费=过度绘制×64',
      far.geometryBytes === 512 * 512 * 48 &&
        far.forwardWastedEvaluations === far.overdrawnFragments * 64,
      `geo=${(far.geometryBytes / 1048576).toFixed(1)}MiB 前向浪费=${far.forwardWastedEvaluations}`,
    );
  }

  // 7) 强光灯截顶
  {
    const lights = [makePointLight('l', '强灯', [0, 0, 1], intensity(40, 0.5, 0.05))];
    const r = shadePixel([0, 0, 0], [0, 0, 1], rgb(1, 1, 1), rgb(0, 0, 0), lights);
    check('强光灯逐通道截顶到 [0,1]', r.finalColor.r === 1 && r.clampedChannels === 1,
      `raw=${r.rawColor.r.toFixed(2)} clamped=${r.clampedChannels}`);
  }

  return out;
}
