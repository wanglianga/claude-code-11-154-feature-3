// 显示与导出：把自己管线产出的线性 RGB / 深度缓冲编码为 ImageData、PNG 与数值文件。
// PNG 由我们的缓冲数据经 canvas 编码生成，不是屏幕截图。

import type { FrameResult } from './types';

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 线性 RGB（工作空间）→ sRGB 传输曲线，返回 [0,1] */
export function linearToSrgb(c: number): number {
  const v = clamp01(c);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** sRGB [0,1] → 线性 RGB，供颜色选择器写回顶点色 */
export function srgbToLinear(c: number): number {
  const v = clamp01(c);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function frameToImageData(frame: FrameResult): ImageData {
  return linearBufferToImageData(frame.width, frame.height, frame.colorBuffer);
}

/** 任意线性 RGB 浮点缓冲（3 通道/像素，左下原点）→ ImageData（sRGB 编码、左上原点） */
export function linearBufferToImageData(w: number, h: number, src: Float32Array): ImageData {
  const img = new ImageData(w, h);
  const dst = img.data;
  for (let i = 0; i < w * h; i++) {
    // ImageData 按行自上而下存储；本管线以左下为原点，需要垂直翻转
    const y = h - 1 - Math.floor(i / w);
    const x = i % w;
    const si = (y * w + x) * 3;
    const di = i * 4;
    dst[di] = Math.round(linearToSrgb(src[si]) * 255);
    dst[di + 1] = Math.round(linearToSrgb(src[si + 1]) * 255);
    dst[di + 2] = Math.round(linearToSrgb(src[si + 2]) * 255);
    dst[di + 3] = 255;
  }
  return img;
}

/** 深度可视化：越近越亮，未写像素（depth=1）为黑；同样做左下→左上翻转 */
export function depthToImageData(frame: FrameResult): ImageData {
  const { width: w, height: h } = frame;
  const img = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const y = h - 1 - Math.floor(i / w);
    const x = i % w;
    const d = frame.depthBuffer[y * w + x];
    const g = d >= 1 ? 0 : Math.round(clamp01(1 - d) * 255);
    const di = i * 4;
    img.data[di] = g;
    img.data[di + 1] = g;
    img.data[di + 2] = g;
    img.data[di + 3] = 255;
  }
  return img;
}

function imageDataToPngBlob(img: ImageData): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 2D 上下文');
  ctx.putImageData(img, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 编码失败'));
    }, 'image/png');
  });
}

/** 导出真实 PNG（来自自有光栅缓冲，非截图） */
export async function exportColorPng(frame: FrameResult): Promise<void> {
  const blob = await imageDataToPngBlob(frameToImageData(frame));
  downloadBlob(blob, `raster-color-frame${frame.frameId}.png`);
}

/** 多光源着色帧导出：PNG 由实际线性颜色帧产生（经显示层 sRGB 编码，帧本身仍是线性） */
export async function exportLightingPng(
  frame: { frameId: number; width: number; height: number; colorBuffer: Float32Array },
): Promise<void> {
  const blob = await imageDataToPngBlob(linearBufferToImageData(frame.width, frame.height, frame.colorBuffer));
  downloadBlob(blob, `lighting-color-frame${frame.frameId}.png`);
}

export async function exportDepthPng(frame: FrameResult): Promise<void> {
  const blob = await imageDataToPngBlob(depthToImageData(frame));
  downloadBlob(blob, `raster-depth-frame${frame.frameId}.png`);
}

/** 深度数值 CSV：每行 width 个 [0,1] 浮点，按自上而下的显示行排列 */
export function exportDepthCsv(frame: FrameResult): void {
  const { width: w, height: h } = frame;
  const lines: string[] = [];
  for (let row = 0; row < h; row++) {
    const y = h - 1 - row; // 显示顺序自上而下
    const vals: string[] = new Array(w);
    for (let x = 0; x < w; x++) vals[x] = frame.depthBuffer[y * w + x].toPrecision(9);
    lines.push(vals.join(','));
  }
  downloadBlob(
    new Blob([lines.join('\n')], { type: 'text/csv' }),
    `raster-depth-frame${frame.frameId}.csv`,
  );
}

/** 深度 + 胜出面号原始数值（Float32 深度 + Int32 面号，自定义简单头） */
export function exportDepthBin(frame: FrameResult): void {
  const n = frame.width * frame.height;
  const header = new TextEncoder().encode('RASTERDEPTH1'); // 12 字节魔数
  const buf = new ArrayBuffer(header.length + 8 + n * 8);
  const view = new DataView(buf);
  new Uint8Array(buf).set(header, 0);
  view.setInt32(12, frame.width, true);
  view.setInt32(16, frame.height, true);
  for (let i = 0; i < n; i++) {
    view.setFloat32(20 + i * 8, frame.depthBuffer[i], true);
    view.setInt32(20 + i * 8 + 4, frame.faceIdBuffer[i], true);
  }
  downloadBlob(new Blob([buf]), `raster-depth-frame${frame.frameId}.bin`);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
