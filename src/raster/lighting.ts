// 不透明多光源着色：直接接基础软件光栅的单条“延迟”内部管线。
//
// 第一遍（几何遍）：与 rasterizer.ts 完全相同的齐次裁剪/边函数/深度裁决，
//   但通过 Z 测试的片元把【世界点 P、未归一化世界法线、线性反照率 a】写入几何缓冲；
//   被近面替代的片元只累加 Z 落败计数，不做任何灯计算——这正是延迟相对前向省下的工作。
// 第二遍（着色遍）：只对最终可见像素，逐盏点光按
//   color = a*ambient + Σ a*I*max(N·û,0)/|L-P|²  求和，最后逐通道截到 [0,1]，
//   不做 gamma 编码、没有镜面项、没有阴影、没有透明/形变。
//
// 法线规则：每顶点必须带非零对象空间法线；模型矩阵线性部分必须可逆，
//   一律用其逆转置法线矩阵变换法线，绝不把位置矩阵直接当法线矩阵。
//   法线透视校正插值之后才归一化；插值恰为零向量的样本只给环境项并标“法线未定义”。

import { clipTriangleGeneric, lerpVec3Tuple } from './clipper';
import type { GenericClippedTriangle } from './clipper';
import {
  lookAt,
  perspective,
  multiply,
  transformPoint,
  normalMatrix3,
  transformNormal3,
  projectWorld,
} from './math';
import {
  edgeFn,
  edgeAcceptsZero,
  edgeInside,
  rowEdgeStart,
  depthWins,
  AREA_EPS,
} from './rasterizer';
import type { EdgeCtx } from './rasterizer';
import type {
  GeometryBuffers,
  LightContribution,
  LightingFrameResult,
  LightingPixelInfo,
  PointLight,
  RGB,
  Scene,
  Vec3Tuple,
  WastedFragment,
} from './types';

// 插值“零向量”的数值带：透视校正浮点噪声会把精确零向量算成 ~1e-16，
// 长度低于该阈值（远小于单位法线量级 1）即按零向量处理；精确为 0 当然落在此带内。
const ZERO_NORMAL_EPS = 1e-12;
// 奇点邻域：插值得到的 P 与 L 难以逐位相等（透视校正有 ~1e-15 级浮点误差），
// 距离小于该世界单位阈值即按 P=L 奇点处理，贡献记 0。纯函数精确输入时距离本就为 0。
const SINGULAR_DIST_EPS = 1e-9;
const WASTED_SAMPLE_CAP = 200; // 落败片元只留采样供检查器展示，计数本身不截断

// 常驻字节模型（教学口径，全部按显式字段计数，构建与维护同样计入）：
const BYTES_PER_F32 = 4;
const BYTES_PER_I32 = 4;
// 屏幕片段每顶点：sx,sy,ndcZ,w(4×f64) + 世界点(3×f64) + 世界法线(3×f64) + 反照率(3×f64)
const BYTES_PER_SCREEN_VERT = 13 * 8;
const BYTES_PER_PIECE_OVERHEAD = 8 * 4; // faceId/meshId/clipPiece/area2 等标量
// 第二遍单像素临时工作集（累加器、方向、贡献记录复用槽，按峰值一份计）
const SCRATCH_BYTES = 256;

export interface LightScreenVertex {
  sx: number;
  sy: number;
  ndcZ: number;
  w: number;
  /** 世界点 P（裁剪边上已用同一 t 线性插值） */
  wp: Vec3Tuple;
  /** 未归一化世界法线（逆转置变换后的对象法线，透视校正插值后才归一） */
  wn: Vec3Tuple;
  /** 线性 RGB 反照率 */
  albedo: RGB;
}

interface LightClipVertex {
  v: [number, number, number, number];
  wp: Vec3Tuple;
  wn: Vec3Tuple;
  albedo: RGB;
}

interface LightScreenPiece {
  faceId: number;
  meshId: string;
  meshIndex: number;
  clipPiece: number;
  v: [LightScreenVertex, LightScreenVertex, LightScreenVertex];
  area2: number;
}

function rgb0(): RGB {
  return { r: 0, g: 0, b: 0 };
}

/** 与 rasterizer.makeEdges 同规则（边 i 对顶点 i），只是输入换成光照屏幕片段 */
function makeLightEdges(p: LightScreenPiece): EdgeCtx[] {
  const v = p.v;
  const pairs: Array<[number, number]> = [[1, 2], [2, 0], [0, 1]];
  return pairs.map(([i, j]) => {
    const dx = v[j].sx - v[i].sx;
    const dy = v[j].sy - v[i].sy;
    return { ax: v[i].sx, ay: v[i].sy, dx, dy, acceptZero: edgeAcceptsZero(dx, dy) };
  });
}

