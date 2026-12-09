import { describe, expect, it } from 'vitest';
import { getResizeMode, resizeModeToAttrs } from './types.ts';
import type { ZoneType } from './types.ts';
import { parseZoneList, serializeZoneList } from './zoneListIO.ts';

const base: ZoneType = { id: 'a', name: '通路', width: 0.75, height: 2, color: '#cccccc', resizable: true };

describe('区画のリサイズの設定（不可・縦のみ・幅のみ・両方）', () => {
  it('resizeAxis が無い古いデータは、resizable に従って「両方」か「不可」になる', () => {
    expect(getResizeMode(base)).toBe('both');
    expect(getResizeMode({ ...base, resizable: false })).toBe('none');
    expect(getResizeMode(undefined)).toBe('none');
  });

  it('resizable が false なら resizeAxis があっても「不可」', () => {
    expect(getResizeMode({ ...base, resizable: false, resizeAxis: 'height' })).toBe('none');
  });

  it('設定を属性に直して戻すと同じ設定になる', () => {
    for (const mode of ['none', 'height', 'width', 'both'] as const) {
      expect(getResizeMode({ ...base, ...resizeModeToAttrs(mode) })).toBe(mode);
    }
  });

  it('区画リストに保存して読み直しても縦のみが残る', () => {
    const list = { version: 1 as const, name: 'L', zones: [{ ...base, ...resizeModeToAttrs('height') }] };
    const back = parseZoneList(serializeZoneList(list));
    expect(back.zones[0].resizable).toBe(true);
    expect(getResizeMode(back.zones[0])).toBe('height');
  });

  it('「不可」にすると resizeAxis はファイルに書かれない', () => {
    const list = { version: 1 as const, name: 'L', zones: [{ ...base, ...resizeModeToAttrs('none') }] };
    expect(serializeZoneList(list)).not.toContain('resizeAxis');
  });

  it('知らない resizeAxis はエラーにする', () => {
    const json = JSON.stringify({ version: 1, name: 'L', zones: [{ ...base, resizeAxis: 'diagonal' }] });
    expect(() => parseZoneList(json)).toThrow(/resizeAxis/);
  });
});
