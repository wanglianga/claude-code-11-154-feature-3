// 纯 CPU 三维光栅管线
// 流程：模型/视图/投影 -> 齐次裁剪坐标 -> 六面裁剪 -> 透视除法 -> 屏幕映射
//       -> 边函数覆盖（逆时针绕序 + 规定边规则）-> 深度/颜色插值 -> 写缓冲
// 两种遍历策略（direct-bbox / tiled-bin）产出完全相同的覆盖与像素结果，
// 仅候选样本测试数、分箱引用等统计不同。

import { clipTriangle } from './clipper';
import {
  lookAt,
  modelMatrix,
  multiply,
  perspective,
  transformPoint,
} from './math';
import type {
  ClipVertex,
  ClippedTriangle,
  FrameResult,
  RGB,
  SampleTrace,
  Scene,
  TileStats,
  TraversalStrategy,
  TriangleMesh,
} from './types';

const AREA_EPS = 1e-12;
export const TILE_SIZE = 32;

/** 透视除法并映射到屏幕后的裁剪片段（左下原点，y 向上） */
export interface ScreenVertex {
  sx: number;
  sy: number;
  /** NDC 深度 z/w ∈ [-1,1] */
  ndcZ: number;
  w: number;
  color: RGB;
  bary: [number, number, number];
}

export interface ScreenPiece {
  faceId: number;
  meshId: string;
  /** 同面号裁剪出的第几片（0 起） */
  clipPiece: number;
  v: [ScreenVertex, ScreenVertex, ScreenVertex];
  /** 屏幕空间 2 倍有向面积（CCW 为正），构建时一次性算好 */
  area2: number;
}

export interface RenderOutput extends FrameResult {
  /** 本帧全部屏幕片段，供像素检查器展开追踪 */
  pieces: ScreenPiece[];
  /** 全局面号 -> meshId */
  faceMeshMap: Map<number, string>;
}

/** 有向边 A->B 在 P 处的边函数（左下屏幕坐标，y 向上；CCW 内部为正） */
function edgeFn(
  ax: number, ay: number, bx: number, by: number,
  px: number, py: number,
): number {
  return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
}

/**
 * 规定的边纳入规则：样本落在有向边上（E≈0）时，
 * 仅当 dy>0，或 dy==0 且 dx<0（指向左的水平边）才纳入。
 * 反向共享边的判定互补，因此既不重复也不留缝。
 */
function edgeAcceptsZero(dx: number, dy: number): boolean {
  return dy > 0 || (dy === 0 && dx < 0);
}

// 数值零容差仅用于把浮点步进后的边值分类为“在边上”，
// 边上样本仍由 acceptZero 单边规则决定，反向边互补，不属于双侧加容差填缝。
const ON_EDGE_EPS = 1e-9;

/** 边值三分类：严格在内 / 严格在外 / 压边（压边时交由单边规则） */
function edgeInside(e: number, acceptZero: boolean): boolean {
  if (e > ON_EDGE_EPS) return true;
  if (e < -ON_EDGE_EPS) return false;
  return acceptZero;
}

interface EdgeCtx {
  ax: number; ay: number; dx: number; dy: number;
  acceptZero: boolean;
}

function makeEdges(p: ScreenPiece): EdgeCtx[] {
  const v = p.v;
  // 边 i 与对顶点 i 对应：边0=v1->v2，边1=v2->v0，边2=v0->v1
  const pairs: Array<[number, number]> = [[1, 2], [2, 0], [0, 1]];
  return pairs.map(([i, j]) => {
    const dx = v[j].sx - v[i].sx;
    const dy = v[j].sy - v[i].sy;
    return {
      ax: v[i].sx, ay: v[i].sy, dx, dy,
      acceptZero: edgeAcceptsZero(dx, dy),
    };
  });
}

/** 在像素中心 (px+0.5, py+0.5) 处评估三边，返回边值、覆盖结果与屏幕重心 */
function evaluateSample(
  p: ScreenPiece,
  edges: EdgeCtx[],
  px: number,
  py: number,
): { edgeValues: [number, number, number]; covered: boolean; lambda: [number, number, number] } {
  const sx = px + 0.5;
  const sy = py + 0.5;
  const e0 = edgeFn(edges[0].ax, edges[0].ay, edges[0].ax + edges[0].dx, edges[0].ay + edges[0].dy, sx, sy);
  const e1 = edgeFn(edges[1].ax, edges[1].ay, edges[1].ax + edges[1].dx, edges[1].ay + edges[1].dy, sx, sy);
  const e2 = edgeFn(edges[2].ax, edges[2].ay, edges[2].ax + edges[2].dx, edges[2].ay + edges[2].dy, sx, sy);
  const ev: [number, number, number] = [e0, e1, e2];
  const covered =
    edgeInside(e0, edges[0].acceptZero) &&
    edgeInside(e1, edges[1].acceptZero) &&
    edgeInside(e2, edges[2].acceptZero);
  const lambda: [number, number, number] = [e0 / p.area2, e1 / p.area2, e2 / p.area2];
  return { edgeValues: ev, covered, lambda };
}