/** 与 rasterizer.pieceBBoxPixel 同口径的像素包围框 */
function lightPieceBBox(p: LightScreenPiece, size: number): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of p.v) {
    minX = Math.min(minX, v.sx);
    maxX = Math.max(maxX, v.sx);
    minY = Math.min(minY, v.sy);
    maxY = Math.max(maxY, v.sy);
  }
  const px0 = Math.max(0, Math.ceil(minX - 0.5));
  const py0 = Math.max(0, Math.ceil(minY - 0.5));
  const px1 = Math.min(size - 1, Math.floor(maxX - 0.5));
  const py1 = Math.min(size - 1, Math.floor(maxY - 0.5));
  return [px0, py0, px1, py1];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function len3(v: Vec3Tuple): number {
  return Math.hypot(v[0], v[1], v[2]);
}

/** 校验进入光照管线的前提：非负强度、非零对象法线、可逆线性部分 */
function validateLightingScene(scene: Scene): { visibleLights: PointLight[]; ambient: RGB } {
  const ambient = scene.ambient ?? rgb0();
  if ([ambient.r, ambient.g, ambient.b].some((x) => x < 0 || !Number.isFinite(x))) {
    throw new Error('环境光各通道必须为非负有限数');
  }
  for (const light of scene.lights ?? []) {
    if ([light.intensity.r, light.intensity.g, light.intensity.b].some((x) => x < 0 || !Number.isFinite(x))) {
      throw new Error(`点光「${light.name}」强度存在负或非有限通道：点光强度必须为非负 RGB`);
    }
  }
  for (const mesh of scene.meshes) {
    if (!mesh.visible) continue;
    mesh.vertices.forEach((vtx, i) => {
      if (!vtx.normal) {
        throw new Error(`网格「${mesh.name}」顶点 v${i} 缺少对象空间法线：光照页要求每顶点提供非零法线`);
      }
      if (len3(vtx.normal) === 0) {
        throw new Error(`网格「${mesh.name}」顶点 v${i} 法线为零向量：对象空间法线必须非零`);
      }
    });
    // 构造一次即验证可逆；不可逆时 normalMatrix3 直接抛错
    normalMatrix3(new Float32Array(mesh.modelMatrix));
  }
  const visibleLights = (scene.lights ?? []).filter((l) => !l.hidden);
  return { visibleLights, ambient };
}

