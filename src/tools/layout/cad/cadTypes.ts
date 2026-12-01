/**
 * CAD 図面（JWW / DXF）の読み込み用の共通の形（v2.9.0）。
 *
 * JWW（ezjww）と DXF（dxf-parser）の読み取り結果を、この形にそろえてから描画する。
 * 座標は図面の単位（`unitMm` 参照）のまま持ち、Y 軸は上向き（CAD の向き）。
 * 色は AutoCAD の色番号（ACI）。0 = ブロックの色（BYBLOCK）、256 = レイヤの色（BYLAYER）。
 */

export const COLOR_BYBLOCK = 0;
export const COLOR_BYLAYER = 256;

type EntityBase = {
  layer: string;
  color: number;
};

export type CadLine = EntityBase & { kind: 'line'; x1: number; y1: number; x2: number; y2: number };

/** 円・円弧。角度は度で反時計回り。円は start = 0, end = 360。 */
export type CadArc = EntityBase & {
  kind: 'arc';
  cx: number;
  cy: number;
  r: number;
  start: number;
  end: number;
};

/** 楕円・楕円弧。(mx, my) は中心から長軸の端までのベクトル。start / end はパラメータ（ラジアン）。 */
export type CadEllipse = EntityBase & {
  kind: 'ellipse';
  cx: number;
  cy: number;
  mx: number;
  my: number;
  ratio: number;
  start: number;
  end: number;
};

/** 折れ線（曲線は読み込み時に折れ線へ分割済み）。pts は [x0, y0, x1, y1, ...]。 */
export type CadPolyline = EntityBase & { kind: 'polyline'; pts: number[]; closed: boolean };

/** 塗りつぶしの多角形（DXF の SOLID など）。 */
export type CadSolid = EntityBase & { kind: 'solid'; pts: number[] };

/**
 * 文字。(x, y) は基準点、height は文字の高さ、rotation は度。
 * fitWidth があれば、文字列の幅をその長さに合わせる（JWW の字幅の再現）。
 * halign: 0 左 / 1 中央 / 2 右。valign: 0 ベースライン / 1 下 / 2 中央 / 3 上。
 */
export type CadText = EntityBase & {
  kind: 'text';
  x: number;
  y: number;
  height: number;
  rotation: number;
  widthFactor: number;
  content: string;
  fitWidth?: number;
  halign: 0 | 1 | 2;
  valign: 0 | 1 | 2 | 3;
};

/** ブロックの配置。rotation は度。 */
export type CadInsert = EntityBase & {
  kind: 'insert';
  block: string;
  x: number;
  y: number;
  sx: number;
  sy: number;
  rotation: number;
};

export type CadEntity = CadLine | CadArc | CadEllipse | CadPolyline | CadSolid | CadText | CadInsert;

export type CadBlock = { baseX: number; baseY: number; entities: CadEntity[] };

export type CadLayer = {
  name: string;
  /** レイヤの色（ACI）。 */
  color: number;
  /** 元の図面で表示されているか。 */
  visible: boolean;
  /** JWW のレイヤグループ番号（0〜15）。DXF は undefined。 */
  group?: number;
  /** このレイヤに属する図形の数（ブロック内は含まない）。 */
  count: number;
};

/** JWW のレイヤグループ（グループごとに縮尺を持つ）。 */
export type CadGroup = { index: number; name: string; scale: number; count: number };

export type CadDrawing = {
  format: 'jww' | 'dxf';
  entities: CadEntity[];
  blocks: Record<string, CadBlock>;
  layers: CadLayer[];
  groups: CadGroup[];
  /** 図面の 1 単位が何 mm か（JWW は用紙上の mm なので 1）。単位が分からないときは null。 */
  unitMm: number | null;
  /** 縮尺 1/N の N の初期値（JWW は主なレイヤグループの縮尺、DXF は 1）。 */
  defaultScale: number;
  /** 読み込み時の注意（表示用）。 */
  notes: string[];
};
