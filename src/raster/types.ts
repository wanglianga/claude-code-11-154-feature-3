// 全局类型定义：场景、网格、相机、管线产物

export type Vec3Tuple = [number, number, number];

/** 线性 RGB 顶点颜色，各分量限定 [0,1]（sRGB 转换由显示层负责） */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/**
 * 点光源：世界空间位置 L 与非负线性 RGB 强度 I（各通道允许 >1，最终截顶）。
 * hidden=true 仅在编辑/渲染时跳过，定义本身保留，可随时恢复。
 */
export interface PointLight {
  id: string;
  name: string;
  pos: Vec3Tuple;
  /** 非负线性 RGB 强度；允许大于 1，着色后统一截到 [0,1] */
  intensity: RGB;
  /** 隐藏：不参与着色，但不从场景定义中删除 */
  hidden: boolean;
}

/** 场景中的一个顶点：模型空间位置 + 线性 RGB 颜色 + 非零对象空间法线（光照页需要） */
export interface MeshVertex {
  pos: Vec3Tuple;
  color: RGB;
  /**
   * 对象空间法线，要求非零向量；光照管线用模型矩阵线性部分的逆转置变换它。
   * 基础光栅页不使用，故为可选；进入光照页的网格必须提供，否则渲染被拒绝并报错。
   */
  normal?: Vec3Tuple;
}

/**
 * 三角网格。
 * indices 中每 3 个顶点索引组成一个三角形；三角形在数组中的序号
 * （faceId = 该三角形在 faces 中的下标）在裁剪、分箱、像素追踪全程保持稳定，
 * 裁剪产生多个片段也不会改变其来源面号。
 */
export interface TriangleMesh {
  id: string;
  name: string;
  vertices: MeshVertex[];
  /** 长度为 3 的倍数 */
  indices: number[];
  /**
   * 可选稳定面号（每三角形一个，与 indices 中三角形顺序对齐）。
   * 编辑增删面时保留既有面号不变；缺省时由光栅器按序号分配。
   * 同深度仲裁与像素追踪都使用该号。
   */
  faceIds?: number[];
  /** 模型矩阵（列主序 4x4），把模型空间变到世界空间 */
  modelMatrix: number[];
  visible: boolean;
}

/** 透视相机：相机固定面向负 Z（右手系 lookAt 约定） */
export interface PerspectiveCamera {
  eye: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  /** 垂直视场角（度） */
  fovYDeg: number;
  aspect: number;
  /** 近/远平面，要求 0 < n < f */
  near: number;
  far: number;
}

export interface Scene {
  meshes: TriangleMesh[];
  camera: PerspectiveCamera;
  /** 输出正方形边长（像素），实验台固定 1024 */
  resolution: number;
  background: RGB;
  /** 点光源列表（仅多光源着色页使用；基础光栅页忽略） */
  lights?: PointLight[];
  /** 环境光线性 RGB（每通道直接加在反照率上），缺省视为全 0 */
  ambient?: RGB;
}

/** 齐次裁剪空间顶点（透视除法之前） */
export interface ClipVertex {
  /** 齐次坐标 [x,y,z,w] */
  v: [number, number, number, number];
  /** 随同一线性参数插值得到的线性 RGB */
  color: RGB;
  /** 对原三角形三个顶点的重心权重，之和为 1（裁剪边上线性插值保持） */
  bary: [number, number, number];
}

/** 裁剪输出的一个三角片段，faceId 始终指向原始三角形 */
export interface ClippedTriangle {
  faceId: number;
  meshId: string;
  verts: [ClipVertex, ClipVertex, ClipVertex];
}

/** 光栅化期间一个候选像素样本的完整追踪记录 */
export interface SampleTrace {
  /** 帧序号，每次渲染递增；旧帧解释必须显式标注 */
  frameId: number;
  px: number;
  py: number;
  faceId: number;
  meshId: string;
  /** 该样本来自裁剪后的第几个片段（同面号可能有多片） */
  clipPiece: number;
  /** 屏幕空间三个边函数值（像素中心代入） */
  edgeValues: [number, number, number];
  /** 屏幕空间重心坐标（边函数归一化），和为 1 */
  lambda: [number, number, number];
  /** 三个裁剪顶点的 w（透视除法前） */
  w: [number, number, number];
  /** 屏幕线性插值深度 z/w 再映射到 [0,1]，越小越近 */
  depth: number;
  /** 透视校正颜色 Σ(λ c / w) / Σ(λ / w)，线性 RGB */
  color: RGB;
  /** 该样本是否通过覆盖与绕序测试 */
  covered: boolean;
  /** 是否真正写入了深度/颜色缓冲 */
  wroteDepth: boolean;
  /** 未写入原因（被更近面遮挡 / 同深度面号更大 / 未覆盖） */
  rejectReason?: 'outside' | 'occluded' | 'tie-face';
  /** 遍历策略 */
  strategy: TraversalStrategy;
}