/**
 * 增量边函数：返回某行首像素中心处的三个边值，以及每右移/上移一个像素的增量。
 * E(P) = dx*(py-ay) - dy*(px-ax)，故 ΔE/Δpx = -dy，ΔE/Δpy = dx。
 */
function rowEdgeStart(
  edges: EdgeCtx[],
  px0: number,
  py: number,
): { e: [number, number, number]; stepX: [number, number, number]; stepY: [number, number, number] } {
  const sx = px0 + 0.5;
  const sy = py + 0.5;
  const e: [number, number, number] = [0, 0, 0];
  const stepX: [number, number, number] = [0, 0, 0];
  const stepY: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const ed = edges[i];
    e[i] = edgeFn(ed.ax, ed.ay, ed.ax + ed.dx, ed.ay + ed.dy, sx, sy);
    stepX[i] = -ed.dy;
    stepY[i] = ed.dx;
  }
  return { e, stepX, stepY };
}

/** 屏幕线性深度：λ 加权 z/w，再从 NDC[-1,1] 映到 [0,1]，越小越近（供检查器复用） */
export function sampleDepth(p: ScreenPiece, lambda: [number, number, number]): number {
  const ndcZ =
    lambda[0] * p.v[0].ndcZ +
    lambda[1] * p.v[1].ndcZ +
    lambda[2] * p.v[2].ndcZ;
  return ndcZ * 0.5 + 0.5;
}

/** 透视校正颜色：Σ(λ c / w) / Σ(λ / w)（供检查器复用）。注意深度不做此校正。 */
export function sampleColor(p: ScreenPiece, lambda: [number, number, number]): RGB {
  const invW0 = 1 / p.v[0].w;
  const invW1 = 1 / p.v[1].w;
  const invW2 = 1 / p.v[2].w;
  const denom = lambda[0] * invW0 + lambda[1] * invW1 + lambda[2] * invW2;
  const mix = (ci: 'r' | 'g' | 'b'): number => {
    const num =
      lambda[0] * invW0 * p.v[0].color[ci] +
      lambda[1] * invW1 * p.v[1].color[ci] +
      lambda[2] * invW2 * p.v[2].color[ci];
    return num / denom;
  };
  return { r: mix('r'), g: mix('g'), b: mix('b') };
}

function pieceBBoxPixel(p: ScreenPiece, size: number): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of p.v) {
    minX = Math.min(minX, v.sx);
    maxX = Math.max(maxX, v.sx);
    minY = Math.min(minY, v.sy);
    maxY = Math.max(maxY, v.sy);
  }
  // 样本中心 px+0.5 落在屏幕坐标区间内
  const px0 = Math.max(0, Math.ceil(minX - 0.5));
  const py0 = Math.max(0, Math.ceil(minY - 0.5));
  const px1 = Math.min(size - 1, Math.floor(maxX - 0.5));
  const py1 = Math.min(size - 1, Math.floor(maxY - 0.5));
  return [px0, py0, px1, py1];
}

