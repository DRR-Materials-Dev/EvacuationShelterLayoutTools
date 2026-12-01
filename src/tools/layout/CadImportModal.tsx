import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Text,
} from '@mantine/core';
import { composeOutput } from './pdfRender.ts';
import { CropHint, CropPreview, RotateControls } from './RotateCrop.tsx';
import { outputSizeOf, ROTATE_CROP_MODAL_SIZE, useRotateCrop } from './useRotateCrop.ts';
import { layoutFor, renderCad, type ColorMode } from './cad/cadRender.ts';
import { pxPerMeter } from './cad/cadScale.ts';
import type { CadDrawing, CadLayer } from './cad/cadTypes.ts';
import type { ScaleSetting } from '../../shared/types.ts';
import { isJwwFile, readJww } from './cad/jwwImport.ts';

type Props = {
  file: File;
  /** 取り込み先の階層名（表示用）。 */
  floorName: string;
  onCancel: () => void;
  /** scale は縮尺（1m あたりの px と合わせ方）。縮尺を合わせないときは null。 */
  onImport: (bg: { dataUrl: string; width: number; height: number }, scale: ScaleSetting | null) => void;
};

const RESOLUTIONS = [
  { value: '2000', label: '標準（長辺 2000px）' },
  { value: '3000', label: '高精細（長辺 3000px）' },
  { value: '4000', label: '最高精細（長辺 4000px）' },
];

const UNITS = [
  { value: '1', label: 'mm' },
  { value: '10', label: 'cm' },
  { value: '1000', label: 'm' },
];

const hex = (n: number) => n.toString(16).toUpperCase();

/** 元の図面で表示されているレイヤ。 */
const initialVisible = (d: CadDrawing) => new Set(d.layers.filter((l) => l.visible).map((l) => l.name));

/**
 * CAD 図面（JWW / DXF）の取り込みモーダル（v2.9.0）。
 * 表示するレイヤを選び、縮尺（1/N）を確かめ、回転・トリミングしてから、現在の階層の背景画像として読み込む。
 * 図面の寸法から階層の縮尺（1m あたりの px）も合わせる。
 */
