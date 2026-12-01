import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { arcSegments, bulgePoints, drawingBounds, IDENTITY, walkDrawing } from './cadGeometry.ts';
import { cleanDxfText, decodeDxf, mtextLines, readDxf } from './dxfImport.ts';
import { convertJww, type EzDxfDocument, type EzHeader } from './jwwImport.ts';
import { pxPerMeter } from './cadScale.ts';
import type { CadDrawing } from './cadTypes.ts';

const enc = (s: string) => new TextEncoder().encode(s);

/** グループコードと値の組から ASCII DXF を作る。 */
const dxf = (pairs: (string | number)[]) => {
  const lines: string[] = [];
  for (let i = 0; i < pairs.length; i += 2) lines.push(String(pairs[i]), String(pairs[i + 1]));
  return lines.join('\r\n') + '\r\n';
};

const SAMPLE_DXF = dxf([
  0, 'SECTION', 2, 'HEADER',
  9, '$ACADVER', 1, 'AC1024',
  9, '$INSUNITS', 70, 4,
  0, 'ENDSEC',
  0, 'SECTION', 2, 'TABLES',
  0, 'TABLE', 2, 'LAYER', 70, 2,
  0, 'LAYER', 2, '壁', 70, 0, 62, 1, 6, 'CONTINUOUS',
  0, 'LAYER', 2, '非表示', 70, 0, 62, -3, 6, 'CONTINUOUS',
  0, 'ENDTAB',
  0, 'ENDSEC',
  0, 'SECTION', 2, 'BLOCKS',
  0, 'BLOCK', 8, '0', 2, 'DESK', 70, 0, 10, 0, 20, 0, 30, 0,
  0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 1000, 21, 0, 31, 0,
  0, 'ENDBLK', 8, '0',
  0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES',
  0, 'LINE', 8, '壁', 10, 0, 20, 0, 30, 0, 11, 10000, 21, 0, 31, 0,
  0, 'CIRCLE', 8, '壁', 10, 5000, 20, 5000, 30, 0, 40, 1000,
  0, 'TEXT', 8, '壁', 10, 100, 20, 200, 30, 0, 40, 300, 1, '体育館',
  0, 'LINE', 8, '非表示', 10, -50000, 20, 0, 30, 0, 11, -40000, 21, 0, 31, 0,
  0, 'INSERT', 8, '壁', 2, 'DESK', 10, 2000, 20, 8000, 30, 0, 41, 2, 42, 2, 50, 90,
  0, 'HATCH', 8, '壁',
  0, 'ENDSEC',
  0, 'EOF',
]);

const visibleOf = (d: CadDrawing) => new Set(d.layers.filter((l) => l.visible).map((l) => l.name));