/** 变换 + 裁剪阶段，产出全部屏幕片段与逐面片段数 */
function buildScreenPieces(scene: Scene): {
  pieces: ScreenPiece[];
  piecesPerFace: Map<number, number>;
  faceMeshMap: Map<number, string>;
  clippedPieceCount: number;
  degenerateCount: number;
  backFaceCount: number;
} {
  const { camera, meshes, resolution } = scene;
  const view = lookAt(camera.eye, camera.target, camera.up);
  const proj = perspective(camera.fovYDeg, camera.aspect, camera.near, camera.far);
  const viewProj = multiply(proj, view);

  const pieces: ScreenPiece[] = [];
  const piecesPerFace = new Map<number, number>();
  const faceMeshMap = new Map<number, string>();
  let clippedPieceCount = 0;
  let degenerateCount = 0;
  let backFaceCount = 0;
  let globalFaceId = 0;

  for (const mesh of meshes) {
    if (!mesh.visible) {
      globalFaceId += mesh.indices.length / 3;
      continue;
    }
    const mvp = multiply(viewProj, new Float32Array(mesh.modelMatrix));
    // 先把模型顶点变换到裁剪空间，避免同一顶点重复算
    const clipVerts: ClipVertex[] = mesh.vertices.map((mv) => {
      const cp = transformPoint(mvp, mv.pos);
      return { v: cp, color: { ...mv.color }, bary: [0, 0, 0] };
    });

    for (let f = 0; f < mesh.indices.length; f += 3) {
      const localFace = f / 3;
      // 有显式稳定面号时沿用（编辑增删不改变旧面号），否则按全局序号
      const faceId = mesh.faceIds ? mesh.faceIds[localFace] : globalFaceId;
      globalFaceId++;
      faceMeshMap.set(faceId, mesh.id);
      const i0 = mesh.indices[f];
      const i1 = mesh.indices[f + 1];
      const i2 = mesh.indices[f + 2];
      const tri: [ClipVertex, ClipVertex, ClipVertex] = [
        { ...clipVerts[i0], bary: [1, 0, 0] },
        { ...clipVerts[i1], bary: [0, 1, 0] },
        { ...clipVerts[i2], bary: [0, 0, 1] },
      ];
      let clipped: ClippedTriangle[];
      try {
        clipped = clipTriangle(faceId, mesh.id, tri);
      } catch {
        clipped = [];
      }
      if (clipped.length === 0) continue;
      piecesPerFace.set(faceId, clipped.length);
      clippedPieceCount += clipped.length;

      clipped.forEach((ct, pieceIdx) => {
        const sv = ct.verts.map((cv): ScreenVertex => {
          const w = cv.v[3];
          const ndcX = cv.v[0] / w;
          const ndcY = cv.v[1] / w;
          const ndcZ = cv.v[2] / w;
          return {
            sx: (ndcX + 1) * 0.5 * resolution,
            sy: (ndcY + 1) * 0.5 * resolution,
            ndcZ,
            w,
            color: cv.color,
            bary: cv.bary,
          };
        }) as [ScreenVertex, ScreenVertex, ScreenVertex];
        // 屏幕空间 2 倍有向面积 = 任一环视叉积（三个循环叉积数值相同，不能相加）
        const area2 = edgeFn(sv[0].sx, sv[0].sy, sv[1].sx, sv[1].sy, sv[2].sx, sv[2].sy);
        if (Math.abs(area2) <= AREA_EPS) {
          degenerateCount++;
          return; // 退化片不画
        }
        if (area2 < 0) {
          backFaceCount++;
          return; // 统一逆时针绕序：屏幕空间顺时针即背面
        }
        pieces.push({ faceId, meshId: mesh.id, clipPiece: pieceIdx, v: sv, area2 });
      });
    }
  }
  return { pieces, piecesPerFace, faceMeshMap, clippedPieceCount, degenerateCount, backFaceCount };
}

interface Buffers {
  color: Float32Array;
  depth: Float32Array;
  face: Int32Array;
}

function createBuffers(size: number, bg: RGB): Buffers {
  const n = size * size;
  const color = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    color[i * 3] = bg.r;
    color[i * 3 + 1] = bg.g;
    color[i * 3 + 2] = bg.b;
  }
  const depth = new Float32Array(n).fill(1); // 1 = 最远
  const face = new Int32Array(n).fill(-1);
  return { color, depth, face };
}

/** 深度裁决：更小者胜；完全同深度时原面号小者胜。
 *  深度以 Float32 驻留，需用覆盖 f32 舍入的相对容差识别“同深度”。 */
function depthWins(depth: Float32Array, face: Int32Array, idx: number, d: number, faceId: number): boolean {
  const cur = depth[idx];
  const tol = 1e-7 * Math.max(1, Math.abs(cur), Math.abs(d));
  if (d < cur - tol) return true;
  if (Math.abs(d - cur) <= tol) return faceId < face[idx];
  return false;
}

/** 与 depthWins 一致的同深度判定（像素检查器复用） */
function sameDepth(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));
}

interface Counters {
  candidateTests: number;
  depthWrites: number;
  binReferences: number;
  fullCoverSkips: number;
  blockRejects: number;
  tileStats: Map<number, TileStats>;
}