const CadImportModal = ({ file, floorName, onCancel, onImport }: Props) => {
  const isJww = isJwwFile(file);
  const [drawing, setDrawing] = useState<CadDrawing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState<ReadonlySet<string>>(new Set());
  const [longSide, setLongSide] = useState('3000');
  const [colorMode, setColorMode] = useState<ColorMode>('mono');
  const [scaleN, setScaleN] = useState<number | string>(1);
  const [unitMm, setUnitMm] = useState('1');
  const [applyScale, setApplyScale] = useState(true);
  const [src, setSrc] = useState<HTMLCanvasElement | null>(null);
  const [pxPerUnit, setPxPerUnit] = useState<number | null>(null);
  const [rendering, setRendering] = useState(false);
  const rc = useRotateCrop();
  const { deg, crop, setCrop } = rc;

  /* ---------- 図面を読む ---------- */
  useEffect(() => {
    let cancelled = false;
    file
      .arrayBuffer()
      .then((buf) => {
        const bytes = new Uint8Array(buf);
        // dxf-parser は DXF を選んだときだけ読み込む（jwwImport も wasm は動的 import）
        return isJww ? readJww(bytes) : import('./cad/dxfImport.ts').then((m) => m.readDxf(bytes));
      })
      .then((d) => {
        if (cancelled) return;
        setDrawing(d);
        setVisible(initialVisible(d));
        setScaleN(d.defaultScale);
        setUnitMm(String(d.unitMm ?? 1));
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const msg = e instanceof Error && /[ぁ-んァ-ン一-龥]/.test(e.message) ? e.message : null;
        setError(msg ?? `${isJww ? 'JWW' : 'DXF'} ファイルを読み取れませんでした（破損しているか、対応していない形式の可能性があります）`);
      });
    return () => {
      cancelled = true;
    };
  }, [file, isJww]);

  /* ---------- 描画（レイヤ・解像度・色の変更時） ---------- */
  useEffect(() => {
    if (!drawing) return;
    let cancelled = false;
    setRendering(true);
    // 描画は同期処理なので、読込中の表示を出してから次のタイミングで描く
    const t = setTimeout(() => {
      try {
        const layout = layoutFor(drawing, visible, Number(longSide));
        if (cancelled) return;
        if (!layout) {
          setSrc(null);
          setPxPerUnit(null);
          setError('表示するレイヤに図形がありません。レイヤを選んでください。');
        } else {
          setSrc(renderCad(drawing, visible, layout, colorMode));
          setPxPerUnit(layout.pxPerUnit);
          setError(null);
        }
      } catch {
        if (!cancelled) setError('図面の描画に失敗しました（解像度を下げて再度お試しください）');
      } finally {
        if (!cancelled) setRendering(false);
      }
    }, 30);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [drawing, visible, longSide, colorMode]);

  // 範囲が変わるとトリミング範囲の意味が変わるので解除する
  useEffect(() => {
    setCrop(null);
  }, [drawing, visible, setCrop]);

  /* ---------- レイヤ ---------- */
  const listed = useMemo(() => (drawing ? drawing.layers.filter((l) => l.count > 0) : []), [drawing]);
  const sections = useMemo(() => {
    if (!drawing) return [];
    if (drawing.groups.length === 0) return [{ key: 'all', title: null as string | null, layers: listed }];
    return drawing.groups
      .map((g) => ({
        key: `g${g.index}`,
        title: `グループ ${hex(g.index)}${g.name && !/^Group/i.test(g.name) ? `「${g.name}」` : ''}（縮尺 1/${g.scale}）`,
        layers: listed.filter((l) => l.group === g.index),
      }))
      .filter((s) => s.layers.length > 0);
  }, [drawing, listed]);

  const setLayers = (layers: CadLayer[], on: boolean) =>
    setVisible((prev) => {
      const next = new Set(prev);
      for (const l of layers) {
        if (on) next.add(l.name);
        else next.delete(l.name);
      }
      return next;
    });

  /* ---------- 縮尺 ---------- */
  const n = typeof scaleN === 'number' ? scaleN : Number(scaleN);
  const scaleValid = Number.isFinite(n) && n > 0;
  const ratio = pxPerUnit !== null && scaleValid ? pxPerMeter(pxPerUnit, Number(unitMm), n) : null;
  const outputSize = outputSizeOf(src, rc);
  // 縮尺が確実に分かるのは、JWW で図面のレイヤグループの縮尺を使うときだけ（DXF は縮尺の情報を持たない）
  const scaleCertain = isJww && !!drawing?.groups.some((g) => g.count > 0 && g.scale === n);
  const scaleOptions = useMemo(() => {
    if (!drawing) return [];
    const seen = new Map<number, string[]>();
    for (const g of drawing.groups) {
      if (g.count === 0) continue;
      seen.set(g.scale, [...(seen.get(g.scale) ?? []), hex(g.index)]);
    }
    return [...seen].map(([s, gs]) => ({ value: String(s), label: `1/${s}（グループ ${gs.join('・')}）` }));
  }, [drawing]);

  const handleImport = useCallback(() => {
    if (!src) return;
    try {
      const out = composeOutput(src, deg, crop);
      onImport(
        { dataUrl: out.toDataURL('image/png'), width: out.width, height: out.height },
        applyScale && ratio !== null && Number.isFinite(ratio) && ratio > 0
          ? {
              ratio,
              certain: scaleCertain,
              note: scaleCertain
                ? `図面（JWW・縮尺 1/${n}）の寸法から自動設定`
                : `${isJww ? 'JWW' : 'DXF'} に入力した縮尺 1/${n} で設定。${
                    isJww ? '図面のレイヤグループに無い縮尺なので' : 'DXF には縮尺の情報が無いので'
                  }、寸法線を「縮尺設定」で測って確かめてください`,
            }
          : null,
      );
    } catch {
      setError('画像の生成に失敗しました（解像度を下げて再度お試しください）');
    }
  }, [src, deg, crop, onImport, applyScale, ratio, isJww, n, scaleCertain]);

  const loading = !error && (drawing === null || rendering);

  return (
    <Modal
      opened
      onClose={onCancel}
      title={`CAD 図面（${isJww ? 'JWW' : 'DXF'}）から読み込む（${floorName} に読み込み）`}
      size={ROTATE_CROP_MODAL_SIZE}
      centered
    >
      <Stack gap="sm">
        <Text size="xs" c="dimmed">
          ファイル: {file.name}
          {drawing && ` ／ 図形 ${drawing.entities.length.toLocaleString()} 件`}
          。表示するレイヤを選んでから読み込んでください。図面の寸法から、この階層の縮尺も合わせます。
        </Text>
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
        {drawing && drawing.notes.length > 0 && (
          <Alert color="yellow" variant="light" p="xs">
            {drawing.notes.map((t) => (
              <Text key={t} size="xs">
                ・{t}
              </Text>
            ))}
          </Alert>
        )}

        {drawing && (
          <Group align="flex-start" gap="md" wrap="nowrap">
            {/* レイヤ */}
            <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
              <Group justify="space-between">
                <Text size="sm" fw={500}>
                  表示するレイヤ
                </Text>
                <Group gap={4}>
                  <Button size="compact-xs" variant="default" onClick={() => setVisible(new Set(drawing.layers.map((l) => l.name)))}>
                    すべて表示
                  </Button>
                  <Button size="compact-xs" variant="default" onClick={() => setVisible(initialVisible(drawing))}>
                    元の表示に戻す
                  </Button>
                </Group>
              </Group>
              <ScrollArea h={150} type="auto" style={{ border: '1px solid #dee2e6', borderRadius: 4 }} p={6}>
                <Stack gap={6}>
                  {sections.map((s) => {
                    const on = s.layers.filter((l) => visible.has(l.name)).length;
                    return (
                      <Stack key={s.key} gap={2}>
                        {s.title && (
                          <Checkbox
                            size="xs"
                            fw={500}
                            label={s.title}
                            checked={on === s.layers.length}
                            indeterminate={on > 0 && on < s.layers.length}
                            onChange={(e) => setLayers(s.layers, e.currentTarget.checked)}
                          />
                        )}
                        <Group gap={8} pl={s.title ? 20 : 0}>
                          {s.layers.map((l) => (
                            <Checkbox
                              key={l.name}
                              size="xs"
                              label={`${l.name}（${l.count}）`}
                              checked={visible.has(l.name)}
                              onChange={(e) => setLayers([l], e.currentTarget.checked)}
                            />
                          ))}
                        </Group>
                      </Stack>
                    );
                  })}
                </Stack>
              </ScrollArea>
            </Stack>

            {/* 縮尺・表示 */}
            <Stack gap={6} w={250}>
              {scaleOptions.length > 1 && (
                <Select
                  label="縮尺の基準（配置する平面図のグループ）"
                  size="xs"
                  data={scaleOptions}
                  value={scaleOptions.some((o) => o.value === String(n)) ? String(n) : null}
                  placeholder="直接入力"
                  onChange={(v) => v && setScaleN(Number(v))}
                  allowDeselect={false}
                  comboboxProps={{ withinPortal: true }}
                />
              )}
              <Group gap={6} wrap="nowrap" align="flex-end">
                <NumberInput
                  label="図面の縮尺 1/N"
                  size="xs"
                  value={scaleN}
                  onChange={setScaleN}
                  min={0.0001}
                  decimalScale={4}
                  leftSection={<Text size="xs">1/</Text>}
                  error={!scaleValid}
                  style={{ flex: 1 }}
                />
                {!isJww && (
                  <Select
                    label="図面の単位"
                    size="xs"
                    data={UNITS}
                    value={unitMm}
                    onChange={(v) => v && setUnitMm(v)}
                    allowDeselect={false}
                    w={80}
                    comboboxProps={{ withinPortal: true }}
                  />
                )}
              </Group>
              <SegmentedControl
                size="xs"
                value={colorMode}
                onChange={(v) => setColorMode(v as ColorMode)}
                data={[
                  { value: 'mono', label: '白黒' },
                  { value: 'color', label: 'カラー' },
                ]}
              />
              <Checkbox
                size="xs"
                label="この階層の縮尺を図面に合わせる"
                checked={applyScale}
                onChange={(e) => setApplyScale(e.currentTarget.checked)}
              />
              {applyScale && !scaleCertain && (
                <Text size="xs" c="orange.8">
                  {isJww ? '図面に無い縮尺です。' : 'DXF には縮尺の情報がありません。'}
                  読み込み後の縮尺は「要確認」になります。寸法線を測って確かめてください。
                </Text>
              )}
            </Stack>
          </Group>
        )}

        <Group gap="md" wrap="wrap" align="flex-end">
          <Select
            label="解像度"
            data={RESOLUTIONS}
            value={longSide}
            onChange={(v) => v && setLongSide(v)}
            allowDeselect={false}
            w={200}
            comboboxProps={{ withinPortal: true }}
          />
          <RotateControls rc={rc} />
        </Group>

        <CropHint rc={rc} />

        <CropPreview rc={rc} src={src} loading={loading} />

        <Group justify="space-between">
          <Stack gap={0}>
            <Text size="xs" c="dimmed">
              {outputSize && `読み込み後の画像サイズ: ${outputSize.w} × ${outputSize.h} px`}
            </Text>
            <Text size="xs" c={applyScale ? undefined : 'dimmed'}>
              {ratio !== null && outputSize
                ? `縮尺: 1m = ${ratio.toFixed(1)} px（画像の範囲は実寸で約 ${(outputSize.w / ratio).toFixed(1)} × ${(outputSize.h / ratio).toFixed(1)} m）`
                : ''}
            </Text>
          </Stack>
          <Group gap="xs">
            <Button variant="default" onClick={onCancel}>
              キャンセル
            </Button>
            <Button onClick={handleImport} disabled={!src || loading || (applyScale && ratio === null)}>
              この階層の図面として読み込む
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
};

export default CadImportModal;