/** 变换 + 泛型裁剪 + 屏幕映射，产出携带世界属性的屏幕片段 */
function buildLightPieces(scene: Scene): {
  pieces: LightScreenPiece[];
  faceMeshMap: Map<number, string>;
  clippedPieceCount: number;
  degenerateCount: number;
  backFaceCount: number;
} {
  const { camera, meshes, resolution } = scene;
  const view = lookAt(camera.eye, camera.target, camera.up);
  const proj = perspective(camera.fovYDeg, camera.aspect, camera.near, camera.far);
  const viewProj = multiply(proj, view);

  const pieces: LightScreenPiece[] = [];
  const faceMeshMap = new Map<number, string>();
  let clippedPieceCount = 0;
  let degenerateCount = 0;
  let backFaceCount = 0;
  let globalFaceId = 0;

  meshes.forEach((mesh, meshIndex) => {
    if (!mesh.visible) {
      globalFaceId += mesh.indices.length / 3;
      return;
    }
    const model = new Float32Array(mesh.modelMatrix);
    const mvp = multiply(viewProj, model);
    const nm = normalMatrix3(model); // 逆转置法线矩阵（线性部分不可逆即抛错）

    // 每顶点一次性算好：裁剪坐标、世界点、逆转置世界法线（不归一化）
    const clipVerts: LightClipVertex[] = mesh.vertices.map((mv) => {
      const cp = transformPoint(mvp, mv.pos);
      const wp4 = transformPoint(model, mv.pos);
      const wp: Vec3Tuple = [wp4[0] / wp4[3], wp4[1] / wp4[3], wp4[2] / wp4[3]];
      const wn = transformNormal3(nm, mv.normal!);
      return { v: cp, wp, wn, albedo: { ...mv.color } };
    });

    const lerpExtra = (s: LightClipVertex, e: LightClipVertex, t: number): Omit<LightClipVertex, 'v'> => ({
      wp: lerpVec3Tuple(s.wp, e.wp, t),
      wn: lerpVec3Tuple(s.wn, e.wn, t),
      albedo: {
        r: s.albedo.r + (e.albedo.r - s.albedo.r) * t,
        g: s.albedo.g + (e.albedo.g - s.albedo.g) * t,
        b: s.albedo.b + (e.albedo.b - s.albedo.b) * t,
      },
    });

    for (let f = 0; f < mesh.indices.length; f += 3) {
      const localFace = f / 3;
      const faceId = mesh.faceIds ? mesh.faceIds[localFace] : globalFaceId;
      globalFaceId++;
      faceMeshMap.set(faceId, mesh.id);
      const i0 = mesh.indices[f];
      const i1 = mesh.indices[f + 1];
      const i2 = mesh.indices[f + 2];
      let clipped: GenericClippedTriangle<LightClipVertex>[];
      try {
        clipped = clipTriangleGeneric(faceId, mesh.id, [clipVerts[i0], clipVerts[i1], clipVerts[i2]], lerpExtra);
      } catch {
        clipped = [];
      }
      if (clipped.length === 0) continue;
      clippedPieceCount += clipped.length;

      clipped.forEach((ct, pieceIdx) => {
        const sv = ct.verts.map((cv): LightScreenVertex => {
          const w = cv.v[3];
          return {
            sx: ((cv.v[0] / w) + 1) * 0.5 * resolution,
            sy: ((cv.v[1] / w) + 1) * 0.5 * resolution,
            ndcZ: cv.v[2] / w,
            w,
            wp: cv.wp,
            wn: cv.wn,
            albedo: { ...cv.albedo },
          };
        }) as [LightScreenVertex, LightScreenVertex, LightScreenVertex];
        const area2 = edgeFn(sv[0].sx, sv[0].sy, sv[1].sx, sv[1].sy, sv[2].sx, sv[2].sy);
        if (Math.abs(area2) <= AREA_EPS) {
          degenerateCount++;
          return;
        }
        if (area2 < 0) {
          backFaceCount++;
          return;
        }
        pieces.push({ faceId, meshId: mesh.id, meshIndex, clipPiece: pieceIdx, v: sv, area2 });
      });
    }
  });

  return { pieces, faceMeshMap, clippedPieceCount, degenerateCount, backFaceCount };
}

function createGeometryBuffers(n: number): GeometryBuffers {
  return {
    worldPos: new Float32Array(n * 3),
    normal: new Float32Array(n * 3),
    albedo: new Float32Array(n * 3),
    faceId: new Int32Array(n).fill(-1),
    meshIndex: new Int32Array(n).fill(-1),
    depth: new Float32Array(n).fill(1),
  };
}

/** 透视校正插值：Σ(λ a / w) / Σ(λ / w)，世界点/法线/反照率都走这一套 */
function perspectiveInterp(p: LightScreenPiece, lambda: [number, number, number], pick: (v: LightScreenVertex) => number): number {
  const invW = [1 / p.v[0].w, 1 / p.v[1].w, 1 / p.v[2].w];
  const denom = lambda[0] * invW[0] + lambda[1] * invW[1] + lambda[2] * invW[2];
  const num =
    lambda[0] * invW[0] * pick(p.v[0]) +
    lambda[1] * invW[1] * pick(p.v[1]) +
    lambda[2] * invW[2] * pick(p.v[2]);
  return num / denom;
}

function interpWorldAttrs(
  p: LightScreenPiece,
  lambda: [number, number, number],
): { wp: Vec3Tuple; wn: Vec3Tuple; albedo: RGB } {
  const wp: Vec3Tuple = [
    perspectiveInterp(p, lambda, (v) => v.wp[0]),
    perspectiveInterp(p, lambda, (v) => v.wp[1]),
    perspectiveInterp(p, lambda, (v) => v.wp[2]),
  ];
  const wn: Vec3Tuple = [
    perspectiveInterp(p, lambda, (v) => v.wn[0]),
    perspectiveInterp(p, lambda, (v) => v.wn[1]),
    perspectiveInterp(p, lambda, (v) => v.wn[2]),
  ];
  const albedo: RGB = {
    r: perspectiveInterp(p, lambda, (v) => v.albedo.r),
    g: perspectiveInterp(p, lambda, (v) => v.albedo.g),
    b: perspectiveInterp(p, lambda, (v) => v.albedo.b),
  };
  return { wp, wn, albedo };
}