/** 每个片段一次性算好的插值系数（都是屏幕重心 λ 的线性函数，可增量步进） */
interface InterpCoeffs {
  z: [number, number, number];
  invW: [number, number, number];
  ar: [number, number, number];
  ag: [number, number, number];
  ab: [number, number, number];
}

function makeInterp(p: ScreenPiece): InterpCoeffs {
  const c: InterpCoeffs = {
    z: [p.v[0].ndcZ, p.v[1].ndcZ, p.v[2].ndcZ],
    invW: [1 / p.v[0].w, 1 / p.v[1].w, 1 / p.v[2].w],
    ar: [0, 0, 0], ag: [0, 0, 0], ab: [0, 0, 0],
  };
  for (let i = 0; i < 3; i++) {
    c.ar[i] = c.invW[i] * p.v[i].color.r;
    c.ag[i] = c.invW[i] * p.v[i].color.g;
    c.ab[i] = c.invW[i] * p.v[i].color.b;
  }
  return c;
}

/** 由三边值直接求屏幕线性深度（[0,1]）与透视校正颜色；深度不做透视校正 */
function interpAt(e: [number, number, number], area2: number, ic: InterpCoeffs): { d: number; r: number; g: number; b: number } {
  const ndc = (e[0] * ic.z[0] + e[1] * ic.z[1] + e[2] * ic.z[2]) / area2;
  const den = (e[0] * ic.invW[0] + e[1] * ic.invW[1] + e[2] * ic.invW[2]) / area2;
  const nr = (e[0] * ic.ar[0] + e[1] * ic.ar[1] + e[2] * ic.ar[2]) / area2;
  const ng = (e[0] * ic.ag[0] + e[1] * ic.ag[1] + e[2] * ic.ag[2]) / area2;
  const nb = (e[0] * ic.ab[0] + e[1] * ic.ab[1] + e[2] * ic.ab[2]) / area2;
  return { d: ndc * 0.5 + 0.5, r: nr / den, g: ng / den, b: nb / den };
}

function rasterDirect(
  pieces: ScreenPiece[],
  size: number,
  buf: Buffers,
): Counters {
  const c: Counters = {
    candidateTests: 0, depthWrites: 0, binReferences: 0,
    fullCoverSkips: 0, blockRejects: 0, tileStats: new Map(),
  };
  for (const p of pieces) {
    const edges = makeEdges(p);
    const ic = makeInterp(p);
    const [px0, py0, px1, py1] = pieceBBoxPixel(p, size);
    if (px0 > px1 || py0 > py1) continue;
    for (let py = py0; py <= py1; py++) {
      const { e, stepX } = rowEdgeStart(edges, px0, py);
      for (let px = px0; px <= px1; px++) {
        c.candidateTests++;
        const covered =
          edgeInside(e[0], edges[0].acceptZero) &&
          edgeInside(e[1], edges[1].acceptZero) &&
          edgeInside(e[2], edges[2].acceptZero);
        if (covered) {
          const { d, r, g, b } = interpAt(e, p.area2, ic);
          const idx = py * size + px;
          if (depthWins(buf.depth, buf.face, idx, d, p.faceId)) {
            buf.depth[idx] = d;
            buf.face[idx] = p.faceId;
            buf.color[idx * 3] = r;
            buf.color[idx * 3 + 1] = g;
            buf.color[idx * 3 + 2] = b;
            c.depthWrites++;
          }
        }
        e[0] += stepX[0]; e[1] += stepX[1]; e[2] += stepX[2];
      }
    }
  }
  return c;
}

/** 块角边函数界：返回 min/max（四角）帮助整块排除/整块覆盖 */
function tileCornerEdgeRange(edges: EdgeCtx[], tx0: number, ty0: number, tx1: number, ty1: number) {
  const corners: Array<[number, number]> = [
    [tx0, ty0], [tx1, ty0], [tx1, ty1], [tx0, ty1],
  ];
  const mins: number[] = [Infinity, Infinity, Infinity];
  const maxs: number[] = [-Infinity, -Infinity, -Infinity];
  for (const [cx, cy] of corners) {
    for (let i = 0; i < 3; i++) {
      const e = edgeFn(edges[i].ax, edges[i].ay, edges[i].ax + edges[i].dx, edges[i].ay + edges[i].dy, cx, cy);
      mins[i] = Math.min(mins[i], e);
      maxs[i] = Math.max(maxs[i], e);
    }
  }
  return { mins, maxs };
}

