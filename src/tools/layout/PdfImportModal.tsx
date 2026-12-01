import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Group, Modal, Pagination, Select, Stack, Text } from '@mantine/core';
import { composeOutput, openPdf, renderPdfPage, type PdfDoc } from './pdfRender.ts';
import { CropHint, CropPreview, RotateControls } from './RotateCrop.tsx';
import { outputSizeOf, ROTATE_CROP_MODAL_SIZE, useRotateCrop } from './useRotateCrop.ts';

type Props = {
  file: File;
  /** 取り込み先の階層名（表示用）。 */
  floorName: string;
  onCancel: () => void;
  onImport: (bg: { dataUrl: string; width: number; height: number }) => void;
};

const RESOLUTIONS = [
  { value: '2000', label: '標準（長辺 2000px）' },
  { value: '3000', label: '高精細（長辺 3000px）' },
  { value: '4000', label: '最高精細（長辺 4000px）' },
];

/**
 * PDF 図面の取り込みモーダル（v2.7.0）。
 * ページを 1 枚選び、回転・トリミングしてから現在の階層の背景画像として読み込む。
 * 別の階層に別ページを使う場合は、その階層に切り替えて改めて読み込む（1 回 = 1 階層 = 1 ページ）。
 */
const PdfImportModal = ({ file, floorName, onCancel, onImport }: Props) => {
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [page, setPage] = useState(1);
  const [longSide, setLongSide] = useState('3000');
  const [src, setSrc] = useState<HTMLCanvasElement | null>(null);
  /** 描画が完了したページ・解像度のキー（現在のキーと異なる間は読込中）。 */
  const [renderedKey, setRenderedKey] = useState<string | null>(null);
  const [openFailed, setOpenFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rc = useRotateCrop();
  const { deg, crop, setCrop } = rc;
  const loading = !openFailed && (doc === null || renderedKey !== `${page}:${longSide}`);

  /* ---------- PDF を開く ---------- */
  useEffect(() => {
    let cancelled = false;
    let opened: PdfDoc | null = null;
    openPdf(file)
      .then((d) => {
        opened = d;
        if (cancelled) {
          void d.destroy();
          return;
        }
        setDoc(d);
      })
      .catch(() => {
        if (!cancelled) {
          setError('PDF を開けませんでした（破損しているか、パスワード保護されている可能性があります）');
          setOpenFailed(true);
        }
      });
    return () => {
      cancelled = true;
      if (opened) void opened.destroy();
    };
  }, [file]);

  /* ---------- ページ描画（ページ・解像度の変更時） ---------- */
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    const key = `${page}:${longSide}`;
    renderPdfPage(doc, page, Number(longSide))
      .then((c) => {
        if (cancelled) return;
        setSrc(c);
        setError(null);
      })
      .catch(() => {
        if (!cancelled) setError(`${page} ページ目の描画に失敗しました`);
      })
      .finally(() => {
        if (!cancelled) setRenderedKey(key);
      });
    return () => {
      cancelled = true;
    };
  }, [doc, page, longSide]);

  const outputSize = outputSizeOf(src, rc);

  const handleImport = useCallback(() => {
    if (!src) return;
    try {
      const out = composeOutput(src, deg, crop);
      onImport({ dataUrl: out.toDataURL('image/png'), width: out.width, height: out.height });
    } catch {
      setError('画像の生成に失敗しました（解像度を下げて再度お試しください）');
    }
  }, [src, deg, crop, onImport]);

  const numPages = doc?.numPages ?? 0;

  return (
    <Modal
      opened
      onClose={onCancel}
      title={`PDF から図面を読み込む（${floorName} に読み込み）`}
      size={ROTATE_CROP_MODAL_SIZE}
      centered
    >
      <Stack gap="sm">
        <Text size="xs" c="dimmed">
          ファイル: {file.name}
          {numPages > 0 && ` ／ 全 ${numPages} ページ`}
          。読み込むのは 1 ページのみです。別のページを他の階層に使う場合は、その階層を選んでから改めて読み込んでください。
        </Text>
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}

        {numPages > 1 && (
          <Group gap="xs" wrap="nowrap">
            <Text size="sm" style={{ whiteSpace: 'nowrap' }}>
              ページ
            </Text>
            <Pagination
              total={numPages}
              value={page}
              onChange={(p) => {
                setPage(p);
                setCrop(null);
              }}
              size="sm"
              siblings={2}
            />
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
          <Text size="xs" c="dimmed">
            {outputSize && `読み込み後の画像サイズ: ${outputSize.w} × ${outputSize.h} px`}
          </Text>
          <Group gap="xs">
            <Button variant="default" onClick={onCancel}>
              キャンセル
            </Button>
            <Button onClick={handleImport} disabled={!src || loading}>
              この階層の図面として読み込む
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
};

export default PdfImportModal;
