import { describe, expect, it } from 'vitest';
import {
  normalMatrix3,
  transformNormal3,
  transformDirection,
  modelMatrix,
  identity,
  normalize,
  cross,
} from './math';
import {
  renderLightingFrame,
  shadePixel,
  inspectLightingPixel,
  wastedFragmentsAt,
} from './lighting';
import {
  buildFormulaExampleScene,
  buildOverdrawBenchmark,
  buildSlantedPlaneScene,
  buildZeroNormalScene,
  makePointLight,
  intensity,
} from './lightingScenes';
import { rgb } from './scenes';
import type { PointLight, Scene, Vec3Tuple } from './types';

const close = (a: number, b: number, eps = 1e-5): boolean => Math.abs(a - b) <= eps;
const closeV = (a: Vec3Tuple, b: Vec3Tuple, eps = 1e-5): boolean =>
  close(a[0], b[0], eps) && close(a[1], b[1], eps) && close(a[2], b[2], eps);

describe('点光着色公式（纯函数 shadePixel）', () => {
  it('题目小例：P 原点、N=+Z、a=(1/4,1/2,3/4)、ambient=0.1、L=(0,0,2)、I=4 → (0.275,0.55,0.825)', () => {
    const lights: PointLight[] = [makePointLight('l', '灯', [0, 0, 2], intensity(4, 4, 4))];
    const r = shadePixel([0, 0, 0], [0, 0, 1], rgb(0.25, 0.5, 0.75), rgb(0.1, 0.1, 0.1), lights);
    expect(r.finalColor.r).toBeCloseTo(0.275, 9);
    expect(r.finalColor.g).toBeCloseTo(0.55, 9);
    expect(r.finalColor.b).toBeCloseTo(0.825, 9);
    // 手算分解：环境 a*0.1 = (0.025,0.05,0.075)；灯项 a*4*1/4 = a
    expect(r.ambientTerm.r).toBeCloseTo(0.025, 9);
    expect(r.contributions[0].distance).toBeCloseTo(2, 9);
    expect(r.contributions[0].ndotl).toBeCloseTo(1, 9);
    expect(r.clampedChannels).toBe(0);
  });

  it('背光侧（N·dir<0）灯项被 max 截断为 0，只剩环境项', () => {
    const lights = [makePointLight('l', '背面灯', [0, 0, -2], intensity(4, 4, 4))];
    const r = shadePixel([0, 0, 0], [0, 0, 1], rgb(0.5, 0.5, 0.5), rgb(0.1, 0.1, 0.1), lights);
    expect(r.contributions[0].ndotl).toBe(0);
    expect(r.contributions[0].rgb.r).toBe(0);
    expect(r.finalColor.r).toBeCloseTo(0.05, 9);
  });

  it('奇点规则：P=L 时该灯贡献 0 并标记 singular，其余灯照常', () => {
    const lights: PointLight[] = [
      makePointLight('at', '位于表面的灯', [1, 2, 3], intensity(9, 9, 9)),
      makePointLight('far', '正常灯', [1, 2, 5], intensity(4, 4, 4)),
    ];
    const r = shadePixel([1, 2, 3], [0, 0, 1], rgb(0.5, 0.5, 0.5), rgb(0, 0, 0), lights);
    expect(r.contributions[0].singular).toBe(true);
    expect(r.contributions[0].distance).toBe(0);
    expect(r.contributions[0].rgb.r).toBe(0);
    expect(r.singularPairs).toBe(1);
    // 正常灯：d=2，d²=4，ndotl=1，项 = 0.5*4/4 = 0.5
    expect(r.contributions[1].singular).toBe(false);
    expect(r.finalColor.r).toBeCloseTo(0.5, 9);
  });

  it('强光灯逐通道截顶到 [0,1]，rawColor 保留超限值并计数 clampedChannels', () => {
    const lights = [makePointLight('l', '强灯', [0, 0, 1], intensity(40, 0.5, 0.05))];
    const r = shadePixel([0, 0, 0], [0, 0, 1], rgb(1, 1, 1), rgb(0, 0, 0), lights);
    expect(r.rawColor.r).toBeGreaterThan(1);
    expect(r.finalColor.r).toBe(1);
    expect(r.finalColor.g).toBeLessThan(1);
    expect(r.finalColor.b).toBeLessThan(1);
    expect(r.clampedChannels).toBe(1);
  });

  it('插值零向量法线：只给环境项并标 normalUndefined，灯项全部为 0', () => {
    const lights = [makePointLight('l', '灯', [0, 0, 2], intensity(4, 4, 4))];
    const r = shadePixel([0, 0, 0], [0, 0, 0], rgb(0.5, 0.5, 0.5), rgb(0.1, 0.1, 0.1), lights);
    expect(r.normalUndefined).toBe(true);
    expect(r.normal).toBeNull();
    expect(r.contributions[0].rgb.r).toBe(0);
    expect(r.finalColor.r).toBeCloseTo(0.05, 9);
  });
});