function rasterTiled(
  pieces: ScreenPiece[],
  size: number,
  buf: Buffers,
): Counters {
  const tilesX = Math.ceil(size / TILE_SIZE);
  const tilesY = Math.ceil(size / TILE_SIZE);
  // 首次分箱：每个屏块保存引用的片段下标（跨块面在每个覆盖块各引用一次）
  const bins: number[][] = Array.from({ length: tilesX * tilesY }, () => []);
  const c: Counters = {
    candidateTests: 0, depthWrites: 0, binReferences: 0,
    fullCoverSkips: 0, blockRejects: 0, tileStats: new Map(),
  };
  const bboxes: Array<[number, number, number, number]> = [];

  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    const [px0, py0, px1, py1] = pieceBBoxPixel(p, size);
    bboxes[pi] = [px0, py0, px1, py1];
    if (px0 > px1 || py0 > py1) continue;
    const tx0 = Math.floor(px0 / TILE_SIZE);
    const tx1 = Math.floor(px1 / TILE_SIZE);
    const ty0 = Math.floor(py0 / TILE_SIZE);
    const ty1 = Math.floor(py1 / TILE_SIZE);
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        bins[ty * tilesX + tx].push(pi);
        c.binReferences++;
      }
    }
  }

  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const tileIdx = ty * tilesX + tx;
      const refs = bins[tileIdx];
      if (refs.length === 0) continue;
      const stat: TileStats = {
        tileX: tx, tileY: ty, binReferences: refs.length,
        candidateTests: 0, fullCoverSkips: 0, blockRejects: 0,
      };
      const qx0 = tx * TILE_SIZE;
      const qy0 = ty * TILE_SIZE;
      const qx1 = Math.min(size - 1, (tx + 1) * TILE_SIZE - 1);
      const qy1 = Math.min(size - 1, (ty + 1) * TILE_SIZE - 1);
      // 块角取像素中心的最外边界
      const cx0 = qx0 + 0.5, cy0 = qy0 + 0.5;
      const cx1 = qx1 + 0.5, cy1 = qy1 + 0.5;

      for (const pi of refs) {
        const p = pieces[pi];
        const edges = makeEdges(p);
        const ic = makeInterp(p);
        const [px0, py0, px1, py1] = bboxes[pi];
        const { mins, maxs } = tileCornerEdgeRange(edges, cx0, cy0, cx1, cy1);
        // 任一边四角全部严格在外 -> 整块不覆盖
        if (maxs.some((m) => m < -ON_EDGE_EPS)) {
          c.blockRejects++;
          stat.blockRejects++;
          continue;
        }
        // 三边四角全部严格在内 -> 整块全覆盖，省逐样本覆盖判定
        const fullCover = mins.every((m) => m > ON_EDGE_EPS);
        const ix0 = Math.max(px0, qx0);
        const iy0 = Math.max(py0, qy0);
        const ix1 = Math.min(px1, qx1);
        const iy1 = Math.min(py1, qy1);
        if (fullCover) {
          c.fullCoverSkips++;
          stat.fullCoverSkips++;
        }
        for (let py = iy0; py <= iy1; py++) {
          const { e, stepX } = rowEdgeStart(edges, ix0, py);
          for (let px = ix0; px <= ix1; px++) {
            let covered: boolean;
            if (fullCover) {
              covered = true; // 覆盖已知，仍逐样本增量算边值以插值深度/颜色
            } else {
              c.candidateTests++;
              stat.candidateTests++;
              covered =
                edgeInside(e[0], edges[0].acceptZero) &&
                edgeInside(e[1], edges[1].acceptZero) &&
                edgeInside(e[2], edges[2].acceptZero);
            }
            if (covered) {
              const { d, r, g, b } = interpAt(e, p.area2, ic);
              const idx = py * size + px;
              if (depthWins(buf.depth, buf.face, idx, d, p.faceId)) {
                buf.depth[idx] = d;
                buf.face[idx] = p.faceId;
                buf.color[idx * 3] = r;
                buf.color[idx * 3 + 1] = g;
                buf.color[idx * 3 + 2] = b;
                c.depthWrites++;
              }
            }
            e[0] += stepX[0]; e[1] += stepX[1]; e[2] += stepX[2];
          }
        }
      }
      c.tileStats.set(tileIdx, stat);
    }
  }
  return c;
}

