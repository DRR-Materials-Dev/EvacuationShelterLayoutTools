/**
 * DXF 図面の読み込み（v2.9.0）。dxf-parser（MIT）で読み、共通の形（cadTypes）にそろえる。
 *
 * 文字コード: AC1021（AutoCAD 2007）以降は UTF-8。それより前は $DWGCODEPAGE に従う
 * （日本の CAD は ANSI_932 = Shift_JIS が多い）。指定が無ければ UTF-8 として読めるか試し、
 * だめなら Shift_JIS とみなす。
 */
import DxfParser from 'dxf-parser';
import {
  COLOR_BYLAYER,
  type CadBlock,
  type CadDrawing,
  type CadEntity,
  type CadLayer,
  type CadText,
} from './cadTypes.ts';
import { bulgePoints, countByLayer, splinePoints } from './cadGeometry.ts';

/* ---------- 文字コード ---------- */

const CODEPAGES: Record<string, string> = {
  ANSI_932: 'shift_jis',
  ANSI_936: 'gbk',
  ANSI_949: 'euc-kr',
  ANSI_950: 'big5',
  ANSI_1250: 'windows-1250',
  ANSI_1251: 'windows-1251',
  ANSI_1252: 'windows-1252',
};

/** ヘッダ変数の値を、ASCII として読んだ先頭部分から取り出す。 */
const headerValue = (head: string, name: string): string | null => {
  const m = new RegExp(`\\r?\\n\\s*9\\r?\\n\\${name}\\r?\\n\\s*\\d+\\r?\\n([^\\r\\n]*)`).exec(head);
  return m ? m[1].trim() : null;
};

/** DXF のバイト列を文字列にする。 */
export const decodeDxf = (bytes: Uint8Array): string => {
  // ヘッダは ASCII なので、先頭だけ latin1 で読んで版と文字コードを調べる
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 64 * 1024));
  if (head.startsWith('AutoCAD Binary DXF')) {
    throw new Error('バイナリ形式の DXF には対応していません。CAD で ASCII 形式の DXF として保存し直してください。');
  }
  const ver = headerValue(head, '$ACADVER');
  const verNum = ver && /^AC(\d{4})$/.test(ver) ? Number(ver.slice(2)) : 0;
  if (verNum >= 1021) return new TextDecoder('utf-8').decode(bytes);
  const cp = headerValue(head, '$DWGCODEPAGE')?.toUpperCase();
  const enc = cp ? CODEPAGES[cp] : undefined;
  if (enc) return new TextDecoder(enc).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('shift_jis').decode(bytes);
  }
};

/* ---------- 文字列の整形 ---------- */

/** DXF の文字の制御コード（%%d 等、\U+XXXX）を普通の文字にする。 */
export const cleanDxfText = (s: string): string =>
  s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%%/g, '%')
    .replace(/%%[uUoOkK]/g, '');