export type TraversalStrategy = 'direct-bbox' | 'tiled-bin';

/** 分块（bin）统计：固定屏块上的引用与测试计数 */
export interface TileStats {
  tileX: number;
  tileY: number;
  /** 首次分箱阶段写入的面引用条数（含跨块面在每个覆盖块各计一次） */
  binReferences: number;
  /** 块内实际执行的候选样本测试数 */
  candidateTests: number;
  /** 整块判定为全覆盖而省略逐样本覆盖判定的次数（面数） */
  fullCoverSkips: number;
  /** 块角边函数界排除整块的次数 */
  blockRejects: number;
}

/** 一帧渲染的完整可追踪产物 */
export interface FrameResult {
  frameId: number;
  width: number;
  height: number;
  /** 线性 RGB，长度 width*height，空白像素为背景色 */
  colorBuffer: Float32Array;
  /** 深度缓冲 [0,1]，未写像素为 1（最远） */
  depthBuffer: Float32Array;
  /** 每像素胜出面号，-1 表示背景 */
  faceIdBuffer: Int32Array;
  /** 裁剪片段总数（含被背面/退化剔除的统计前的合法片） */
  clippedPieceCount: number;
  /** 退化（面积为 0）被丢弃的片段数 */
  degenerateCount: number;
  /** 背面（屏幕空间顺时针）剔除片数 */
  backFaceCount: number;
  /** 实际写入深度的像素数 */
  depthWrites: number;
  /** 候选样本测试总数（边函数评估次数） */
  candidateTests: number;
  /** 分箱引用总数（仅 tiled-bin 策略有意义） */
  binReferences: number;
  /** 常驻数组峰值占用（字节），即缓冲+分箱结构 */
  residentBytes: number;
  strategy: TraversalStrategy;
  tileStats: TileStats[];
  /** 裁剪阶段每个原始面号产出的片段数（验证面号连续性用） */
  piecesPerFace: Map<number, number>;
  /** 渲染耗时（毫秒，performance.now 差值） */
  elapsedMs: number;
}

/** IndexedDB 持久化的保存包 */
export interface SavedScene {
  id: string;
  name: string;
  savedAt: number;
  scene: Scene;
  /** 用户选中的像素坐标（随场景一起保存，重开后可重新解释） */
  selectedPixel?: { x: number; y: number };
  /** 保存时的帧序号 */
  frameId: number;
}

// ---- 多光源着色页（不透明、无阴影/透明/形变） ----

/** 单盏点光对一个像素的逐项贡献（供像素检查器展开“工作去了哪里”） */
export interface LightContribution {
  lightId: string;
  lightName: string;
  /** 世界灯位 L 与样本世界点 P 的距离 |L-P|；P=L 时为 0 */
  distance: number;
  /** 单位方向 (L-P)/|L-P|；奇点（P=L）时给零向量并标记 singular */
  dir: Vec3Tuple;
  /** 灯方向与归一法线的点积 max(N·dir, 0) */
  ndotl: number;
  /** 该灯逐通道 RGB 贡献（已乘反照率 a、强度 I、衰减 1/d²，未截顶） */
  rgb: RGB;
  /** P=L 奇点：本模型规定该灯在本样本贡献为 0 */
  singular: boolean;
  /** 该灯在场景中被隐藏，未参与求和 */
  hidden: boolean;
}

/** 一个像素的完整光照解释（仅最终可见像素有记录） */
export interface LightingPixelInfo {
  px: number;
  py: number;
  faceId: number;
  meshId: string;
  /** 透视校正插值后的世界点 P */
  worldPos: Vec3Tuple;
  /** 透视校正插值后再归一化的世界法线 N；零向量样本为 null 并标 normalUndefined */
  normal: Vec3Tuple | null;
  /** 插值法线在归一化之前的长度（判断“恰为零向量”用） */
  rawNormalLength: number;
  normalUndefined: boolean;
  /** 透视校正插值后的线性 RGB 反照率 a */
  albedo: RGB;
  /** 环境项 a * ambient（逐通道） */
  ambientTerm: RGB;
  /** 各灯逐项贡献（含被隐藏的灯，hidden=true，不计入求和） */
  lights: LightContribution[];
  /** 截顶前的逐通道累加值（环境 + Σ灯） */
  rawColor: RGB;
  /** 最终写入帧缓冲并截到 [0,1] 的线性 RGB（不做 gamma 编码） */
  finalColor: RGB;
  /** 实际参与求和的可见灯数（隐藏/奇点规则仍计入求值，奇点贡献记 0） */
  evaluatedLights: number;
}

