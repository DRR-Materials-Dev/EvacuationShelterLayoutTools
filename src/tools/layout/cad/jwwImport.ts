/**
 * JWW 図面の読み込み（v2.9.0）。ezjww（MIT、Rust → WebAssembly）で読み、共通の形（cadTypes）にそろえる。
 *
 * - ezjww のブラウザ用 wasm は src/vendor/ezjww/ にある（scripts/vendor-ezjww.mjs で生成）。
 *   約 1.4MB あるので、JWW を選んだときだけ動的 import する。
 * - ezjww の DXF 変換（readDxfDocument）の結果を使う。座標は用紙上の mm。
 * - JWW はレイヤグループ（16 個 × 16 レイヤ）ごとに縮尺を持つ。実際の寸法 = 用紙上の mm × グループの縮尺 N。
 */
import { COLOR_BYLAYER, type CadBlock, type CadDrawing, type CadEntity, type CadGroup, type CadLayer } from './cadTypes.ts';
import { countByLayer, drawingBounds } from './cadGeometry.ts';

/* ---------- ezjww の結果の形（使う項目だけ。ezjww の index.d.ts より） ---------- */

export type EzDxfEntity = {
  type: string;
  layer: string;
  color: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  center_x?: number;
  center_y?: number;
  radius?: number;
  start_angle?: number;
  end_angle?: number;
  major_axis_x?: number;
  major_axis_y?: number;
  minor_ratio?: number;
  start_param?: number;
  end_param?: number;
  x?: number;
  y?: number;
  end_x?: number;
  end_y?: number;
  height?: number;
  width_factor?: number;
  rotation?: number;
  content?: string;
  x3?: number;
  y3?: number;
  x4?: number;
  y4?: number;
  block_name?: string;
  scale_x?: number;
  scale_y?: number;
};

export type EzDxfDocument = {
  layers: { name: string; color: number; frozen: boolean }[];
  entities: EzDxfEntity[];
  blocks: { name: string; base_x: number; base_y: number; entities: EzDxfEntity[] }[];
  unsupported_entities: string[];
};

export type EzHeader = {
  version: number;
  layer_groups: { state: number; scale: number; name: string; layers: { state: number; name: string }[] }[];
};

export type EzDocumentInfo = {
  images: unknown[];
  diagnostics: { severity: string; message: string }[];
  entities: { type: string; image?: unknown }[];
};

/* ---------- wasm の読み込み ---------- */

type EzModule = typeof import('../../../vendor/ezjww/ezjww_wasm.js');

let ezPromise: Promise<EzModule> | null = null;

const loadEzjww = (): Promise<EzModule> => {
  if (!ezPromise) {
    ezPromise = Promise.all([
      import('../../../vendor/ezjww/ezjww_wasm.js'),
      import('../../../vendor/ezjww/ezjww_wasm_bg.wasm?url'),
    ])
      .then(async ([mod, url]) => {
        await mod.default({ module_or_path: url.default });
        return mod;
      })
      .catch((e: unknown) => {
        ezPromise = null; // 失敗したら次回やり直せるようにする
        throw e;
      });
  }
  return ezPromise;
};

/** ファイルが JWW かどうか（拡張子で判定）。 */
export const isJwwFile = (file: File): boolean => /\.jww$/i.test(file.name);

/** ファイルが CAD 図面（JWW / DXF）かどうか（拡張子で判定）。 */
export const isCadFile = (file: File): boolean => /\.(jww|dxf)$/i.test(file.name);

/* ---------- 変換 ---------- */

