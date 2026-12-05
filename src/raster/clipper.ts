// 齐次裁剪空间六面裁剪（Sutherland–Hodgman）
// 视锥条件（w > 0）：-w <= x,y,z <= w，依次对左/右/下/上/近/远六个半空间裁剪。
// 边上新顶点的齐次坐标、线性 RGB 颜色、对原三角的重心权重都用同一个线性参数 t 插入。
// clipTriangleGeneric 泛型版允许携带任意随边插值的属性（光照页的世界点/法线/反照率），
// 原有 clipTriangle 只是它针对 ClipVertex 的特化行为，输出规则保持不变。

import type { ClipVertex, ClippedTriangle, RGB } from './types';

/** 齐次坐标四元组（types.ts 未导出 Vec4，裁剪模块在本地声明） */
export type Vec4 = [number, number, number, number];

const EPS = 1e-9;

type Plane = (p: { v: Vec4 }) => number; // 返回有符号距离，>=0 表示在内侧

// 近平面优先：先裁掉 w<=0 区域，保证后续四个平面工作时所有保留顶点 w>0，
// 避免相机后方顶点破坏 x/y 平面代数判定。
const PLANES: Plane[] = [
  (p) => p.v[3] + p.v[2], // 近：  z >= -w
  (p) => p.v[3] - p.v[2], // 远：  z <=  w
  (p) => p.v[3] + p.v[0], // 左：  x >= -w  => w + x >= 0
  (p) => p.v[3] - p.v[0], // 右：  x <=  w  => w - x >= 0
  (p) => p.v[3] + p.v[1], // 下：  y >= -w
  (p) => p.v[3] - p.v[1], // 上：  y <=  w
];

function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

/**
 * 用同一个 t 插值整个裁剪顶点：齐次坐标（含 w）、颜色、原三角重心。
 * 重心是对原三角形顶点的仿射权重，在裁剪空间的直线边上线性插值后仍和为 1。
 */
function interpolateClipVertex(s: ClipVertex, e: ClipVertex, t: number): ClipVertex {
  return {
    v: [
      s.v[0] + (e.v[0] - s.v[0]) * t,
      s.v[1] + (e.v[1] - s.v[1]) * t,
      s.v[2] + (e.v[2] - s.v[2]) * t,
      s.v[3] + (e.v[3] - s.v[3]) * t,
    ],
    color: lerpRGB(s.color, e.color, t),
    bary: [
      s.bary[0] + (e.bary[0] - s.bary[0]) * t,
      s.bary[1] + (e.bary[1] - s.bary[1]) * t,
      s.bary[2] + (e.bary[2] - s.bary[2]) * t,
    ],
  };
}

/** 泛型裁剪顶点：至少带齐次坐标 v，其余属性由 lerpExtra 用同一 t 插值 */
export interface GenericClipVertex {
  v: Vec4;
}

export interface GenericClippedTriangle<T extends GenericClipVertex> {
  faceId: number;
  meshId: string;
  verts: [T, T, T];
}

function lerpVec4(s: Vec4, e: Vec4, t: number): Vec4 {
  return [
    s[0] + (e[0] - s[0]) * t,
    s[1] + (e[1] - s[1]) * t,
    s[2] + (e[2] - s[2]) * t,
    s[3] + (e[3] - s[3]) * t,
  ];
}

function lerpTuple3(s: [number, number, number], e: [number, number, number], t: number): [number, number, number] {
  return [
    s[0] + (e[0] - s[0]) * t,
    s[1] + (e[1] - s[1]) * t,
    s[2] + (e[2] - s[2]) * t,
  ];
}

/**
 * 泛型 Sutherland–Hodgman：平面判定只看 v；齐次坐标与调用方的自定义属性
 * （lerpExtra）必须用同一个交点参数 t 插值，保证属性沿裁剪边线性。
 */
export function clipTriangleGeneric<T extends GenericClipVertex>(
  faceId: number,
  meshId: string,
  verts: [T, T, T],
  lerpExtra: (s: T, e: T, t: number) => Omit<T, 'v'>,
): GenericClippedTriangle<T>[] {
  let poly: T[] = [verts[0], verts[1], verts[2]];
  for (const plane of PLANES) {
    if (poly.length === 0) break;
    const out: T[] = [];
    for (let i = 0; i < poly.length; i++) {
      const s = poly[i];
      const e = poly[(i + 1) % poly.length];
      const dS = plane(s);
      const dE = plane(e);
      const sIn = dS >= -EPS;
      const eIn = dE >= -EPS;
      if (sIn && eIn) {
        out.push(e);
      } else if (sIn !== eIn) {
        const t = dS / (dS - dE); // 交点参数
        const extra = lerpExtra(s, e, t);
        out.push({ ...(extra as object), v: lerpVec4(s.v, e.v, t) } as T);
        if (!sIn && eIn) out.push(e);
      }
      // 都在外侧：无输出
    }
    poly = out;
  }
  if (poly.length < 3) return [];
  const pieces: GenericClippedTriangle<T>[] = [];
  // 扇形三角化；产生的退化片交给光栅器统一识别并丢弃
  for (let i = 1; i + 1 < poly.length; i++) {
    pieces.push({ faceId, meshId, verts: [poly[0], poly[i], poly[i + 1]] });
  }
  return pieces;
}

/** 三维向量元组的同参数线性插值（光照页世界点/法线复用） */
export function lerpVec3Tuple(
  s: [number, number, number],
  e: [number, number, number],
  t: number,
): [number, number, number] {
  return lerpTuple3(s, e, t);
}

function clipAgainstPlaneLegacy(polyIn: ClipVertex[], plane: Plane): ClipVertex[] {
  if (polyIn.length === 0) return polyIn;
  const out: ClipVertex[] = [];
  for (let i = 0; i < polyIn.length; i++) {
    const s = polyIn[i];
    const e = polyIn[(i + 1) % polyIn.length];
    const dS = plane(s);
    const dE = plane(e);
    const sIn = dS >= -EPS;
    const eIn = dE >= -EPS;
    if (sIn && eIn) {
      out.push(e);
    } else if (sIn && !eIn) {
      const t = dS / (dS - dE); // 交点参数，dS>=0, dE<0
      out.push(interpolateClipVertex(s, e, t));
    } else if (!sIn && eIn) {
      const t = dS / (dS - dE);
      out.push(interpolateClipVertex(s, e, t));
      out.push(e);
    }
    // 都在外侧：无输出
  }
  return out;
}

/**
 * 裁剪一个三角形，输出 0..n 个三角片段（多边形扇形三角化）。
 * faceId 原样透传——裁成多少片都还是同一个物体，面号不变。
 */
export function clipTriangle(
  faceId: number,
  meshId: string,
  verts: [ClipVertex, ClipVertex, ClipVertex],
): ClippedTriangle[] {
  let poly: ClipVertex[] = [verts[0], verts[1], verts[2]];
  for (const plane of PLANES) {
    poly = clipAgainstPlaneLegacy(poly, plane);
    if (poly.length < 3) return [];
  }
  const pieces: ClippedTriangle[] = [];
  // 扇形三角化；产生的退化片交给光栅器统一识别并丢弃
  for (let i = 1; i + 1 < poly.length; i++) {
    pieces.push({
      faceId,
      meshId,
      verts: [poly[0], poly[i], poly[i + 1]],
    });
  }
  return pieces;
}