export interface ShadeResult {
  rawColor: RGB;
  finalColor: RGB;
  contributions: LightContribution[];
  evaluatedLights: number;
  singularPairs: number;
  clampedChannels: number;
  normalUndefined: boolean;
  rawNormalLength: number;
  normal: Vec3Tuple | null;
  ambientTerm: RGB;
}

/**
 * 单像素着色（纯函数，便于单测）。
 * 规则：
 *  - 插值法线长度落入零向量带（<1e-12）→ 只给环境项，标 normalUndefined；
 *  - P=L（距离 <1e-9，含精确 0）→ 该灯奇点，本模型贡献 0 并在记录里注明；
 *  - 其余每灯：a·I·max(N·û,0)/|L-P|²；隐藏灯不参与求和但仍生成解释记录；
 *  - 逐通道累加后截到 [0,1]，不做 gamma 编码。
 */
export function shadePixel(
  P: Vec3Tuple,
  rawNormal: Vec3Tuple,
  albedo: RGB,
  ambient: RGB,
  lights: PointLight[],
): ShadeResult {
  const ambientTerm: RGB = {
    r: albedo.r * ambient.r,
    g: albedo.g * ambient.g,
    b: albedo.b * ambient.b,
  };
  const rawLen = len3(rawNormal);
  const normalUndefined = rawLen < ZERO_NORMAL_EPS;
  const N: Vec3Tuple | null = normalUndefined ? null : [rawNormal[0] / rawLen, rawNormal[1] / rawLen, rawNormal[2] / rawLen];

  const contributions: LightContribution[] = [];
  const sum = rgb0();
  let evaluatedLights = 0;
  let singularPairs = 0;

  for (const light of lights) {
    const dv: Vec3Tuple = [light.pos[0] - P[0], light.pos[1] - P[1], light.pos[2] - P[2]];
    const d2 = dv[0] * dv[0] + dv[1] * dv[1] + dv[2] * dv[2];
    const distance = Math.sqrt(d2);
    // 奇点规则：P=L（含 1e-9 邻域，吸收透视插值浮点误差）方向无定义，该灯贡献 0
    const singular = distance < SINGULAR_DIST_EPS;
    const dir: Vec3Tuple = singular ? [0, 0, 0] : [dv[0] / distance, dv[1] / distance, dv[2] / distance];
    const ndotl = N === null || singular ? 0 : Math.max(N[0] * dir[0] + N[1] * dir[1] + N[2] * dir[2], 0);
    const rgb: RGB = singular || normalUndefined
      ? rgb0()
      : {
          r: (albedo.r * light.intensity.r * ndotl) / d2,
          g: (albedo.g * light.intensity.g * ndotl) / d2,
          b: (albedo.b * light.intensity.b * ndotl) / d2,
        };
    contributions.push({
      lightId: light.id,
      lightName: light.name,
      distance,
      dir,
      ndotl,
      rgb,
      singular,
      hidden: light.hidden,
    });
    if (light.hidden) continue; // 隐藏灯：定义保留、不参与求和
    evaluatedLights++;
    if (singular) singularPairs++;
    if (!normalUndefined && !singular) {
      sum.r += rgb.r;
      sum.g += rgb.g;
      sum.b += rgb.b;
    }
  }

  const rawColor: RGB = {
    r: ambientTerm.r + sum.r,
    g: ambientTerm.g + sum.g,
    b: ambientTerm.b + sum.b,
  };
  const finalColor: RGB = { r: clamp01(rawColor.r), g: clamp01(rawColor.g), b: clamp01(rawColor.b) };
  const clampedChannels =
    (rawColor.r > 1 ? 1 : 0) + (rawColor.g > 1 ? 1 : 0) + (rawColor.b > 1 ? 1 : 0);

  return {
    rawColor,
    finalColor,
    contributions,
    evaluatedLights,
    singularPairs,
    clampedChannels,
    normalUndefined,
    rawNormalLength: rawLen,
    normal: N,
    ambientTerm,
  };
}

