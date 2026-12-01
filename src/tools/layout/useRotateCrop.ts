/**
 * 図面の取り込み画面の回転・トリミングの状態（v2.9.0、PDF 取り込みから共通化）。画面の部品は RotateCrop.tsx。
 */
import { useState } from 'react';
import { rotatedSize, type CropRect } from './pdfRender.ts';

export const PREVIEW_MAX_W = 820;
export const PREVIEW_MAX_H = 520;

/** モーダルの幅（プレビューの最大幅＋余白）。 */
export const ROTATE_CROP_MODAL_SIZE = PREVIEW_MAX_W + 80;

export type RotateCropState = {
  /** 合計の回転角（度）。 */
  deg: number;
  crop: CropRect | null;
  rot90: number;
  fine: number;
  rotateBy: (d: 90 | -90) => void;
  setFine: (v: number) => void;
  setCrop: (c: CropRect | null) => void;
  resetRotation: () => void;
};

/** 回転・トリミングの状態。トリミング範囲は回転後の座標なので、回転を変えると解除する。 */
export const useRotateCrop = (): RotateCropState => {
  const [rot90, setRot90] = useState(0); // 0 / 90 / 180 / 270
  const [fine, setFineRaw] = useState(0); // -45 〜 45（微調整）
  const [crop, setCrop] = useState<CropRect | null>(null);
  return {
    deg: rot90 + fine,
    crop,
    rot90,
    fine,
    rotateBy: (d) => {
      setRot90((r) => (r + d + 360) % 360);
      setCrop(null);
    },
    setFine: (v) => {
      setFineRaw(v);
      setCrop(null);
    },
    setCrop,
    resetRotation: () => {
      setRot90(0);
      setFineRaw(0);
      setCrop(null);
    },
  };
};

/** 読み込み後の画像サイズ（回転後の外接矩形をトリミングした大きさ）。 */
export const outputSizeOf = (src: HTMLCanvasElement | null, rc: RotateCropState): { w: number; h: number } | null => {
  if (!src) return null;
  const rs = rotatedSize(src.width, src.height, rc.deg);
  const c = rc.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  return { w: Math.max(1, Math.round(c.w * rs.width)), h: Math.max(1, Math.round(c.h * rs.height)) };
};

