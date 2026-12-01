/**
 * 階層の縮尺が合わせ済みかどうかの判定（v2.9.0）。ツールバーとステータスバーの表示に使う。
 */
import { INITIAL_SCALE_RATIO } from './constants.ts';
import type { Floor } from './types.ts';

export type ScaleStatus = {
  /** 縮尺を合わせ済みか。 */
  set: boolean;
  /** 表示用の短い言葉（設定済み / 未設定 / 要確認）。 */
  label: string;
  /** 詳しい説明（ツールチップ用）。 */
  detail: string;
};

export const scaleStatusOf = (floor: Pick<Floor, 'scaleRatio' | 'scaleInfo'> | undefined): ScaleStatus => {
  const ratio = floor?.scaleRatio ?? INITIAL_SCALE_RATIO;
  const info = floor?.scaleInfo;
  if (info?.status === 'set') return { set: true, label: '設定済み', detail: info.note };
  if (info?.status === 'unconfirmed') {
    // 以前に縮尺を合わせていたなら「要確認」、初期値のままなら「未設定」
    return { set: false, label: ratio !== INITIAL_SCALE_RATIO ? '要確認' : '未設定', detail: info.note };
  }
  // v2.8 以前のデータ: 初期値から変わっていれば合わせ済みとみなす
  return ratio !== INITIAL_SCALE_RATIO
    ? { set: true, label: '設定済み', detail: '読み込んだレイアウトの縮尺' }
    : { set: false, label: '未設定', detail: '「縮尺設定」で図面上の 2 点と実際の距離を指定してください' };
};
