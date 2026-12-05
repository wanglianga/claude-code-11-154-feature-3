// 最小 4x4 列主序矩阵与向量数学（全部纯 CPU，无 WebGL 参与）

export type Mat4 = Float32Array; // 长度 16，列主序
export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

export function identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  // 结果 = a * b（列主序）
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[k * 4 + row] * b[col * 4 + k];
      }
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

export function transformPoint(m: Mat4, p: Vec3): Vec4 {
  const [x, y, z] = p;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
    m[3] * x + m[7] * y + m[11] * z + m[15],
  ];
}

/** 任意 4 元向量（含方向 w=0、齐次点 w=1）的矩阵变换 */
export function transformVec4(m: Mat4, p: Vec4): Vec4 {
  const [x, y, z, w] = p;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

export function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/**
 * 右手系 lookAt：相机位于 eye，朝向 target，即相机看向自身局部 -Z。
 * 与 WebGL/OpenGL 约定一致。
 */
export function lookAt(eye: Vec3, target: Vec3, upHint: Vec3): Mat4 {
  const f = normalize(sub3(target, eye)); // 相机 -Z 方向
  const s = normalize(cross(f, upHint)); // 相机 +X
  const u = cross(s, f); // 相机 +Y
  const m = identity();
  // 旋转部分（行主写法转列主序存储）
  m[0] = s[0]; m[4] = s[1]; m[8] = s[2];
  m[1] = u[0]; m[5] = u[1]; m[9] = u[2];
  m[2] = -f[0]; m[6] = -f[1]; m[10] = -f[2];
  // 平移
  m[12] = -dot3(s, eye);
  m[13] = -dot3(u, eye);
  m[14] = dot3(f, eye);
  return m;
}

/**
 * OpenGL 风格透视投影，输出裁剪坐标，约定：
 *   -w <= x,y,z <= w 为可见视锥（w>0 时）
 *   近平面 n、远平面 f，0 < n < f；相机面向 -Z。
 * 裁剪空间 z_clip 范围 [-w, w]，透视除法后 NDC z ∈ [-1,1]。
 */
export function perspective(fovYDeg: number, aspect: number, n: number, f: number): Mat4 {
  if (!(n > 0 && f > n)) {
    throw new Error(`透视参数非法：要求 0 < near < far，当前 near=${n}, far=${f}`);
  }
  const t = 1 / Math.tan((fovYDeg * Math.PI) / 360); // fov/2 的 tan 倒数
  const m = new Float32Array(16);
  m[0] = t / aspect;
  m[5] = t;
  m[10] = (f + n) / (n - f);
  m[11] = -1;
  m[14] = (2 * f * n) / (n - f);
  return m;
}

/** 平移 × 旋转（欧拉角，弧度，XYZ 顺序）× 缩放 合成的模型矩阵 */
export function modelMatrix(
  translation: Vec3,
  rotRad: Vec3,
  scale: Vec3,
): Mat4 {
  const [rx, ry, rz] = rotRad;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  // Rx
  const Rx = identity();
  Rx[5] = cx; Rx[6] = -sx; Rx[9] = sx; Rx[10] = cx;
  // Ry
  const Ry = identity();
  Ry[0] = cy; Ry[2] = sy; Ry[8] = -sy; Ry[10] = cy;
  // Rz
  const Rz = identity();
  Rz[0] = cz; Rz[4] = -sz; Rz[1] = sz; Rz[5] = cz;
  const R = multiply(multiply(Rz, Ry), Rx);

  const S = identity();
  S[0] = scale[0]; S[5] = scale[1]; S[10] = scale[2];

  const T = identity();
  T[12] = translation[0];
  T[13] = translation[1];
  T[14] = translation[2];

  return multiply(multiply(T, R), S);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * 取模型矩阵的线性部分（左上 3×3，列主序展平为 9 元素）。
 * 平移列不参与法线/方向变换。
 */
export function linearPart3(m: Mat4): Float32Array {
  return new Float32Array([
    m[0], m[1], m[2],
    m[4], m[5], m[6],
    m[8], m[9], m[10],
  ]);
}

/** 3×3 行列式（输入为列主序 9 元素） */
export function det3(a: Float32Array | number[]): number {
  // 列主序：元素 a[col*3+row]
  return (
    a[0] * (a[4] * a[8] - a[5] * a[7]) -
    a[3] * (a[1] * a[8] - a[2] * a[7]) +
    a[6] * (a[1] * a[5] - a[2] * a[4])
  );
}

/**
 * 法线矩阵 = 线性部分的逆转置（inverse-transpose），返回列主序 9 元素。
 * 对 3×3 矩阵 A 有 (A^-1)^T = 余子式矩阵 C / det(A)，可直接由余子式得到，
 * 避免“先求逆再转置”的两次转置。线性部分不可逆（det≈0）时抛错——
 * 本页要求物体矩阵的线性部分必须可逆，绝不允许把位置矩阵直接拿来变法线。
 */
export function normalMatrix3(m: Mat4): Float32Array {
  const a = linearPart3(m);
  const d = det3(a);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-12) {
    throw new Error(`模型矩阵线性部分不可逆（det=${d}），无法构造逆转置法线矩阵`);
  }
  // 余子式 C_ij（行 i 列 j），结果按列主序写入 out[col*3+row]
  const minor = (r0: number, r1: number, c0: number, c1: number): number =>
    a[c0 * 3 + r0] * a[c1 * 3 + r1] - a[c1 * 3 + r0] * a[c0 * 3 + r1];
  const c = [
    minor(1, 2, 1, 2), -minor(1, 2, 0, 2), minor(1, 2, 0, 1),
    -minor(0, 2, 1, 2), minor(0, 2, 0, 2), -minor(0, 2, 0, 1),
    minor(0, 1, 1, 2), -minor(0, 1, 0, 2), minor(0, 1, 0, 1),
  ];
  const out = new Float32Array(9);
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      out[col * 3 + row] = c[row * 3 + col] / d;
    }
  }
  return out;
}