/** 渲染一帧。frameId 由调用方递增传入，保证相机稿/裁剪/像素解释同帧对应 */
export function renderFrame(scene: Scene, strategy: TraversalStrategy, frameId: number): RenderOutput {
  const t0 = performance.now();
  const size = scene.resolution;
  const built = buildScreenPieces(scene);
  const buf = createBuffers(size, scene.background);
  const counters =
    strategy === 'direct-bbox'
      ? rasterDirect(built.pieces, size, buf)
      : rasterTiled(built.pieces, size, buf);
  const t1 = performance.now();

  // 常驻数组峰值：颜色/深度/面号缓冲 + 分箱引用（Int32 等价 4 字节/引用）
  const bufferBytes = buf.color.byteLength + buf.depth.byteLength + buf.face.byteLength;
  const binBytes =
    strategy === 'tiled-bin'
      ? counters.binReferences * 4 + Math.ceil(size / TILE_SIZE) ** 2 * 16
      : 0;

  return {
    frameId,
    width: size,
    height: size,
    colorBuffer: buf.color,
    depthBuffer: buf.depth,
    faceIdBuffer: buf.face,
    clippedPieceCount: built.clippedPieceCount,
    degenerateCount: built.degenerateCount,
    backFaceCount: built.backFaceCount,
    depthWrites: counters.depthWrites,
    candidateTests: counters.candidateTests,
    binReferences: counters.binReferences,
    residentBytes: bufferBytes + binBytes,
    strategy,
    tileStats: [...counters.tileStats.values()],
    piecesPerFace: built.piecesPerFace,
    elapsedMs: t1 - t0,
    pieces: built.pieces,
    faceMeshMap: built.faceMeshMap,
  };
}

/**
 * 像素检查器：对指定像素重放本帧全部候选片段，
 * 展开原面、裁剪片、边函数、λ、w 与胜出深度。
 */
export function inspectPixel(frame: RenderOutput, px: number, py: number): SampleTrace[] {
  const traces: SampleTrace[] = [];
  const idx = py * frame.width + px;
  const winnerFace = frame.faceIdBuffer[idx];
  const winnerDepth = frame.depthBuffer[idx];

  for (const p of frame.pieces) {
    const [px0, py0, px1, py1] = pieceBBoxPixel(p, frame.width);
    if (px < px0 || px > px1 || py < py0 || py > py1) continue;
    const edges = makeEdges(p);
    const ev = evaluateSample(p, edges, px, py);
    const d = ev.covered ? sampleDepth(p, ev.lambda) : NaN;
    const col = ev.covered ? sampleColor(p, ev.lambda) : { r: 0, g: 0, b: 0 };
    let rejectReason: SampleTrace['rejectReason'];
    let wroteDepth = false;
    if (!ev.covered) {
      rejectReason = 'outside';
    } else if (p.faceId === winnerFace && sameDepth(d, winnerDepth)) {
      wroteDepth = true;
    } else if (sameDepth(d, winnerDepth)) {
      rejectReason = 'tie-face';
    } else {
      rejectReason = 'occluded';
    }
    traces.push({
      frameId: frame.frameId,
      px, py,
      faceId: p.faceId,
      meshId: p.meshId,
      clipPiece: p.clipPiece,
      edgeValues: ev.edgeValues,
      lambda: ev.lambda,
      w: [p.v[0].w, p.v[1].w, p.v[2].w],
      depth: Number.isNaN(d) ? NaN : d,
      color: col,
      covered: ev.covered,
      wroteDepth,
      rejectReason,
      strategy: frame.strategy,
    });
  }
  // 胜出样本置顶，其余按面号、片号稳定排序，便于对照
  traces.sort((a, b) => {
    if (a.wroteDepth !== b.wroteDepth) return a.wroteDepth ? -1 : 1;
    return a.faceId - b.faceId || a.clipPiece - b.clipPiece;
  });
  return traces;
}

/** 供 UI 从平移/欧拉角/缩放构造模型矩阵的便捷导出 */
export function composeModelMatrix(
  translation: [number, number, number],
  rotRad: [number, number, number],
  scale: [number, number, number],
): number[] {
  return Array.from(modelMatrix(translation, rotRad, scale));
}

// ---- 多光源着色页复用件：与本文件同一套边函数/包围框/深度裁决，不允许另立规则 ----
export { edgeFn, edgeAcceptsZero, edgeInside, makeEdges, rowEdgeStart, pieceBBoxPixel, depthWins, sameDepth };
export { ON_EDGE_EPS, AREA_EPS };
export type { EdgeCtx, Buffers };
