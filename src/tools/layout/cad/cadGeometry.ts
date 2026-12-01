/**
 * CAD 図面の図形の計算（v2.9.0）。描画（cadRender）と範囲の計算で共通に使う。
 *
 * - walkDrawing: ブロックを展開しながら、表示するレイヤの図形を「変換後の座標の折れ線・塗り・文字」として渡す。
 * - 曲線（円弧・楕円）は、出力の 1px あたりの誤差が小さくなる細かさで折れ線に分ける。
 */
import {
  COLOR_BYBLOCK,
  COLOR_BYLAYER,
  type CadDrawing,
  type CadEntity,
  type CadText,
} from './cadTypes.ts';

/** 2 次元のアフィン変換 [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f（Canvas と同じ並び）。 */
export type Mat = [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

/** m · n（n を先に適用）。 */
export const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const rotateDeg = (deg: number): Mat => {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
};
export const scale = (sx: number, sy: number): Mat => [sx, 0, 0, sy, 0, 0];

/** 変換の拡大率（面積の平方根）。曲線の分割の細かさに使う。 */
const matScale = (m: Mat) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

const apply = (m: Mat, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

/** 半径 rPx（出力上）の円弧 sweep（ラジアン）を、ずれが 0.25px 以下になるように分ける数。 */
export const arcSegments = (rPx: number, sweep: number): number => {
  const a = Math.abs(sweep);
  if (!(rPx > 0.5)) return Math.max(1, Math.ceil(a / (Math.PI / 2)));
  const step = 2 * Math.acos(Math.max(-1, 1 - 0.25 / rPx));
  return Math.min(1024, Math.max(2, Math.ceil(a / step)));
};

/* ---------- 読み込み時の補助 ---------- */

/** ふくらみ（bulge）付きの頂点列を折れ線の座標列にする。円弧部分は 16 分割（読み込み時なので固定）。 */
export const bulgePoints = (vs: { x: number; y: number; bulge?: number }[], closed: boolean): number[] => {
  const out: number[] = [];
  const n = vs.length;
  for (let i = 0; i < n; i++) {
    const a = vs[i];
    out.push(a.x, a.y);
    const last = i === n - 1;
    if (last && !closed) break;
    const b = vs[(i + 1) % n];
    const bulge = a.bulge ?? 0;
    if (!bulge) continue;
    // ふくらみ = tan(中心角 / 4)。弦の中点から中心を求めて円弧上の点を足す
    const theta = 4 * Math.atan(bulge);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const chord = Math.hypot(dx, dy);
    if (chord === 0) continue;
    const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
    const h = r * Math.cos(Math.abs(theta) / 2) * Math.sign(bulge);
    const cx = (a.x + b.x) / 2 - (dy / chord) * h;
    const cy = (a.y + b.y) / 2 + (dx / chord) * h;
    const a0 = Math.atan2(a.y - cy, a.x - cx);
    const seg = 16;
    for (let k = 1; k < seg; k++) {
      const t = a0 + (theta * k) / seg;
      out.push(cx + Math.abs(r) * Math.cos(t), cy + Math.abs(r) * Math.sin(t));
    }
  }
  return out;
};

/**
 * スプラインを折れ線の座標列にする。制御点とノットがあれば B スプライン（de Boor）で評価し、
 * 無ければ通過点（fit points）をそのまま結ぶ。
 */
export const splinePoints = (
  ctrl: { x: number; y: number }[],
  degree: number,
  knots: number[],
  fit: { x: number; y: number }[],
): number[] => {
  const p = Math.max(1, Math.round(degree));
  const n = ctrl.length;
  if (n > p && knots.length === n + p + 1) {
    const t0 = knots[p];
    const t1 = knots[n];
    const samples = Math.min(2000, n * 16);
    const out: number[] = [];
    for (let s = 0; s <= samples; s++) {
      const t = s === samples ? t1 : t0 + ((t1 - t0) * s) / samples;
      // t を含む区間 k（knots[k] <= t < knots[k+1]）
      let k = p;
      while (k < n - 1 && t >= knots[k + 1]) k++;
      const d = Array.from({ length: p + 1 }, (_, j) => ({ ...ctrl[j + k - p] }));
      for (let r = 1; r <= p; r++) {
        for (let j = p; j >= r; j--) {
          const i = j + k - p;
          const den = knots[i + p - r + 1] - knots[i];
          const alpha = den === 0 ? 0 : (t - knots[i]) / den;
          d[j] = { x: (1 - alpha) * d[j - 1].x + alpha * d[j].x, y: (1 - alpha) * d[j - 1].y + alpha * d[j].y };
        }
      }
      out.push(d[p].x, d[p].y);
    }
    return out;
  }
  const src = fit.length >= 2 ? fit : ctrl;
  return src.flatMap((q) => [q.x, q.y]);
};

/** レイヤごとの図形の数。 */
export const countByLayer = (entities: CadEntity[]): Map<string, number> => {
  const m = new Map<string, number>();
  for (const e of entities) m.set(e.layer, (m.get(e.layer) ?? 0) + 1);
  return m;
};

/* ---------- 図形の巡回 ---------- */

export type Sink = {
  /** 変換後の座標の折れ線。 */
  stroke: (pts: number[], closed: boolean, color: number) => void;
  /** 変換後の座標の塗りつぶし多角形。 */
  fill: (pts: number[], color: number) => void;
  /** 文字。m は文字の基準点を原点・文字の向きを x 軸（図面の単位）とする座標から出力への変換。 */
  text: (t: CadText, m: Mat, color: number) => void;
};

const MAX_NESTING = 16;

/**
 * 表示するレイヤ（visible）の図形を、変換 m をかけて sink に渡す。
 * ブロック内のレイヤ「0」の図形は、配置（INSERT）のレイヤ・色を引き継ぐ（AutoCAD と同じ決まり）。
 */
export const walkDrawing = (drawing: CadDrawing, visible: ReadonlySet<string>, m: Mat, sink: Sink): void => {
  const layerColor = new Map(drawing.layers.map((l) => [l.name, l.color]));

  const visit = (
    list: CadEntity[],
    mat: Mat,
    parentLayer: string | null,
    parentColor: number,
    depth: number,
    stack: string[],
  ) => {
    const k = matScale(mat);
    for (const e of list) {
      const layer = parentLayer !== null && e.layer === '0' ? parentLayer : e.layer;
      if (!visible.has(layer)) continue;
      const color =
        e.color === COLOR_BYLAYER
          ? (layerColor.get(layer) ?? 7)
          : e.color === COLOR_BYBLOCK
            ? parentColor
            : e.color;
      switch (e.kind) {
        case 'line': {
          const [x1, y1] = apply(mat, e.x1, e.y1);
          const [x2, y2] = apply(mat, e.x2, e.y2);
          sink.stroke([x1, y1, x2, y2], false, color);
          break;
        }
        case 'arc': {
          let sweep = ((e.end - e.start) * Math.PI) / 180;
          const full = Math.abs(e.end - e.start) >= 360;
          if (!full) sweep = ((sweep % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
          const n = arcSegments(e.r * k, sweep);
          const a0 = (e.start * Math.PI) / 180;
          const pts: number[] = [];
          for (let i = 0; i <= n; i++) {
            const t = a0 + (sweep * i) / n;
            pts.push(...apply(mat, e.cx + e.r * Math.cos(t), e.cy + e.r * Math.sin(t)));
          }
          sink.stroke(pts, full, color);
          break;
        }
        case 'ellipse': {
          const major = Math.hypot(e.mx, e.my);
          let sweep = e.end - e.start;
          const full = Math.abs(sweep) >= Math.PI * 2 - 1e-9;
          if (!full) sweep = ((sweep % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
          const n = arcSegments(major * k, sweep);
          // 長軸方向 u、短軸方向 v（反時計回りに 90°）
          const ux = e.mx;
          const uy = e.my;
          const vx = -e.my * e.ratio;
          const vy = e.mx * e.ratio;
          const pts: number[] = [];
          for (let i = 0; i <= n; i++) {
            const t = e.start + (sweep * i) / n;
            const c = Math.cos(t);
            const s = Math.sin(t);
            pts.push(...apply(mat, e.cx + ux * c + vx * s, e.cy + uy * c + vy * s));
          }
          sink.stroke(pts, full, color);
          break;
        }
        case 'polyline': {
          const pts: number[] = [];
          for (let i = 0; i + 1 < e.pts.length; i += 2) pts.push(...apply(mat, e.pts[i], e.pts[i + 1]));
          sink.stroke(pts, e.closed, color);
          break;
        }
        case 'solid': {
          const pts: number[] = [];
          for (let i = 0; i + 1 < e.pts.length; i += 2) pts.push(...apply(mat, e.pts[i], e.pts[i + 1]));
          sink.fill(pts, color);
          break;
        }
        case 'text': {
          if (!e.content) break;
          sink.text(e, mul(mat, mul(translate(e.x, e.y), rotateDeg(e.rotation))), color);
          break;
        }
        case 'insert': {
          const b = drawing.blocks[e.block];
          if (!b || depth >= MAX_NESTING || stack.includes(e.block)) break;
          const bm = mul(
            mat,
            mul(translate(e.x, e.y), mul(rotateDeg(e.rotation), mul(scale(e.sx, e.sy), translate(-b.baseX, -b.baseY)))),
          );
          visit(b.entities, bm, layer, color, depth + 1, [...stack, e.block]);
          break;
        }
      }
    }
  };

  visit(drawing.entities, m, null, 7, 0, []);
};

/* ---------- 範囲 ---------- */

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * 文字の外形のおおよその幅（文字の高さ = 1 のとき）。全角は 1、半角は 0.5 とみなす。
 * 実際の幅はフォントで変わるので、範囲の計算にだけ使う。
 */
export const approxTextWidth = (s: string): number => {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    w += c <= 0xff || (c >= 0xff61 && c <= 0xff9f) ? 0.55 : 1; // 半角（ASCII・半角カナ）
  }
  return w;
};

/** 文字の外形の 4 隅（文字の座標系、図面の単位）。 */
export const textCorners = (t: CadText): number[] => {
  const w = t.fitWidth ?? approxTextWidth(t.content) * t.height * t.widthFactor;
  const h = t.height;
  const x0 = t.halign === 1 ? -w / 2 : t.halign === 2 ? -w : 0;
  const y0 = t.valign === 2 ? -h / 2 : t.valign === 3 ? -h : t.valign === 0 ? -h * 0.15 : 0;
  return [x0, y0, x0 + w, y0, x0 + w, y0 + h, x0, y0 + h];
};

/** 表示するレイヤの図形全体の範囲（図面の座標）。図形が無ければ null。 */
export const drawingBounds = (drawing: CadDrawing, visible: ReadonlySet<string>): Bounds | null => {
  const b: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const add = (pts: number[]) => {
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const x = pts[i];
      const y = pts[i + 1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < b.minX) b.minX = x;
      if (x > b.maxX) b.maxX = x;
      if (y < b.minY) b.minY = y;
      if (y > b.maxY) b.maxY = y;
    }
  };
  walkDrawing(drawing, visible, IDENTITY, {
    stroke: (pts) => add(pts),
    fill: (pts) => add(pts),
    text: (t, m) => {
      const c = textCorners(t);
      const pts: number[] = [];
      for (let i = 0; i < c.length; i += 2) pts.push(...apply(m, c[i], c[i + 1]));
      add(pts);
    },
  });
  return Number.isFinite(b.minX) ? b : null;
};