const n = (v: number | undefined, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

const convertEntity = (e: EzDxfEntity, out: CadEntity[]): void => {
  const base = { layer: e.layer, color: e.color ?? COLOR_BYLAYER };
  switch (e.type) {
    case 'LINE':
      out.push({ ...base, kind: 'line', x1: n(e.x1), y1: n(e.y1), x2: n(e.x2), y2: n(e.y2) });
      return;
    case 'CIRCLE':
      out.push({ ...base, kind: 'arc', cx: n(e.center_x), cy: n(e.center_y), r: n(e.radius), start: 0, end: 360 });
      return;
    case 'ARC':
      out.push({
        ...base,
        kind: 'arc',
        cx: n(e.center_x),
        cy: n(e.center_y),
        r: n(e.radius),
        start: n(e.start_angle),
        end: n(e.end_angle),
      });
      return;
    case 'ELLIPSE':
      out.push({
        ...base,
        kind: 'ellipse',
        cx: n(e.center_x),
        cy: n(e.center_y),
        mx: n(e.major_axis_x),
        my: n(e.major_axis_y),
        ratio: n(e.minor_ratio, 1),
        start: n(e.start_param),
        end: n(e.end_param, Math.PI * 2),
      });
      return;
    case 'SOLID':
      // DXF の SOLID と同じく頂点の順は 1-2-4-3
      out.push({
        ...base,
        kind: 'solid',
        pts: [n(e.x1), n(e.y1), n(e.x2), n(e.y2), n(e.x4), n(e.y4), n(e.x3), n(e.y3)],
      });
      return;
    case 'TEXT': {
      if (!e.content) return;
      const x = n(e.x);
      const y = n(e.y);
      // JWW の文字は始点〜終点の長さに収まるように描く（字幅の再現）
      const fit =
        e.end_x !== undefined && e.end_y !== undefined ? Math.hypot(n(e.end_x) - x, n(e.end_y) - y) : undefined;
      out.push({
        ...base,
        kind: 'text',
        x,
        y,
        height: n(e.height, 1),
        rotation: n(e.rotation),
        widthFactor: n(e.width_factor, 1),
        content: e.content,
        fitWidth: fit && fit > 0 ? fit : undefined,
        // Jw_cad の文字の基準点は文字枠の左下（ベースラインではない）
        halign: 0,
        valign: 1,
      });
      return;
    }
    case 'INSERT':
      if (!e.block_name) return;
      out.push({
        ...base,
        kind: 'insert',
        block: e.block_name,
        x: n(e.x),
        y: n(e.y),
        sx: n(e.scale_x, 1),
        sy: n(e.scale_y, 1),
        rotation: n(e.rotation),
      });
      return;
    default:
      return; // POINT は描かない
  }
};

const convertList = (list: EzDxfEntity[]): CadEntity[] => {
  const out: CadEntity[] = [];
  for (const e of list) convertEntity(e, out);
  return out;
};

const LAYERS_PER_GROUP = 16;

/**
 * ezjww の読み取り結果を共通の形にする（wasm を使わないのでテストできる）。
 * info は readDocument の結果（貼り付け画像・診断の注意に使う）。
 */
export const convertJww = (dx: EzDxfDocument, header: EzHeader, info?: EzDocumentInfo): CadDrawing => {
  const entities = convertList(dx.entities);
  const blocks: Record<string, CadBlock> = {};
  for (const b of dx.blocks) blocks[b.name] = { baseX: b.base_x, baseY: b.base_y, entities: convertList(b.entities) };

  const counts = countByLayer(entities);
  // ezjww はレイヤをグループ順に 16 個ずつ並べる（名前はグループ間で重ならないように付け直される）
  const grouped = dx.layers.length === header.layer_groups.length * LAYERS_PER_GROUP;
  const layers: CadLayer[] = dx.layers.map((l, i) => {
    const g = grouped ? Math.floor(i / LAYERS_PER_GROUP) : undefined;
    const hg = g !== undefined ? header.layer_groups[g] : undefined;
    const hidden = l.frozen || hg?.state === 0 || hg?.layers[i % LAYERS_PER_GROUP]?.state === 0;
    return { name: l.name, color: l.color || 7, visible: !hidden, group: g, count: counts.get(l.name) ?? 0 };
  });

  const groups: CadGroup[] = grouped
    ? header.layer_groups.map((hg, i) => ({
        index: i,
        name: hg.name || `グループ${i.toString(16).toUpperCase()}`,
        scale: hg.scale > 0 ? hg.scale : 1,
        count: layers.filter((l) => l.group === i).reduce((s, l) => s + l.count, 0),
      }))
    : [];

  const drawing: CadDrawing = {
    format: 'jww',
    entities,
    blocks,
    layers,
    groups,
    unitMm: 1,
    defaultScale: 1,
    notes: [],
  };
  drawing.defaultScale = mainGroupScale(drawing);

  const notes = drawing.notes;
  const imageCount = info ? info.images.length + info.entities.filter((e) => e.image).length : 0;
  if (imageCount > 0) notes.push(`図面に貼り付けた画像（${imageCount} 件）は表示されません。`);
  if (dx.unsupported_entities.length > 0) {
    notes.push(`変換できない図形があります（${[...new Set(dx.unsupported_entities)].join('、')}）。`);
  }
  for (const d of info?.diagnostics ?? []) if (d.severity !== 'info') notes.push(d.message);
  const scales = new Set(groups.filter((g) => g.count > 0 && g.scale !== 1).map((g) => g.scale));
  if (scales.size > 1) {
    notes.push('レイヤグループごとに縮尺が違います。配置する平面図のグループの縮尺を選んでください。');
  }
  return drawing;
};

/**
 * 縮尺の初期値: 縮尺が 1 でないグループのうち、図形の範囲が一番広いグループの縮尺。
 * （縮尺 1 のグループは図面枠・表題や、用紙上の寸法で貼った図であることが多い）
 */
export const mainGroupScale = (drawing: CadDrawing): number => {
  let best = { area: -1, scale: 1 };
  for (const g of drawing.groups) {
    if (g.count === 0 || g.scale === 1) continue;
    const names = new Set(drawing.layers.filter((l) => l.group === g.index).map((l) => l.name));
    const b = drawingBounds(drawing, names);
    if (!b) continue;
    const area = (b.maxX - b.minX) * (b.maxY - b.minY);
    if (area > best.area) best = { area, scale: g.scale };
  }
  return best.scale;
};

/** JWW のバイト列を読み、共通の形にする。 */
export const readJww = async (bytes: Uint8Array): Promise<CadDrawing> => {
  const ez = await loadEzjww();
  if (ez.detectFileFormat(bytes) !== 'jww') {
    throw new Error('JWW ファイルではありません（JWC・JWS には対応していません）。');
  }
  const header = ez.readHeader(bytes) as EzHeader;
  const dx = ez.readDxfDocument(bytes, false, 32, null, 1) as EzDxfDocument;
  let info: EzDocumentInfo | undefined;
  try {
    info = ez.readDocument(bytes) as EzDocumentInfo;
  } catch {
    info = undefined; // 注意の表示に使うだけなので、読めなくても続ける
  }
  return convertJww(dx, header, info);
};