describe('法线必须走逆转置，不能拿位置矩阵直接变', () => {
  // 多轴旋转 + 非均匀缩放：单轴旋转下直接变换会“碰巧正确”，多轴才能暴露差异
  const model = modelMatrix([0, 0, -4], [0.6, 0.4, 0.2], [2, 0.5, 1.3]);

  it('逆转置法线与几何叉积法线一致；直接用模型矩阵线性部分得到错误法线', () => {
    const nm = normalMatrix3(model);
    const nObj: Vec3Tuple = normalize([0.3, 0.5, 0.8]);
    const nIT = normalize(transformNormal3(nm, nObj));
    // 几何基准：取对象空间两条与 nObj 垂直的切边，分别经模型线性部分变换后叉积
    const helper: Vec3Tuple = Math.abs(nObj[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const t1 = normalize(cross(nObj, helper));
    const t2 = normalize(cross(nObj, t1));
    const e1 = transformDirection(model, t1);
    const e2 = transformDirection(model, t2);
    const nGeom = normalize(cross(e1, e2));
    expect(closeV(nIT, nGeom, 1e-6)).toBe(true);
    const nWrong = normalize(transformDirection(model, nObj));
    expect(closeV(nWrong, nGeom, 1e-3)).toBe(false);
  });

  it('非均匀缩放斜面渲染后，像素法线仍等于几何叉积法线', () => {
    const scene = buildSlantedPlaneScene();
    const frame = renderLightingFrame(scene, 1);
    const info = inspectLightingPixel(frame, scene, 256, 256);
    expect(info).not.toBeNull();
    const nm = normalMatrix3(new Float32Array(scene.meshes[0].modelMatrix));
    const expectN = normalize(transformNormal3(nm, [0, 0, 1]));
    expect(closeV(info!.normal!, expectN, 1e-4)).toBe(true);
  });

  it('线性部分不可逆（零缩放）时构造法线矩阵直接抛错', () => {
    const singular = modelMatrix([0, 0, 0], [0, 0, 0], [2, 0, 1]);
    expect(() => normalMatrix3(singular)).toThrow();
  });

  it('缺法线 / 对象空间零法线 / 负强度场景被拒绝渲染', () => {
    const base = buildSlantedPlaneScene();
    const noNormal: Scene = {
      ...base,
      meshes: [{ ...base.meshes[0], vertices: base.meshes[0].vertices.map((v) => ({ pos: v.pos, color: v.color })) }],
    };
    expect(() => renderLightingFrame(noNormal, 1)).toThrow();

    const zeroNormal: Scene = {
      ...base,
      meshes: [{
        ...base.meshes[0],
        vertices: base.meshes[0].vertices.map((v) => ({ ...v, normal: [0, 0, 0] })),
      }],
    };
    expect(() => renderLightingFrame(zeroNormal, 1)).toThrow();

    const badLight: Scene = {
      ...base,
      lights: [makePointLight('x', '负强度灯', [0, 0, -2], intensity(-1, 0, 0))],
    };
    expect(() => renderLightingFrame(badLight, 1)).toThrow();
  });
});

describe('端到端：公式小例场景与奇点像素', () => {
  it('255 视图正中像素严格得到 (0.275,0.55,0.825)，奇点灯在该像素贡献 0', () => {
    const scene = buildFormulaExampleScene();
    const frame = renderLightingFrame(scene, 7);
    const c = 127;
    const info = inspectLightingPixel(frame, scene, c, c)!;
    expect(closeV(info.worldPos, [0, 0, -3], 1e-6)).toBe(true);
    // Float32 驻留有 ~1e-8 级舍入，按 f32 精度核对
    expect(info.finalColor.r).toBeCloseTo(0.275, 6);
    expect(info.finalColor.g).toBeCloseTo(0.55, 6);
    expect(info.finalColor.b).toBeCloseTo(0.825, 6);
    const singular = info.lights.find((l) => l.lightId === 'l-singular')!;
    expect(singular.singular).toBe(true);
    expect(singular.rgb.r).toBe(0);
    expect(frame.singularPairs).toBeGreaterThanOrEqual(1);
    // 颜色缓冲与检查器一致（线性值，无 gamma）
    const idx = (c * 255 + c) * 3;
    expect(frame.colorBuffer[idx]).toBeCloseTo(0.275, 6);
  });
});

describe('端到端：质心零法线像素只给环境项', () => {
  it('三角形质心像素标 normalUndefined，颜色恰为 a*ambient', () => {
    const scene = buildZeroNormalScene();
    const frame = renderLightingFrame(scene, 3);
    const info = inspectLightingPixel(frame, scene, 127, 127);
    expect(info).not.toBeNull();
    expect(info!.normalUndefined).toBe(true);
    expect(info!.normal).toBeNull();
    // a=0.6，ambient=0.1 → 0.06（f32 精度）
    expect(info!.finalColor.r).toBeCloseTo(0.06, 6);
    expect(frame.undefinedNormalPixels).toBeGreaterThanOrEqual(1);
  });
});

describe('512² / 20 重叠三角 / 64 灯：两个提交序', () => {
  const far = buildOverdrawBenchmark('far-to-near');
  const near = buildOverdrawBenchmark('near-to-far');

  it('几何与灯定义完全相同，仅 mesh 提交顺序相反，面号绑定三角形不变', () => {
    expect(far.meshes.map((m) => m.id)).toEqual(near.meshes.map((m) => m.id).reverse());
    expect(far.meshes[0].faceIds).toEqual(near.meshes[19].faceIds);
    expect(far.lights).toHaveLength(64);
    expect(far.resolution).toBe(512);
  });

  const ff = renderLightingFrame(far, 1);
  const nf = renderLightingFrame(near, 2);

  it('最终像素逐通道相同，真实灯求值数相同', () => {
    expect(ff.colorBuffer.length).toBe(nf.colorBuffer.length);
    let maxDiff = 0;
    for (let i = 0; i < ff.colorBuffer.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(ff.colorBuffer[i] - nf.colorBuffer[i]));
    }
    expect(maxDiff).toBeLessThan(1e-6);
    expect(ff.lightEvaluations).toBe(nf.lightEvaluations);
    // 面号缓冲也必须一致（胜出的是同一些三角形）
    for (let i = 0; i < ff.gbuffer.faceId.length; i++) {
      expect(ff.gbuffer.faceId[i]).toBe(nf.gbuffer.faceId[i]);
    }
  });

  it('提交序改变 Z 胜出形态：远→近靠改写、近→远靠落败，但过度绘制总量相同', () => {
    // 远→近：远面先写，近面不断改写 → zWin 远超首写，zLose=0
    expect(ff.zWinCount).toBeGreaterThan(ff.firstWrites);
    expect(ff.zLoseCount).toBe(0);
    // 近→远：近面一次胜出，远面全部 Z 落败
    expect(nf.zWinCount).toBe(nf.firstWrites);
    expect(nf.zLoseCount).toBeGreaterThan(0);
    // 同一几何：过度绘制片元（没能存活的覆盖片元）与提交序无关
    expect(ff.overdrawnFragments).toBe(nf.overdrawnFragments);
    expect(ff.overdrawnFragments).toBeGreaterThan(0);
    expect(ff.overdrawnFragments).toBe(ff.zWinCount + ff.zLoseCount - ff.firstWrites);
    // 前向方案浪费 = 过度绘制片元 × 64 盏可见灯，延迟管线并未实际支付，两序相同
    expect(ff.forwardWastedEvaluations).toBe(ff.overdrawnFragments * 64);
    expect(nf.forwardWastedEvaluations).toBe(ff.forwardWastedEvaluations);
    // 延迟管线真实灯求值只发生在最终可见像素上
    expect(ff.lightEvaluations).toBe(ff.firstWrites * 64);
  });

  it('候选样本测试与提交序无关（同一套几何/边函数）', () => {
    expect(ff.candidateTests).toBe(nf.candidateTests);
  });

  it('几何/临时字节按字段核算，且两序相同', () => {
    const n = 512 * 512;
    // worldPos/normal/albedo 各 3f32 + face/mesh 2×i32 + depth f32 = 48 字节/像素
    expect(ff.geometryBytes).toBe(n * 48);
    expect(ff.geometryBytes).toBe(nf.geometryBytes);
    expect(ff.residentBytes).toBe(ff.colorBuffer.byteLength + ff.geometryBytes + ff.traversalBytes);
    expect(ff.scratchBytes).toBeGreaterThan(0);
  });

  it('落败片元可在像素级定位（近→远序产生落败采样），计数不依赖采样上限', () => {
    const w = nf.wastedFragments[0];
    expect(w).toBeDefined();
    const at = wastedFragmentsAt(nf, w.px, w.py);
    expect(at.length).toBeGreaterThan(0);
    // 采样数组有上限，但 zLoseCount 是全量计数
    expect(nf.zLoseCount).toBeGreaterThanOrEqual(nf.wastedFragments.length);
  });
});

describe('隐藏灯：定义保留但不参与求值', () => {
  it('隐藏一盏有贡献的灯后画面变化、灯数定义不变、hiddenLightCount 增加，恢复后画面还原', () => {
    const scene = buildFormulaExampleScene();
    const before = renderLightingFrame(scene, 1);
    const hidden: Scene = {
      ...scene,
      lights: scene.lights!.map((l) => (l.id === 'l-main' ? { ...l, hidden: true } : l)),
    };
    expect(hidden.lights).toHaveLength(scene.lights!.length); // 定义未删除
    const after = renderLightingFrame(hidden, 2);
    expect(after.hiddenLightCount).toBe(1);
    let changed = 0;
    for (let i = 0; i < before.colorBuffer.length; i++) {
      if (before.colorBuffer[i] !== after.colorBuffer[i]) changed++;
    }
    expect(changed).toBeGreaterThan(0);
    // 恢复可见后逐像素还原
    const restored = renderLightingFrame(scene, 3);
    for (let i = 0; i < before.colorBuffer.length; i++) {
      expect(restored.colorBuffer[i]).toBe(before.colorBuffer[i]);
    }
  });
});

describe('背景像素不花灯求值，输出保持线性', () => {
  it('小三角形场景的背景像素保持背景色且不计灯求值', () => {
    const scene = buildZeroNormalScene();
    const frame = renderLightingFrame(scene, 1);
    let bg = 0;
    for (let i = 0; i < frame.width * frame.height; i++) {
      if (frame.gbuffer.faceId[i] === -1) {
        bg++;
        expect(frame.colorBuffer[i * 3]).toBe(scene.background.r);
      }
    }
    expect(bg).toBeGreaterThan(0);
    const fg = frame.width * frame.height - bg;
    expect(frame.lightEvaluations).toBe(fg * 1);
  });
});
