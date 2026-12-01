/**
 * CAD 図面の縮尺の換算（v2.9.0）。
 *
 * 背景の画像で、実際の寸法 1m が何 px か（= 階層の scaleRatio）を求める。
 *   実寸 1m = 1000mm。図面上では 1000 / N mm（縮尺 1/N）= 1000 / (N × unitMm) 単位。
 *   よって px/m = pxPerUnit × 1000 / (unitMm × N)。
 * 画像を回転・トリミングしても 1px の大きさは変わらないので、この値はそのまま使える。
 */
export const pxPerMeter = (pxPerUnit: number, unitMm: number, scaleN: number): number =>
  (pxPerUnit * 1000) / (unitMm * scaleN);