/** 用 4×4 矩阵的线性部分变换方向向量（不加平移，不均质除法） */
export function transformDirection(m: Mat4, v: Vec3): Vec3 {
  const [x, y, z] = v;
  return [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
}

/** 用逆转置法线矩阵变换对象空间法线（结果未归一化，归一化留给插值之后） */
export function transformNormal3(nm: Float32Array, v: Vec3): Vec3 {
  const [x, y, z] = v;
  return [
    nm[0] * x + nm[3] * y + nm[6] * z,
    nm[1] * x + nm[4] * y + nm[7] * z,
    nm[2] * x + nm[5] * y + nm[8] * z,
  ];
}

/** 完整 4×4 仿射矩阵求逆（列主序）；不可逆时抛错 */
export function invertMat4(m: Mat4): Mat4 {
  const out = new Float32Array(16);
  const a: number[] = Array.from(m);
  // 标准行主矩阵 h[row][col]，右侧增广单位阵，做高斯-约旦消元
  const h: number[][] = Array.from({ length: 4 }, (_, row) => [
    a[row], a[4 + row], a[8 + row], a[12 + row],
    row === 0 ? 1 : 0, row === 1 ? 1 : 0, row === 2 ? 1 : 0, row === 3 ? 1 : 0,
  ]);
  for (let i = 0; i < 4; i++) {
    let piv = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(h[r][i]) > Math.abs(h[piv][i])) piv = r;
    if (Math.abs(h[piv][i]) < 1e-12) throw new Error('矩阵不可逆');
    [h[i], h[piv]] = [h[piv], h[i]];
    const pivVal = h[i][i];
    for (let c = 0; c < 8; c++) h[i][c] /= pivVal;
    for (let r = 0; r < 4; r++) {
      if (r === i) continue;
      const f = h[r][i];
      for (let c = 0; c < 8; c++) h[r][c] -= f * h[i][c];
    }
  }
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) out[col * 4 + row] = h[row][4 + col];
  }
  return out;
}

export interface ScreenProjection {
  /** 左下原点屏幕坐标（浮点，像素边界系） */
  sx: number;
  sy: number;
  /** NDC 深度 z/w ∈ [-1,1] */
  ndcZ: number;
  w: number;
  /** 点在相机后方（w<=0），不能上屏 */
  behind: boolean;
  /** 落在 [-1,1] NDC 方窗内 */
  inside: boolean;
}

/** 世界点 → 屏幕（与光栅器同一 view/proj 约定），供灯位标记与拖拽反投影 */
export function projectWorld(
  p: Vec3,
  view: Mat4,
  proj: Mat4,
  size: number,
): ScreenProjection {
  const vp = multiply(proj, view);
  const c = transformPoint(vp, p);
  const w = c[3];
  if (w <= 1e-9) {
    return { sx: NaN, sy: NaN, ndcZ: NaN, w, behind: true, inside: false };
  }
  const ndcX = c[0] / w;
  const ndcY = c[1] / w;
  const ndcZ = c[2] / w;
  return {
    sx: (ndcX + 1) * 0.5 * size,
    sy: (ndcY + 1) * 0.5 * size,
    ndcZ,
    w,
    behind: false,
    inside: ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1 && ndcZ >= -1 && ndcZ <= 1,
  };
}

/**
 * 屏幕像素（左下原点）+ 目标世界深度反投影为世界点。
 * 取该像素射线与世界平面 z=const（或给定锚点所在的相机空间深度平面）的交点，
 * 用于在画面上拖拽灯/物体时保持其原有深度。
 */
export function unprojectScreen(
  px: number,
  py: number,
  size: number,
  anchorWorld: Vec3,
  view: Mat4,
  proj: Mat4,
): Vec3 {
  const invView = invertMat4(view);
  // 锚点在相机空间的深度（相机看向 -Z，取其相机空间 z）
  const anchorCam = transformPoint(view, anchorWorld);
  const camZ = anchorCam[2];
  // 像素中心 → NDC
  const ndcX = ((px + 0.5) / size) * 2 - 1;
  const ndcY = ((py + 0.5) / size) * 2 - 1;
  // 反投影到相机空间 z=camZ 平面：先求 NDC=±1 处相机空间坐标再线性推到 camZ
  const invProj = invertMat4(proj);
  const near = (z: number): Vec3 => {
    const c = transformVec4(invProj, [ndcX, ndcY, z, 1]);
    return [c[0] / c[3], c[1] / c[3], c[2] / c[3]];
  };
  const pA = near(-1);
  const pB = near(1);
  const t = (camZ - pA[2]) / (pB[2] - pA[2]);
  const cam: Vec3 = [
    pA[0] + (pB[0] - pA[0]) * t,
    pA[1] + (pB[1] - pA[1]) * t,
    camZ,
  ];
  const w4 = transformVec4(invView, [cam[0], cam[1], cam[2], 1]);
  return [w4[0] / w4[3], w4[1] / w4[3], w4[2] / w4[3]];
}
