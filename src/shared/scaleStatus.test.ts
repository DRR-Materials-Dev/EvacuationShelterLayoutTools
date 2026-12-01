import { describe, expect, it } from 'vitest';
import { INITIAL_SCALE_RATIO } from './constants.ts';
import { scaleStatusOf } from './scaleStatus.ts';

describe('縮尺の状態', () => {
  it('合わせ方が記録されていれば設定済み', () => {
    expect(scaleStatusOf({ scaleRatio: 26.1, scaleInfo: { status: 'set', note: '図面（JWW・1/150）から自動設定' } })).toMatchObject({
      set: true,
      detail: '図面（JWW・1/150）から自動設定',
    });
  });

  it('図面を読み込んだあと合わせていないときは、以前の縮尺があれば要確認、無ければ未設定', () => {
    const note = '図面を読み込んだあと、縮尺を合わせていません';
    expect(scaleStatusOf({ scaleRatio: 30, scaleInfo: { status: 'unconfirmed', note } }).label).toBe('要確認');
    expect(scaleStatusOf({ scaleRatio: INITIAL_SCALE_RATIO, scaleInfo: { status: 'unconfirmed', note } }).label).toBe('未設定');
  });

  it('記録が無い（以前のデータ）ときは初期値かどうかで判断する', () => {
    expect(scaleStatusOf({ scaleRatio: 30.6 }).set).toBe(true);
    expect(scaleStatusOf({ scaleRatio: INITIAL_SCALE_RATIO }).set).toBe(false);
    expect(scaleStatusOf(undefined).set).toBe(false);
  });
});
