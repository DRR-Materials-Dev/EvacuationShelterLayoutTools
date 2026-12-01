/**
 * CAD 図面を白背景の Canvas に描く（v2.9.0）。
 *
 * 線は出力上で一定の太さ（解像度に比例）、文字は図面の高さに合わせて描く。
 * JWW の文字は終点までの長さ（fitWidth）に横幅を合わせるので、フォントの違いによる字幅のずれが出にくい。
 */
import AutoCadColorIndex from 'dxf-parser/dist/AutoCadColorIndex.js';
import { drawingBounds, mul, scale, translate, walkDrawing, type Bounds, type Mat } from './cadGeometry.ts';
import type { CadDrawing } from './cadTypes.ts';

export type ColorMode = 'mono' | 'color';

/** 図形が無い範囲の余白（出力の長辺に対する割合）。 */
const MARGIN = 0.02;

const FONT_FAMILY = '"MS Gothic", "ＭＳ ゴシック", "Yu Gothic", Meiryo, sans-serif';
/** 文字は 100px で描いてから縮める（小さいフォントサイズの丸めを避ける）。 */
const FONT_BASE = 100;

const colorCache = new Map<number, string>();

/** ACI の色番号を、白背景で見える色にする（7 = 白/黒は黒。明るすぎる色は暗くする）。 */
export const aciToCss = (aci: number): string => {
  const hit = colorCache.get(aci);
  if (hit) return hit;
  let css = '#000000';
  if (aci > 0 && aci < 256 && aci !== 7) {
    const rgb = (AutoCadColorIndex as number[])[aci] ?? 0;
    let r = (rgb >> 16) & 0xff;
    let g = (rgb >> 8) & 0xff;
    let b = rgb & 0xff;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (lum > 0.6) {
      const f = 0.6 / lum;
      r = Math.round(r * f);
      g = Math.round(g * f);
      b = Math.round(b * f);
    }
    css = `rgb(${r}, ${g}, ${b})`;
  }
  colorCache.set(aci, css);
  return css;
};

export type CadLayout = {
  bounds: Bounds;
  /** 図面の 1 単位あたりの出力 px。 */
  pxPerUnit: number;
  width: number;
  height: number;
};

/** 表示するレイヤの範囲を、長辺 longSidePx の画像に収める配置を求める。図形が無ければ null。 */
export const layoutFor = (
  drawing: CadDrawing,
  visible: ReadonlySet<string>,
  longSidePx: number,
): CadLayout | null => {
  const bounds = drawingBounds(drawing, visible);
  if (!bounds) return null;
  const w = Math.max(bounds.maxX - bounds.minX, 1e-9);
  const h = Math.max(bounds.maxY - bounds.minY, 1e-9);
  const inner = longSidePx * (1 - MARGIN * 2);
  const pxPerUnit = inner / Math.max(w, h);
  const pad = longSidePx * MARGIN;
  return {
    bounds,
    pxPerUnit,
    width: Math.max(1, Math.round(w * pxPerUnit + pad * 2)),
    height: Math.max(1, Math.round(h * pxPerUnit + pad * 2)),
  };
};

/** layout に従って図面を描いた Canvas を返す。 */
export const renderCad = (
  drawing: CadDrawing,
  visible: ReadonlySet<string>,
  layout: CadLayout,
  colorMode: ColorMode,
): HTMLCanvasElement => {
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2D context を取得できません');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const { bounds, pxPerUnit } = layout;
  const pad = Math.max(layout.width, layout.height) * MARGIN;
  // 図面の座標（Y 上向き）→ 出力の px（Y 下向き）
  const m: Mat = mul(translate(pad, layout.height - pad), mul(scale(pxPerUnit, -pxPerUnit), translate(-bounds.minX, -bounds.minY)));
  const lineWidth = Math.max(1, Math.max(layout.width, layout.height) / 2500);
  const css = (aci: number) => (colorMode === 'mono' ? '#000000' : aciToCss(aci));

  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 同じ色の線はまとめて描く（パスを色ごとに溜め、色が変わったら描く）
  let pathColor: string | null = null;
  const flush = () => {
    if (pathColor !== null) {
      ctx.strokeStyle = pathColor;
      ctx.stroke();
      pathColor = null;
    }
  };

  walkDrawing(drawing, visible, m, {
    stroke: (pts, closed, color) => {
      const c = css(color);
      if (c !== pathColor) {
        flush();
        ctx.beginPath();
        pathColor = c;
      }
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i + 1 < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      if (closed) ctx.closePath();
    },
    fill: (pts, color) => {
      flush();
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i + 1 < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      ctx.closePath();
      ctx.fillStyle = css(color);
      ctx.fill();
    },
    text: (t, tm, color) => {
      // 出力上の文字の高さが 1px 未満なら読めないので描かない
      const hPx = t.height * Math.sqrt(Math.abs(tm[0] * tm[3] - tm[1] * tm[2]));
      if (hPx < 1) return;
      flush();
      ctx.save();
      ctx.font = `${FONT_BASE}px ${FONT_FAMILY}`;
      ctx.textAlign = t.halign === 1 ? 'center' : t.halign === 2 ? 'right' : 'left';
      ctx.textBaseline =
        t.valign === 1 ? 'bottom' : t.valign === 2 ? 'middle' : t.valign === 3 ? 'top' : 'alphabetic';
      const k = t.height / FONT_BASE;
      let sx = k * t.widthFactor;
      if (t.fitWidth && t.fitWidth > 0) {
        const w = ctx.measureText(t.content).width;
        if (w > 0) sx = t.fitWidth / w;
      }
      // 文字の座標系（Y 上向き）で、フォントの Y 下向きに合わせて上下を反転する
      const fm = mul(tm, scale(sx, -k));
      ctx.setTransform(fm[0], fm[1], fm[2], fm[3], fm[4], fm[5]);
      ctx.fillStyle = css(color);
      ctx.fillText(t.content, 0, 0);
      ctx.restore();
    },
  });
  flush();
  return canvas;
};
