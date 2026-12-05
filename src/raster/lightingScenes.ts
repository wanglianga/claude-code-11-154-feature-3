// 多光源着色页的场景工厂。全部随机数据走确定性 PRNG（mulberry32），
// 两个提交序基准只改面提交顺序、不改几何/面号/灯，保证最终像素严格一致。

import { identity, modelMatrix, normalize, cross, sub3 } from './math';
import { mulberry32, rgb } from './scenes';
import type { MeshVertex, PointLight, RGB, Scene, TriangleMesh, Vec3Tuple } from './types';

/** 灯强度允许 >1（最终截顶），不能用会夹到 [0,1] 的 rgb() */
export function intensity(r: number, g: number, b: number): RGB {
  return { r, g, b };
}

export function makePointLight(
  id: string,
  name: string,
  pos: Vec3Tuple,
  I: RGB,
  hidden = false,
): PointLight {
  return { id, name, pos, intensity: { ...I }, hidden };
}

function vtx(pos: Vec3Tuple, albedo: RGB, normal: Vec3Tuple): MeshVertex {
  return { pos, color: { ...albedo }, normal: [...normalize(normal)] as Vec3Tuple };
}

function faceNormal(p0: Vec3Tuple, p1: Vec3Tuple, p2: Vec3Tuple): Vec3Tuple {
  return normalize(cross(sub3(p1, p0), sub3(p2, p0)));
}

/** 与 scenes.ts 同规则：屏幕 xy 投影为顺时针则交换后两个顶点，避免背面剔除 */
function ensureCCW(
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  p2: Vec3Tuple,
): [Vec3Tuple, Vec3Tuple, Vec3Tuple] {
  const cross2 =
    (p1[0] - p0[0]) * (p2[1] - p0[1]) -
    (p1[1] - p0[1]) * (p2[0] - p0[0]);
  return cross2 >= 0 ? [p0, p1, p2] : [p0, p2, p1];
}

function litCamera(): Scene['camera'] {
  return {
    eye: [0, 0, 0],
    target: [0, 0, -1],
    up: [0, 1, 0],
    fovYDeg: 60,
    aspect: 1,
    near: 0.5,
    far: 60,
  };
}

/**
 * 非均匀缩放斜面演示：
 * 模型空间是 z=0 的四边形（法线 +Z），模型矩阵先非均匀缩放 (2, 0.5, 1.3)
 * 再绕 X 轴转 35°；逆转置法线矩阵必须给出与几何叉积一致的世界法线。
 * 灯分置斜面正反两侧，另有一盏近距离强光灯把通道顶过 1 演示截顶。
 */
export function buildSlantedPlaneScene(): Scene {
  const albedo = rgb(0.85, 0.55, 0.25);
  const n: Vec3Tuple = [0, 0, 1];
  const verts: MeshVertex[] = [
    vtx([-1, -1, 0], albedo, n),
    vtx([1, -1, 0], albedo, n),
    vtx([1, 1, 0], albedo, n),
    vtx([-1, 1, 0], albedo, n),
  ];
  const mesh: TriangleMesh = {
    id: 'slanted-plane',
    name: '非均匀缩放斜面',
    vertices: verts,
    indices: [0, 1, 2, 0, 2, 3],
    faceIds: [0, 1],
    // T * Rx(35°) * S(2, 0.5, 1.3)：线性部分可逆但带非均匀缩放
    modelMatrix: Array.from(
      modelMatrix([0, 0, -4], [35 * Math.PI / 180, 0, 0], [2, 0.5, 1.3]),
    ),
    visible: true,
  };

  const lights: PointLight[] = [
    // 正面侧（相机与斜面法线同侧）
    makePointLight('l-front', '正面灯', [1.6, 1.2, -1.6], intensity(3, 3, 3)),
    // 背面侧：落在斜面负法线半球，对该面 N·L<0，贡献恒为 0
    makePointLight('l-back', '背面灯', [-1.6, -1.4, -6.4], intensity(4, 2, 2)),
    // 近距离强光灯：强度/距离² 把多个通道推过 1，验证逐通道截顶
    makePointLight('l-strong', '强光灯(截顶)', [0.4, 0.3, -2.1], intensity(18, 12, 6)),
    // 彩色侧灯
    makePointLight('l-red', '红色侧灯', [-2.4, 0.6, -3.2], intensity(6, 0.4, 0.4)),
  ];

  return {
    meshes: [mesh],
    camera: litCamera(),
    resolution: 512,
    background: rgb(0.02, 0.02, 0.03),
    lights,
    ambient: rgb(0.1, 0.1, 0.1),
  };
}