/** MTEXT の書式コードを取り除き、行に分ける。 */
export const mtextLines = (s: string): string[] =>
  cleanDxfText(s)
    .replace(/\\[Pp]/g, '\n')
    .replace(/\\[ACcFfHhQqTtWw][^;\\{}]*;/g, '')
    .replace(/\\S([^;]*)[\^#/]([^;]*);/g, '$1/$2')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\~/g, ' ')
    .replace(/\\([\\{}])/g, '$1')
    .replace(/[{}]/g, '')
    .split('\n');

/* ---------- 単位 ---------- */

/** $INSUNITS → 1 単位の mm。0（単位なし）や未対応は null。 */
const INSUNITS_MM: Record<number, number> = {
  1: 25.4,
  2: 304.8,
  4: 1,
  5: 10,
  6: 1000,
  8: 0.0000254,
  9: 0.0254,
  10: 914.4,
  14: 100,
};

/** 対応していない（描かない）図形。読み飛ばした数を注意に出す。 */
// （TABLE は TABLES セクションの表の見出しと同じ名前になるので数えない。表の図形は ACAD_TABLE）
const UNSUPPORTED = ['HATCH', 'IMAGE', 'WIPEOUT', 'REGION', '3DSOLID', 'BODY', 'MLINE', 'LEADER', 'MULTILEADER', 'ACAD_TABLE', 'OLE2FRAME'];

const countUnsupported = (text: string): Map<string, number> => {
  const counts = new Map<string, number>();
  const re = new RegExp(`\\n\\s*0\\r?\\n(${UNSUPPORTED.join('|')})\\r?\\n`, 'g');
  for (const m of text.matchAll(re)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  return counts;
};

/* ---------- 図形の変換 ---------- */

/* dxf-parser の型は図形ごとに分かれているが、ここでは必要な項目だけを緩く読む */
type P = { x: number; y: number; bulge?: number };
type Raw = {
  type: string;
  layer?: string;
  colorIndex?: number;
  center?: P;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  majorAxisEndPoint?: P;
  axisRatio?: number;
  vertices?: P[];
  shape?: boolean;
  controlPoints?: P[];
  fitPoints?: P[];
  degreeOfSplineCurve?: number;
  knotValues?: number[];
  closed?: boolean;
  points?: P[];
  startPoint?: P;
  endPoint?: P;
  position?: P;
  textHeight?: number;
  height?: number;
  rotation?: number;
  xScale?: number;
  yScale?: number;
  text?: string;
  halign?: number;
  valign?: number;
  attachmentPoint?: number;
  directionVector?: P;
  name?: string;
  block?: string;
};

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const deg = (rad: number) => (rad * 180) / Math.PI;
const flat = (ps: P[]) => ps.flatMap((p) => [num(p.x), num(p.y)]);

/** TEXT の配置（グループコード 72 / 73）を共通の形へ。 */
const textAlign = (h: number, v: number): Pick<CadText, 'halign' | 'valign'> => ({
  halign: h === 1 || h === 4 ? 1 : h === 2 ? 2 : 0,
  valign: h === 4 ? 2 : v === 1 ? 1 : v === 2 ? 2 : v === 3 ? 3 : 0,
});

const convertEntity = (e: Raw, out: CadEntity[]): void => {
  const base = { layer: e.layer ?? '0', color: e.colorIndex ?? COLOR_BYLAYER };
  switch (e.type) {
    case 'LINE': {
      const [a, b] = e.vertices ?? [];
      if (a && b) out.push({ ...base, kind: 'line', x1: num(a.x), y1: num(a.y), x2: num(b.x), y2: num(b.y) });
      return;
    }
    case 'CIRCLE':
    case 'ARC': {
      if (!e.center) return;
      const full = e.type === 'CIRCLE';
      out.push({
        ...base,
        kind: 'arc',
        cx: num(e.center.x),
        cy: num(e.center.y),
        r: num(e.radius),
        start: full ? 0 : deg(num(e.startAngle)),
        end: full ? 360 : deg(num(e.endAngle)),
      });
      return;
    }
    case 'ELLIPSE': {
      if (!e.center || !e.majorAxisEndPoint) return;
      out.push({
        ...base,
        kind: 'ellipse',
        cx: num(e.center.x),
        cy: num(e.center.y),
        mx: num(e.majorAxisEndPoint.x),
        my: num(e.majorAxisEndPoint.y),
        ratio: num(e.axisRatio, 1),
        start: num(e.startAngle),
        end: num(e.endAngle, Math.PI * 2),
      });
      return;
    }
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      const vs = e.vertices ?? [];
      if (vs.length < 2) return;
      const closed = !!e.shape;
      out.push({ ...base, kind: 'polyline', pts: bulgePoints(vs, closed), closed });
      return;
    }
    case 'SPLINE': {
      const pts = splinePoints(e.controlPoints ?? [], e.degreeOfSplineCurve ?? 3, e.knotValues ?? [], e.fitPoints ?? []);
      if (pts.length >= 4) out.push({ ...base, kind: 'polyline', pts, closed: !!e.closed });
      return;
    }
    case 'SOLID':
    case 'TRACE': {
      const ps = e.points ?? [];
      // SOLID の頂点の順は 1-2-4-3
      const order = ps.length === 4 ? [ps[0], ps[1], ps[3], ps[2]] : ps;
      if (order.length >= 3) out.push({ ...base, kind: 'solid', pts: flat(order) });
      return;
    }
    case '3DFACE': {
      const ps = e.vertices ?? [];
      if (ps.length >= 3) out.push({ ...base, kind: 'polyline', pts: flat(ps), closed: true });
      return;
    }
    case 'TEXT':
    case 'ATTRIB': {
      if (!e.startPoint || !e.text) return;
      const h = num(e.halign);
      const v = num(e.valign);
      const p0 = e.startPoint;
      const p1 = e.endPoint;
      // 揃えが「両端揃え」「フィット」なら 2 点の間に収める。左下揃え以外は第 2 点が基準点
      const fit = (h === 3 || h === 5) && p1 ? Math.hypot(num(p1.x) - num(p0.x), num(p1.y) - num(p0.y)) : undefined;
      const anchor = (h !== 0 || v !== 0) && !fit && p1 ? p1 : p0;
      const rotation =
        fit && p1 ? deg(Math.atan2(num(p1.y) - num(p0.y), num(p1.x) - num(p0.x))) : num(e.rotation);
      out.push({
        ...base,
        kind: 'text',
        x: num(anchor.x),
        y: num(anchor.y),
        height: num(e.textHeight, 1),
        rotation,
        widthFactor: num(e.xScale, 1),
        content: cleanDxfText(e.text),
        fitWidth: fit,
        ...(fit ? { halign: 0 as const, valign: 0 as const } : textAlign(h, v)),
      });
      return;
    }
    case 'MTEXT': {
      if (!e.position || !e.text) return;
      const h = num(e.height, 1);
      const ap = num(e.attachmentPoint, 1); // 1〜9: 左上・中上・右上・左中…右下
      const col = (ap - 1) % 3;
      const row = Math.floor((ap - 1) / 3);
      const rotation = e.directionVector
        ? deg(Math.atan2(num(e.directionVector.y), num(e.directionVector.x)))
        : num(e.rotation);
      const lines = mtextLines(e.text);
      const pitch = h * 1.6;
      // 複数行は、基準点から行送りで下へずらす（上揃え基準。中・下揃えは全体を上へ戻す）
      const shift = row === 0 ? 0 : row === 1 ? ((lines.length - 1) * pitch) / 2 : (lines.length - 1) * pitch;
      const r = (rotation * Math.PI) / 180;
      lines.forEach((line, i) => {
        if (!line) return;
        const dy = shift - i * pitch;
        out.push({
          ...base,
          kind: 'text',
          x: num(e.position!.x) - Math.sin(r) * dy,
          y: num(e.position!.y) + Math.cos(r) * dy,
          height: h,
          rotation,
          widthFactor: 1,
          content: line,
          halign: col as 0 | 1 | 2,
          valign: row === 0 ? 3 : row === 1 ? 2 : 1,
        });
      });
      return;
    }
    case 'INSERT': {
      if (!e.name || !e.position) return;
      out.push({
        ...base,
        kind: 'insert',
        block: e.name,
        x: num(e.position.x),
        y: num(e.position.y),
        sx: num(e.xScale, 1),
        sy: num(e.yScale, 1),
        rotation: num(e.rotation),
      });
      return;
    }
    case 'DIMENSION': {
      // 寸法は無名ブロック（*D…）に描かれた図形を原点に配置する
      if (e.block) out.push({ ...base, kind: 'insert', block: e.block, x: 0, y: 0, sx: 1, sy: 1, rotation: 0 });
      return;
    }
    default:
      return; // POINT など背景に不要なものは描かない
  }
};

const convertList = (raws: Raw[] | undefined): CadEntity[] => {
  const out: CadEntity[] = [];
  for (const e of raws ?? []) convertEntity(e, out);
  return out;
};

/** DXF のバイト列を読み、共通の形にする。 */
export const readDxf = (bytes: Uint8Array): CadDrawing => {
  const text = decodeDxf(bytes);
  const parsed = new DxfParser().parseSync(text);
  if (!parsed) throw new Error('DXF を読み取れませんでした');
  const entities = convertList(parsed.entities as unknown as Raw[]);

  const blocks: Record<string, CadBlock> = {};
  for (const [name, b] of Object.entries(parsed.blocks ?? {})) {
    blocks[name] = {
      baseX: num(b.position?.x),
      baseY: num(b.position?.y),
      entities: convertList(b.entities as unknown as Raw[] | undefined),
    };
  }

  const counts = countByLayer(entities);
  const rawLayers = Object.values(parsed.tables?.layer?.layers ?? {});
  const layers: CadLayer[] = rawLayers.map((l) => ({
    name: l.name,
    color: Math.abs(num(l.colorIndex, 7)) || 7,
    visible: l.visible !== false && !l.frozen,
    count: counts.get(l.name) ?? 0,
  }));
  // レイヤ表に無いレイヤ名の図形（ブロックの中だけのものも）も表示の対象にする
  const known = new Set(layers.map((l) => l.name));
  const addLayer = (name: string) => {
    if (known.has(name)) return;
    known.add(name);
    layers.push({ name, color: 7, visible: true, count: counts.get(name) ?? 0 });
  };
  for (const name of counts.keys()) addLayer(name);
  for (const b of Object.values(blocks)) for (const e of b.entities) addLayer(e.layer);

  const notes: string[] = [];
  const insunits = num(parsed.header?.$INSUNITS as number | undefined, 0);
  const unitMm = INSUNITS_MM[insunits] ?? null;
  if (unitMm === null) notes.push('図面の単位が書かれていないため、mm とみなします。');
  if (/^\s*999\r?\n[^\r\n]*Jww\.Pro/i.test(text)) {
    notes.push('Jww.Pro で書き出した DXF は用紙上の寸法（mm）です。縮尺（1/N）に元の図面の縮尺を入れてください。');
  }
  const skipped = countUnsupported(text);
  if (skipped.size > 0) {
    notes.push(`描画しない図形があります（${[...skipped].map(([k, v]) => `${k} ${v} 件`).join('、')}）。`);
  }

  return { format: 'dxf', entities, blocks, layers, groups: [], unitMm, defaultScale: 1, notes };
};