describe('DXF の読み込み', () => {
  it('図形・レイヤ・単位を読み取る', () => {
    const d = readDxf(enc(SAMPLE_DXF));
    expect(d.unitMm).toBe(1);
    expect(d.entities.map((e) => e.kind)).toEqual(['line', 'arc', 'text', 'line', 'insert']);
    expect(d.layers.find((l) => l.name === '壁')).toMatchObject({ color: 1, visible: true, count: 4 });
    expect(d.layers.find((l) => l.name === '非表示')?.visible).toBe(false);
    expect(d.blocks.DESK.entities).toHaveLength(1);
    expect(d.notes.join()).toContain('HATCH 1 件');
    expect(d.notes.join()).not.toContain('TABLE'); // TABLES セクションの表の見出しは図形ではない
  });

  it('非表示のレイヤは範囲に含めず、ブロックは回転・拡大して範囲に入る', () => {
    const d = readDxf(enc(SAMPLE_DXF));
    const b = drawingBounds(d, visibleOf(d))!;
    expect(b.minX).toBeCloseTo(0);
    expect(b.maxX).toBeCloseTo(10000);
    // DESK（長さ 1000 の線）を 2 倍・90° 回転して (2000, 8000) に配置 → y は 8000〜10000
    expect(b.maxY).toBeCloseTo(10000);
  });

  it('ブロック内のレイヤ 0 の図形は配置のレイヤに従って表示・非表示が決まる', () => {
    const d = readDxf(enc(SAMPLE_DXF));
    const hits: number[][] = [];
    walkDrawing(d, new Set(['非表示']), IDENTITY, {
      stroke: (p) => hits.push(p),
      fill: () => {},
      text: () => {},
    });
    expect(hits).toHaveLength(1); // 非表示レイヤの線だけ。壁レイヤの INSERT の中身は出ない
  });

  it('R2004 以前は $DWGCODEPAGE（ANSI_932 = Shift_JIS）で読む', () => {
    const head = dxf([0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$DWGCODEPAGE', 3, 'ANSI_932', 0, 'ENDSEC']);
    // 「体」の Shift_JIS は 0x91 0xCC
    const bytes = new Uint8Array([...enc(head), 0x91, 0xcc]);
    expect(decodeDxf(bytes).endsWith('体')).toBe(true);
  });

  it('文字の制御コードを普通の文字にする', () => {
    expect(cleanDxfText('90%%d \\U+4F53')).toBe('90° 体');
    expect(mtextLines('{\\fMS Gothic|b0;一行目}\\P二行目')).toEqual(['一行目', '二行目']);
  });

  it('バイナリ DXF は分かるように断る', () => {
    expect(() => readDxf(enc('AutoCAD Binary DXF\r\n\x1a\x00'))).toThrow(/バイナリ/);
  });
});

describe('図形の計算', () => {
  it('ふくらみ 1 は半円（中間点が弦から半径分離れる）', () => {
    const pts = bulgePoints([{ x: 0, y: 0, bulge: 1 }, { x: 2, y: 0 }], false);
    const ys = pts.filter((_, i) => i % 2 === 1);
    expect(Math.min(...ys)).toBeCloseTo(-1, 1); // 正のふくらみは反時計回り → 弦の右側（下）を通る
    expect(pts.slice(-2)).toEqual([2, 0]);
  });

  it('円弧の分割数は半径（px）に応じて増え、上限がある', () => {
    expect(arcSegments(10, Math.PI * 2)).toBeLessThan(arcSegments(1000, Math.PI * 2));
    expect(arcSegments(1e9, Math.PI * 2)).toBe(1024);
  });
});

describe('縮尺の換算', () => {
  it('px/m = 1 単位の px × 1000 ÷（単位の mm × N）', () => {
    // 用紙上の mm で 1mm = 5px、縮尺 1/150 → 実寸 1m = 1000/150 mm（用紙）= 33.3px
    expect(pxPerMeter(5, 1, 150)).toBeCloseTo(33.333, 2);
    // 実寸の mm（縮尺 1/1）で 1mm = 0.04px → 1m = 40px
    expect(pxPerMeter(0.04, 1, 1)).toBeCloseTo(40);
  });
});

/* ---------- JWW ---------- */

const header = (scales: number[]): EzHeader => ({
  version: 700,
  layer_groups: Array.from({ length: 16 }, (_, g) => ({
    state: 2,
    scale: scales[g] ?? 1,
    name: '',
    layers: Array.from({ length: 16 }, () => ({ state: 2, name: '' })),
  })),
});

const layers256 = () =>
  Array.from({ length: 256 }, (_, i) => ({ name: `L${i}`, color: 7, frozen: false }));

describe('JWW の変換', () => {
  it('レイヤグループと縮尺を読み取り、範囲が一番広い縮尺 1 以外のグループを初期値にする', () => {
    const dx: EzDxfDocument = {
      layers: layers256(),
      entities: [
        // グループ 0（1/100）: 小さい詳細図
        { type: 'LINE', layer: 'L0', color: 256, x1: 0, y1: 0, x2: 10, y2: 10 },
        // グループ 1（1/1）: 図面枠
        { type: 'LINE', layer: 'L16', color: 256, x1: -400, y1: -300, x2: 400, y2: 300 },
        // グループ 2（1/200）: 広い平面図
        { type: 'LINE', layer: 'L32', color: 256, x1: 0, y1: 0, x2: 300, y2: 200 },
        { type: 'TEXT', layer: 'L32', color: 3, x: 0, y: 0, end_x: 60, end_y: 0, height: 3, content: '体育館' },
      ],
      blocks: [],
      unsupported_entities: [],
    };
    const d = convertJww(dx, header([100, 1, 200]), { images: [{}], diagnostics: [], entities: [] });
    expect(d.groups.slice(0, 3).map((g) => [g.scale, g.count])).toEqual([[100, 1], [1, 1], [200, 2]]);
    expect(d.layers[32].group).toBe(2);
    expect(d.defaultScale).toBe(200);
    expect(d.unitMm).toBe(1);
    const t = d.entities[3];
    expect(t.kind === 'text' && t.fitWidth).toBe(60);
    expect(d.notes.join()).toContain('画像（1 件）');
    expect(d.notes.join()).toContain('縮尺が違います');
  });

  it('非表示のレイヤグループのレイヤは非表示にする', () => {
    const h = header([1]);
    h.layer_groups[1].state = 0;
    const d = convertJww({ layers: layers256(), entities: [], blocks: [], unsupported_entities: [] }, h);
    expect(d.layers[15].visible).toBe(true);
    expect(d.layers[16].visible).toBe(false);
  });
});

/* ezjww の見本の図面（.cache に取得済みのときだけ）で、wasm を通して読めることを確かめる */
const SAMPLE_JWW = path.resolve('.cache/ezjww-src/jww_samples/木造平面例.jww');
const WASM = path.resolve('src/vendor/ezjww/ezjww_wasm_bg.wasm');

describe.skipIf(!existsSync(SAMPLE_JWW))('JWW の読み込み（wasm）', () => {
  it('見本の平面図を読み、範囲と縮尺が求まる', async () => {
    const ez = await import('../../../vendor/ezjww/ezjww_wasm.js');
    ez.initSync({ module: readFileSync(WASM) });
    const bytes = new Uint8Array(readFileSync(SAMPLE_JWW));
    const d = convertJww(ez.readDxfDocument(bytes, false, 32, null, 1), ez.readHeader(bytes), ez.readDocument(bytes));
    expect(d.entities.length).toBeGreaterThan(100);
    expect(drawingBounds(d, visibleOf(d))).not.toBeNull();
    expect(d.defaultScale).toBeGreaterThanOrEqual(1);
  });
});