/** 24 顶点立方体：每面 4 个独立顶点，法线严格垂直于所在面；绕序与 scenes.makeCube 一致 */
export function makeLitCube(id: string, name: string, center: Vec3Tuple, half: number, albedo: RGB): TriangleMesh {
  const h = half;
  const c = center;
  const p = (x: number, y: number, z: number): Vec3Tuple => [c[0] + x * h, c[1] + y * h, c[2] + z * h];
  // 每面：外法线 + 四角 + 与基础立方体一致的三角化绕序（从面外侧看为 CCW）
  const faces: Array<{ n: Vec3Tuple; corners: Vec3Tuple[]; pattern: number[] }> = [
    { n: [0, 0, 1], corners: [p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1)], pattern: [0, 1, 2, 0, 2, 3] },
    { n: [0, 0, -1], corners: [p(-1, -1, -1), p(1, -1, -1), p(1, 1, -1), p(-1, 1, -1)], pattern: [0, 2, 1, 0, 3, 2] },
    { n: [0, -1, 0], corners: [p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1)], pattern: [0, 1, 2, 0, 2, 3] },
    { n: [0, 1, 0], corners: [p(-1, 1, -1), p(1, 1, -1), p(1, 1, 1), p(-1, 1, 1)], pattern: [0, 3, 2, 0, 2, 1] },
    { n: [-1, 0, 0], corners: [p(-1, -1, -1), p(-1, 1, -1), p(-1, 1, 1), p(-1, -1, 1)], pattern: [0, 3, 2, 0, 2, 1] },
    { n: [1, 0, 0], corners: [p(1, -1, -1), p(1, 1, -1), p(1, 1, 1), p(1, -1, 1)], pattern: [0, 1, 2, 0, 2, 3] },
  ];
  const vertices: MeshVertex[] = [];
  const indices: number[] = [];
  const faceIds: number[] = [];
  let fid = 0;
  for (const f of faces) {
    const base = vertices.length;
    for (const q of f.corners) vertices.push(vtx(q, albedo, f.n));
    for (const k of f.pattern) indices.push(base + k);
    faceIds.push(fid, fid);
    fid++;
  }
  return {
    id,
    name,
    vertices,
    indices,
    faceIds,
    modelMatrix: Array.from(identity()),
    visible: true,
  };
}

/** 交互游乐场：斜面 + 立方体 + 多盏彩色灯，支持在页面上拖拽增删 */
export function buildLightingPlayground(): Scene {
  const plane = buildSlantedPlaneScene().meshes[0];
  const cube = makeLitCube('cube-1', '彩色立方体', [2.1, -0.9, -4.6], 0.9, rgb(0.35, 0.6, 0.9));
  const lights: PointLight[] = [
    makePointLight('l-front', '正面灯', [1.6, 1.2, -1.6], intensity(3, 3, 3)),
    makePointLight('l-back', '背面灯', [-1.6, -1.4, -6.4], intensity(4, 2, 2)),
    makePointLight('l-strong', '强光灯(截顶)', [0.4, 0.3, -2.1], intensity(18, 12, 6)),
    makePointLight('l-red', '红色侧灯', [-2.4, 0.6, -3.2], intensity(6, 0.4, 0.4)),
    makePointLight('l-green', '绿色侧灯', [2.6, 1.4, -5.2], intensity(0.5, 7, 0.5)),
    makePointLight('l-blue', '蓝色顶灯', [0, 2.8, -3.6], intensity(0.6, 0.6, 8)),
  ];
  return {
    meshes: [plane, cube],
    camera: litCamera(),
    resolution: 512,
    background: rgb(0.02, 0.02, 0.03),
    lights,
    ambient: rgb(0.1, 0.1, 0.1),
  };
}

/**
 * 公式小例的几何复现：z=-3 常量深度平面（所有顶点同反照率/同法线），
 * 灯在 (0,0,-1)，L-P=(0,0,2)，与题目数值完全一致：
 * a=(1/4,1/2,3/4)，ambient=0.1，I=4 → (0.275, 0.55, 0.825)。
 * 分辨率取奇数 255，正中像素 (127,127) 的中心射线恰好穿过世界 (0,0,-3)，
 * 再放一盏位于 (0,0,-3) 的灯，在该像素精确触发 P=L 奇点（贡献 0）。
 */
