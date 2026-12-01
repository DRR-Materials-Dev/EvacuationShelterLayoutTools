/**
 * 図面の取り込み画面の「回転・傾き補正・トリミング」（v2.7.0 の PDF 取り込みから共通化、v2.9.0）。
 * PDF の取り込み（PdfImportModal）と CAD 図面の取り込み（CadImportModal）で使う。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Group, Loader, Slider, Stack, Text, Tooltip } from '@mantine/core';
import { IconCrop, IconRotate2, IconRotateClockwise2 } from '@tabler/icons-react';
import { rotatedSize, type CropRect } from './pdfRender.ts';
import { PREVIEW_MAX_H, PREVIEW_MAX_W, type RotateCropState } from './useRotateCrop.ts';

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 左右 90° 回転・傾き補正・回転を戻すボタン。 */
export const RotateControls = ({ rc }: { rc: RotateCropState }) => (
  <>
    <Group gap={4}>
      <Tooltip label="左に 90° 回転">
        <Button variant="default" leftSection={<IconRotate2 size={16} />} onClick={() => rc.rotateBy(-90)}>
          左 90°
        </Button>
      </Tooltip>
      <Tooltip label="右に 90° 回転">
        <Button variant="default" leftSection={<IconRotateClockwise2 size={16} />} onClick={() => rc.rotateBy(90)}>
          右 90°
        </Button>
      </Tooltip>
    </Group>
    <Stack gap={2} style={{ flex: 1, minWidth: 200 }}>
      <Text size="sm">
        傾き補正: {rc.fine > 0 ? '+' : ''}
        {rc.fine}°（合計 {((rc.deg % 360) + 360) % 360}°）
      </Text>
      <Slider
        value={rc.fine}
        onChange={rc.setFine}
        min={-45}
        max={45}
        step={0.5}
        label={(v) => `${v}°`}
        marks={[{ value: 0 }]}
      />
    </Stack>
    <Button variant="subtle" color="gray" onClick={rc.resetRotation}>
      回転を戻す
    </Button>
  </>
);

/** トリミングの説明と解除ボタン。 */
export const CropHint = ({ rc }: { rc: RotateCropState }) => (
  <Group gap="xs" justify="space-between">
    <Text size="xs" c="dimmed">
      <IconCrop size={12} style={{ verticalAlign: 'middle' }} /> プレビュー上をドラッグすると、その範囲だけを切り抜きます（トリミング）。
    </Text>
    <Button size="compact-xs" variant="default" onClick={() => rc.setCrop(null)} disabled={!rc.crop}>
      トリミング解除
    </Button>
  </Group>
);

/** 回転を反映したプレビュー。ドラッグでトリミング範囲を指定する。 */
export const CropPreview = ({
  rc,
  src,
  loading,
}: {
  rc: RotateCropState;
  src: HTMLCanvasElement | null;
  loading: boolean;
}) => {
  const { deg, crop, setCrop } = rc;
  const [draft, setDraft] = useState<CropRect | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  /* ---------- プレビュー寸法 ---------- */
  const geom = useMemo(() => {
    if (!src) return null;
    const rs = rotatedSize(src.width, src.height, deg);
    const s = Math.min(PREVIEW_MAX_W / rs.width, PREVIEW_MAX_H / rs.height, 1);
    return { s, pw: Math.round(rs.width * s), ph: Math.round(rs.height * s) };
  }, [src, deg]);

  /* ---------- プレビュー描画 ---------- */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !src || !geom) return;
    canvas.width = geom.pw;
    canvas.height = geom.ph;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, geom.pw, geom.ph);
    ctx.translate(geom.pw / 2, geom.ph / 2);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.drawImage(
      src,
      (-src.width * geom.s) / 2,
      (-src.height * geom.s) / 2,
      src.width * geom.s,
      src.height * geom.s,
    );
    ctx.restore();
    const r = draft ?? crop;
    if (r) {
      const x = r.x * geom.pw;
      const y = r.y * geom.ph;
      const w = r.w * geom.pw;
      const h = r.h * geom.ph;
      // 切り抜き範囲外を暗くする
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(0, 0, geom.pw, y);
      ctx.fillRect(0, y + h, geom.pw, geom.ph - y - h);
      ctx.fillRect(0, y, x, h);
      ctx.fillRect(x + w, y, geom.pw - x - w, h);
      ctx.strokeStyle = '#1e88e5';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(x + 1, y + 1, Math.max(0, w - 2), Math.max(0, h - 2));
    }
  }, [src, geom, deg, crop, draft]);

  /* ---------- トリミング（ドラッグで範囲指定） ---------- */
  const toNorm = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: clamp01((e.clientX - rect.left) / rect.width),
      y: clamp01((e.clientY - rect.top) / rect.height),
    };
  };
  const rectFrom = (a: { x: number; y: number }, b: { x: number; y: number }): CropRect => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  });
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = toNorm(e);
    setDraft(null);
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStart.current) return;
    setDraft(rectFrom(dragStart.current, toNorm(e)));
  };
  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStart.current) return;
    const r = rectFrom(dragStart.current, toNorm(e));
    dragStart.current = null;
    setDraft(null);
    // ごく小さい範囲（クリックのみ）は無視して既存のトリミングを維持
    if (geom && r.w * geom.pw >= 8 && r.h * geom.ph >= 8) setCrop(r);
  };

  return (
    <div
      style={{
        position: 'relative',
        minHeight: 200,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        background: '#eceff1',
        borderRadius: 4,
        padding: 8,
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          display: src ? 'block' : 'none',
          cursor: 'crosshair',
          boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
          touchAction: 'none',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          dragStart.current = null;
          setDraft(null);
        }}
      />
      {loading && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            background: 'rgba(255,255,255,0.6)',
          }}
        >
          <Loader />
        </div>
      )}
    </div>
  );
};