/** 多光源延迟管线入口 */
export function renderLightingFrame(scene: Scene, frameId: number): LightingFrameResult {
  const t0 = performance.now();
  const { visibleLights, ambient } = validateLightingScene(scene);
  const size = scene.resolution;
  const n = size * size;
  const built = buildLightPieces(scene);
  const gb = createGeometryBuffers(n);

  // 背景色写入颜色缓冲（背景不是表面，不参与任何光照）
  const colorBuffer = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    colorBuffer[i * 3] = scene.background.r;
    colorBuffer[i * 3 + 1] = scene.background.g;
    colorBuffer[i * 3 + 2] = scene.background.b;
  }

  let candidateTests = 0;
  let zWinCount = 0;
  let firstWrites = 0;
  let zLoseCount = 0;
  let forwardWastedEvaluations = 0;
  const wastedFragments: WastedFragment[] = [];

  // ---- 第一遍：几何/深度遍，只写 G-buffer，完全不碰灯 ----
  for (const p of built.pieces) {
    const edges = makeLightEdges(p);
    const [px0, py0, px1, py1] = lightPieceBBox(p, size);
    if (px0 > px1 || py0 > py1) continue;
    for (let py = py0; py <= py1; py++) {
      const { e, stepX } = rowEdgeStart(edges, px0, py);
      for (let px = px0; px <= px1; px++) {
        candidateTests++;
        const covered =
          edgeInside(e[0], edges[0].acceptZero) &&
          edgeInside(e[1], edges[1].acceptZero) &&
          edgeInside(e[2], edges[2].acceptZero);
        if (covered) {
          const lambda: [number, number, number] = [e[0] / p.area2, e[1] / p.area2, e[2] / p.area2];
          const ndc =
            lambda[0] * p.v[0].ndcZ + lambda[1] * p.v[1].ndcZ + lambda[2] * p.v[2].ndcZ;
          const d = ndc * 0.5 + 0.5;
          const idx = py * size + px;
          if (depthWins(gb.depth, gb.faceId, idx, d, p.faceId)) {
            const { wp, wn, albedo } = interpWorldAttrs(p, lambda);
            if (gb.faceId[idx] === -1) firstWrites++;
            gb.depth[idx] = d;
            gb.faceId[idx] = p.faceId;
            gb.meshIndex[idx] = p.meshIndex;
            gb.worldPos[idx * 3] = wp[0];
            gb.worldPos[idx * 3 + 1] = wp[1];
            gb.worldPos[idx * 3 + 2] = wp[2];
            gb.normal[idx * 3] = wn[0];
            gb.normal[idx * 3 + 1] = wn[1];
            gb.normal[idx * 3 + 2] = wn[2];
            gb.albedo[idx * 3] = albedo.r;
            gb.albedo[idx * 3 + 1] = albedo.g;
            gb.albedo[idx * 3 + 2] = albedo.b;
            zWinCount++;
          } else {
            // 通过覆盖却 Z 落败：前向管线下这些片元已对全部灯算过色，且无法收回
            zLoseCount++;
            if (wastedFragments.length < WASTED_SAMPLE_CAP) {
              wastedFragments.push({ px, py, faceId: p.faceId, meshId: p.meshId });
            }
          }
        }
        e[0] += stepX[0];
        e[1] += stepX[1];
        e[2] += stepX[2];
      }
    }
  }

  // ---- 第二遍：只对最终可见像素做全部灯求值 ----
  let lightEvaluations = 0;
  let undefinedNormalPixels = 0;
  let singularPairs = 0;
  let clampedChannels = 0;
  const allLights = scene.lights ?? [];

  for (let idx = 0; idx < n; idx++) {
    if (gb.faceId[idx] === -1) continue;
    const P: Vec3Tuple = [gb.worldPos[idx * 3], gb.worldPos[idx * 3 + 1], gb.worldPos[idx * 3 + 2]];
    const rawN: Vec3Tuple = [gb.normal[idx * 3], gb.normal[idx * 3 + 1], gb.normal[idx * 3 + 2]];
    const albedo: RGB = {
      r: gb.albedo[idx * 3],
      g: gb.albedo[idx * 3 + 1],
      b: gb.albedo[idx * 3 + 2],
    };
    const shade = shadePixel(P, rawN, albedo, ambient, allLights);
    colorBuffer[idx * 3] = shade.finalColor.r;
    colorBuffer[idx * 3 + 1] = shade.finalColor.g;
    colorBuffer[idx * 3 + 2] = shade.finalColor.b;
    lightEvaluations += shade.evaluatedLights;
    singularPairs += shade.singularPairs;
    clampedChannels += shade.clampedChannels;
    if (shade.normalUndefined) undefinedNormalPixels++;
  }

  const t1 = performance.now();

  // 过度绘制：所有覆盖片元里最终没有存活的部分（前向管线下这些片元的全部灯计算都收不回）。
  // 该量与提交序无关：远→近计为 Z 改写，近→远计为 Z 落败，总数恒等。
  const overdrawnFragments = zWinCount + zLoseCount - firstWrites;
  forwardWastedEvaluations = overdrawnFragments * visibleLights.length;

  // 字节核算：几何缓冲（每像素 3+3+3 个 f32 与 face/mesh 两个 i32、深度 f32）
  const geometryBytes =
    (gb.worldPos.byteLength + gb.normal.byteLength + gb.albedo.byteLength) +
    gb.faceId.byteLength + gb.meshIndex.byteLength + gb.depth.byteLength;
  const traversalBytes =
    built.pieces.length * (3 * BYTES_PER_SCREEN_VERT + BYTES_PER_PIECE_OVERHEAD);
  const scratchBytes = SCRATCH_BYTES;
  const residentBytes = colorBuffer.byteLength + geometryBytes + traversalBytes;

  return {
    kind: 'lighting',
    frameId,
    width: size,
    height: size,
    colorBuffer,
    gbuffer: gb,
    zWinCount,
    firstWrites,
    zLoseCount,
    lightEvaluations,
    hiddenLightCount: allLights.length - visibleLights.length,
    undefinedNormalPixels,
    singularPairs,
    clampedChannels,
    geometryBytes,
    scratchBytes,
    traversalBytes,
    residentBytes,
    overdrawnFragments,
    forwardWastedEvaluations,
    wastedFragments,
    clippedPieceCount: built.clippedPieceCount,
    degenerateCount: built.degenerateCount,
    backFaceCount: built.backFaceCount,
    candidateTests,
    depthWrites: zWinCount,
    elapsedMs: t1 - t0,
    faceMeshMap: built.faceMeshMap,
  };
}