export function buildFormulaExampleScene(): Scene {
  const a = rgb(0.25, 0.5, 0.75);
  const n: Vec3Tuple = [0, 0, 1];
  const verts: MeshVertex[] = [
    vtx([-4, -4, -3], a, n),
    vtx([4, -4, -3], a, n),
    vtx([4, 4, -3], a, n),
    vtx([-4, 4, -3], a, n),
  ];
  const mesh: TriangleMesh = {
    id: 'formula-plane',
    name: '公式小例平面',
    vertices: verts,
    indices: [0, 1, 2, 0, 2, 3],
    faceIds: [0, 1],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  const lights: PointLight[] = [
    makePointLight('l-main', '例题灯 (0,0,-1) I=4', [0, 0, -1], intensity(4, 4, 4)),
    makePointLight('l-singular', '奇点灯 (0,0,-3)', [0, 0, -3], intensity(5, 5, 5)),
  ];
  const cam = litCamera();
  cam.fovYDeg = 90;
  return {
    meshes: [mesh],
    camera: cam,
    resolution: 255,
    background: rgb(0, 0, 0),
    lights,
    ambient: rgb(0.1, 0.1, 0.1),
  };
}

/**
 * 零法线插值样本：常量深度三角形，质心恰好落在像素 (127,127) 中心，
 * 三顶点法线互成 120° 且和为零 → 质心透视校正插值结果恰为零向量，
 * 该像素只给环境项并标“法线未定义”。
 */
export function buildZeroNormalScene(): Scene {
  const z = -3;
  const p0: Vec3Tuple = [-1.5, -1, z];
  const p1: Vec3Tuple = [1.5, -1, z];
  const p2: Vec3Tuple = [0, 2, z];
  const a = rgb(0.6, 0.6, 0.6);
  const s = Math.sqrt(3) / 2;
  const verts: MeshVertex[] = [
    vtx(p0, a, [1, 0, 0]),
    vtx(p1, a, [-0.5, s, 0]),
    vtx(p2, a, [-0.5, -s, 0]),
  ];
  const mesh: TriangleMesh = {
    id: 'zero-normal',
    name: '质心零法线三角形',
    vertices: verts,
    indices: [0, 1, 2],
    faceIds: [0],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  const cam = litCamera();
  cam.fovYDeg = 90;
  return {
    meshes: [mesh],
    camera: cam,
    resolution: 255,
    background: rgb(0, 0, 0),
    lights: [makePointLight('l1', '任意灯', [0, 0, -1], intensity(3, 3, 3))],
    ambient: rgb(0.1, 0.1, 0.1),
  };
}

export type SubmissionOrder = 'far-to-near' | 'near-to-far';

/**
 * 规定基准：512² 视图、20 片大重叠三角、64 盏点光。
 * 两个版本的几何、稳定面号、灯完全相同，只有 mesh 提交顺序相反：
 * far-to-near 远面先交（近面不断改写 Z），near-to-far 近面先交（近面一次胜出）。
 * 不允许预排序/遗漏贡献：两版都跑完整管线，最终像素必须逐通道相同。
 */
export function buildOverdrawBenchmark(order: SubmissionOrder, seed = 20261205): Scene {
  const rnd = mulberry32(seed);
  const TRI_COUNT = 20;
  const LIGHT_COUNT = 64;

  // 深度从近到远排名 rank=0..19；faceId 固定绑定排名，与提交顺序无关
  const meshes: TriangleMesh[] = [];
  for (let rank = 0; rank < TRI_COUNT; rank++) {
    const z = -2.6 - rank * 0.28; // rank 0 最近
    const cx = (rnd() - 0.5) * 1.6;
    const cy = (rnd() - 0.5) * 1.6;
    const size = 2.6 + rnd() * 1.4;
    const raw0: Vec3Tuple = [cx - size, cy - size * 0.8, z];
    const raw1: Vec3Tuple = [cx + size, cy - size * 0.7, z + (rnd() - 0.5) * 0.05];
    const raw2: Vec3Tuple = [cx + (rnd() - 0.5) * 0.6, cy + size, z + (rnd() - 0.5) * 0.05];
    // 先保证屏幕 CCW（与基础光栅同一背面剔除口径），再由最终绕序取几何法线
    const [p0, p1, p2] = ensureCCW(raw0, raw1, raw2);
    const n = faceNormal(p0, p1, p2);
    const a = rgb(0.25 + rnd() * 0.5, 0.25 + rnd() * 0.5, 0.25 + rnd() * 0.5);
    const verts: MeshVertex[] = [vtx(p0, a, n), vtx(p1, a, n), vtx(p2, a, n)];
    meshes.push({
      id: `tri-${rank}`,
      name: `重叠三角 #${rank}`,
      vertices: verts,
      indices: [0, 1, 2],
      faceIds: [rank], // 稳定面号：跟随三角形，不随提交序变化
      modelMatrix: Array.from(identity()),
      visible: true,
    });
  }

  const lights: PointLight[] = [];
  for (let i = 0; i < LIGHT_COUNT; i++) {
    const ang = (i / LIGHT_COUNT) * Math.PI * 2;
    const ring = 1.2 + (i % 4) * 1.1;
    const pos: Vec3Tuple = [
      Math.cos(ang) * ring,
      Math.sin(ang) * ring,
      -2.2 - rnd() * 6.5,
    ];
    const k = 1.5 + rnd() * 3.5;
    lights.push(makePointLight(
      `light-${i}`,
      `点光 ${i}`,
      pos,
      intensity(k * (0.7 + rnd() * 0.6), k * (0.7 + rnd() * 0.6), k * (0.7 + rnd() * 0.6)),
    ));
  }

  const ordered = order === 'far-to-near' ? [...meshes].reverse() : meshes;
  return {
    meshes: ordered,
    camera: litCamera(),
    resolution: 512,
    background: rgb(0.01, 0.01, 0.02),
    lights,
    ambient: rgb(0.05, 0.05, 0.05),
  };
}