/** 延迟管线第一遍写入的几何缓冲视图（G-buffer），全部按像素扁平存储 */
export interface GeometryBuffers {
  /** 世界点 P，3 浮点/像素 */
  worldPos: Float32Array;
  /** 透视校正插值但未归一化的世界法线，3 浮点/像素（零向量样本长度恰为 0） */
  normal: Float32Array;
  /** 线性 RGB 反照率，3 浮点/像素 */
  albedo: Float32Array;
  /** 胜出面号，Int32/像素，-1 为背景 */
  faceId: Int32Array;
  /** 来源 mesh 下标（meshes 数组下标），Int32/像素，-1 为背景 */
  meshIndex: Int32Array;
  /** 深度 [0,1]，Float32/像素，未写为 1 */
  depth: Float32Array;
}

/** 一条被更近面替代的片元记录（解释“前向方案会白算多少灯”） */
export interface WastedFragment {
  px: number;
  py: number;
  faceId: number;
  meshId: string;
}

/** 多光源着色一帧的完整产物与计数器 */
export interface LightingFrameResult {
  kind: 'lighting';
  frameId: number;
  width: number;
  height: number;
  /** 最终线性 RGB 帧缓冲（已截顶 [0,1]，未做 gamma 编码），3 浮点/像素 */
  colorBuffer: Float32Array;
  gbuffer: GeometryBuffers;
  /** Z 测试胜出（写入/改写几何缓冲）的总次数：含首写与被更近面替代的改写 */
  zWinCount: number;
  /** 首写几何缓冲的像素数（每个前景像素第一次写入） */
  firstWrites: number;
  /** 通过覆盖测试但 Z 落败的片元次数（后来被近面遮住的面也曾到此一步） */
  zLoseCount: number;
  /**
   * 过度绘制片元数 = 全部通过覆盖的片元（zWin+zLose）− 最终存活像素（firstWrites）。
   * 与提交序无关：远→近时它们表现为 Z 改写，近→远时表现为 Z 落败，数量相同。
   */
  overdrawnFragments: number;
  /**
   * 真实灯求值次数：延迟管线下 = 最终可见前景像素 × 可见灯数
	 * （每个可见像素对每盏可见灯做一次距离/点积/衰减计算；奇点与零法线样本也执行求值）。
   */
  lightEvaluations: number;
  /** 隐藏灯数（定义保留、不参与求值） */
  hiddenLightCount: number;
  /** 法线插值恰为零向量、只给环境项的像素数 */
  undefinedNormalPixels: number;
  /** 奇点 P=L 被触发的（像素,灯）对数，这些灯在这些像素贡献按 0 处理 */
  singularPairs: number;
  /** 着色前因超出 [0,1] 被截顶的通道数（演示强光灯截顶用） */
  clampedChannels: number;
  /** 几何缓冲常驻字节（第一遍结束后必须保留到第二遍） */
  geometryBytes: number;
  /** 第二遍着色期间的临时工作字节（逐像素可复用，按峰值单份计） */
  scratchBytes: number;
  /** 第一遍遍历结构（屏幕片段数组等）占用字节，构建与维护均计入 */
  traversalBytes: number;
  /** 全部常驻峰值 = 颜色帧 + 几何缓冲 + 遍历结构 */
  residentBytes: number;
  /** 若改用前向管线会浪费的灯求值数（Z 落败片元 × 可见灯数），本管线并未实际支付 */
  forwardWastedEvaluations: number;
  /** 落败片元采样（上限保存，供检查器展示，不常驻全量） */
  wastedFragments: WastedFragment[];
  /** 屏幕片段总数、退化/背面剔除（与基础管线同口径） */
  clippedPieceCount: number;
  degenerateCount: number;
  backFaceCount: number;
  candidateTests: number;
  depthWrites: number;
  elapsedMs: number;
  /** 面号 → meshId（检查器用） */
  faceMeshMap: Map<number, string>;
}