/** 像素解释：展开世界 P/N、反照率、每盏灯的距离/夹角/分量与最终截顶 */
export function inspectLightingPixel(
  frame: LightingFrameResult,
  scene: Scene,
  px: number,
  py: number,
): LightingPixelInfo | null {
  const idx = py * frame.width + px;
  const faceId = frame.gbuffer.faceId[idx];
  if (faceId === -1) return null;
  const P: Vec3Tuple = [
    frame.gbuffer.worldPos[idx * 3],
    frame.gbuffer.worldPos[idx * 3 + 1],
    frame.gbuffer.worldPos[idx * 3 + 2],
  ];
  const rawN: Vec3Tuple = [
    frame.gbuffer.normal[idx * 3],
    frame.gbuffer.normal[idx * 3 + 1],
    frame.gbuffer.normal[idx * 3 + 2],
  ];
  const albedo: RGB = {
    r: frame.gbuffer.albedo[idx * 3],
    g: frame.gbuffer.albedo[idx * 3 + 1],
    b: frame.gbuffer.albedo[idx * 3 + 2],
  };
  const shade = shadePixel(P, rawN, albedo, scene.ambient ?? rgb0(), scene.lights ?? []);
  return {
    px,
    py,
    faceId,
    meshId: frame.faceMeshMap.get(faceId) ?? '',
    worldPos: P,
    normal: shade.normal,
    rawNormalLength: shade.rawNormalLength,
    normalUndefined: shade.normalUndefined,
    albedo,
    ambientTerm: shade.ambientTerm,
    lights: shade.contributions,
    rawColor: shade.rawColor,
    finalColor: shade.finalColor,
    evaluatedLights: shade.evaluatedLights,
  };
}

/** 该像素上被近面替代的落败片元（前向方案会在此白算的灯数 = 条数 × 可见灯数） */
export function wastedFragmentsAt(frame: LightingFrameResult, px: number, py: number): WastedFragment[] {
  return frame.wastedFragments.filter((w) => w.px === px && w.py === py);
}

export interface LightMarker {
  light: PointLight;
  sx: number;
  sy: number;
  behind: boolean;
  inside: boolean;
}

/** 把灯位投影到屏幕，供画布叠加可拖拽标记 */
export function projectLightMarkers(scene: Scene): LightMarker[] {
  const view = lookAt(scene.camera.eye, scene.camera.target, scene.camera.up);
  const proj = perspective(scene.camera.fovYDeg, scene.camera.aspect, scene.camera.near, scene.camera.far);
  return (scene.lights ?? []).map((light) => {
    const pr = projectWorld(light.pos, view, proj, scene.resolution);
    return { light, sx: pr.sx, sy: pr.sy, behind: pr.behind, inside: pr.inside };
  });
}

export { transformNormal3, normalMatrix3 };
export type { LightScreenPiece };
