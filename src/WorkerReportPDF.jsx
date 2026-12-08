// src/WorkerReportPDF.jsx
// 就労日報の PDF ダウンロード（@react-pdf/renderer）。A4 横、1 人 1 ページ。
// 中身は印刷用 HTML（utils/pdfExportUtils.js）と同じ buildWorkerReportModel で組み立てる。

import React from 'react';
import { Document, Page, Text, View, StyleSheet, Font, Svg, Line, pdf } from '@react-pdf/renderer';
import { buildWorkerReportModel, REPORT_FOOTNOTE_LINES } from './utils/workerReportModel';

// ============================================================
// フォント登録（EstimatePDF.jsx と同じ NotoSansJP を使用）
// ============================================================
const fontBase = typeof window !== 'undefined'
  ? `${window.location.origin}/fonts`
  : '/fonts';

Font.register({
  family: 'NotoSansJP',
  fonts: [
    { src: `${fontBase}/NotoSansJP-Regular.ttf`, fontWeight: 'normal' },
    { src: `${fontBase}/NotoSansJP-Bold.ttf`, fontWeight: 'bold' },
  ],
});

// 日本語の折り返しでハイフンが付与されるのを防ぐ
Font.registerHyphenationCallback((word) => [word]);

// ============================================================
// 寸法（pt）。A4 横 842 × 595 から余白を引いた幅 808 に、印刷用 HTML の列幅を縮めて合わせる
// ============================================================
const BW = 1.2; // 罫線の太さ
const W_GROUP = 19;  // 現場①・協力会社 などの縦書きの列
const W_NAME = 28;   // 項目名（左）
const W_QTY = 26;    // 項目名（右：人数・数量）
const W_LABEL = W_NAME + W_QTY;
const W_MAIN = 79;   // 1 日の内容の列
const W_SUB = 26;    // 1 日の数値の列（人数・承認サイン）
const W_DAY = W_MAIN + W_SUB;
const W_CORNER = W_GROUP + W_LABEL;
const W_TABLE = W_CORNER + W_DAY * 7 + BW; // 左の外枠の太さを足す

const H_HEADER = 32;
// 現場①は「出発時間（早出の時のみ記入）」の行を持つ（新しい様式。docs/specs/early-overtime-travel.md 決定 #15）
const H_SITE = [
  { name: 18, departure: 15, time: 18, content: 42 },
  { name: 17, time: 17, content: 46 },
  { name: 17, time: 17, content: 46 },
];
const H_SUB_ROW = 24;
const H_ALLOWANCE = 36;
const H_TOTAL = 36;

const LINE_HEIGHT = 1.15;
const MIN_FONT_SIZE = 4.5;

// NotoSansJP-Regular の半角英数記号（U+0020〜U+007E）の字幅（1/1000 em）。フォントの値をそのまま写したもの
const ASCII_WIDTHS = [
  224, 323, 474, 555, 555, 921, 680, 278, 338, 338, 467, 555, 278, 347, 278, 392,
  555, 555, 555, 555, 555, 555, 555, 555, 555, 555, 278, 278, 555, 555, 555, 474,
  946, 608, 657, 638, 688, 589, 552, 689, 728, 293, 535, 646, 543, 812, 723, 742,
  633, 742, 635, 596, 599, 721, 575, 878, 573, 531, 603, 338, 392, 338, 555, 559,
  606, 563, 618, 510, 620, 554, 325, 564, 607, 275, 275, 552, 284, 926, 610, 606,
  620, 620, 388, 468, 377, 607, 521, 802, 498, 521, 475, 338, 270, 338, 555,
];
// 見積もりと実際の描画の差で欄からはみ出さないよう、幅に少し余裕を残す
const WRAP_SAFETY = 0.97;

/** 文字の幅（em）。半角英数記号はフォントの字幅、半角カナは 0.5、それ以外（全角）は 1 */
const charWidthEm = (ch) => {
  const code = ch.codePointAt(0);
  if (code >= 0x20 && code <= 0x7e) return ASCII_WIDTHS[code - 0x20] / 1000;
  if (code >= 0xff61 && code <= 0xff9f) return 0.5;
  return 1;
};

/**
 * 幅 w に収まるよう 1 文字単位で折り返す。
 * react-pdf の折り返しは日本語の途中にハイフンを付けるため、改行をこちらで入れる
 */
export const wrapByWidth = (text, size, width) => {
  const w = width * WRAP_SAFETY;
  const lines = [];
  let line = '';
  let lineWidth = 0;
  for (const ch of String(text)) {
    const cw = charWidthEm(ch) * size;
    if (line && lineWidth + cw > w) {
      lines.push(line);
      line = '';
      lineWidth = 0;
    }
    line += ch;
    lineWidth += cw;
  }
  lines.push(line);
  return lines;
};

/** 幅 w × 高さ h の欄に収まる文字の大きさと、折り返した行（base を上限に小さくしていく） */
export const fitLines = (lines, base, w, h) => {
  let size = base;
  for (; size > MIN_FONT_SIZE; size -= 0.25) {
    const wrapped = lines.flatMap(l => wrapByWidth(l, size, w));
    if (wrapped.length * size * LINE_HEIGHT <= h) return { size, lines: wrapped };
  }
  return { size: MIN_FONT_SIZE, lines: lines.flatMap(l => wrapByWidth(l, MIN_FONT_SIZE, w)) };
};

const S = StyleSheet.create({
  page: {
    fontFamily: 'NotoSansJP',
    fontSize: 8,
    paddingTop: 22,
    paddingBottom: 12,
    paddingLeft: 20,
    paddingRight: 14,
    color: '#000',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginBottom: 4,
  },
  title: { fontSize: 16, fontWeight: 'bold' },
  workerName: {
    fontSize: 16,
    fontWeight: 'bold',
    borderBottom: `1.5pt solid #000`,
    paddingHorizontal: 3,
  },
  table: {
    width: W_TABLE,
    borderTop: `${BW}pt solid #000`,
    borderLeft: `${BW}pt solid #000`,
  },
  row: { flexDirection: 'row' },
  cell: {
    borderRight: `${BW}pt solid #000`,
    borderBottom: `${BW}pt solid #000`,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 1.5,
    overflow: 'hidden',
  },
  left: { alignItems: 'flex-start', paddingHorizontal: 2.5 },
  label: { fontSize: 9, textAlign: 'center', lineHeight: 1.1 },
  smallLabel: { fontSize: 7, textAlign: 'center' },
  footnote: {
    borderRight: `${BW}pt solid #000`,
    borderBottom: `${BW}pt solid #000`,
    paddingVertical: 2,
    paddingHorizontal: 3,
    fontSize: 6.2,
    lineHeight: 1.35,
  },
});

// ============================================================
// 部品
// ============================================================
const Cell = ({ w, h, left = false, style, children }) => (
  <View style={[S.cell, left && S.left, { width: w, height: h }, style]}>{children}</View>
);

/** 縦書き（1 文字ずつ改行して積む） */
const VerticalText = ({ text, size }) => (
  <Text style={{ fontSize: size, lineHeight: 1.05, textAlign: 'center' }}>{[...text].join('\n')}</Text>
);

/** 複数行の文字。欄（幅 w × 高さ h）に収まるよう折り返し、文字を小さくする */
const Lines = ({ lines, w, h, base, align = 'left' }) => {
  const padX = align === 'left' ? 2.5 : 1.5;
  const fit = fitLines(lines, base, w - BW - padX * 2 - 1, h - BW - 2);
  return (
    <Text style={{ fontSize: fit.size, lineHeight: LINE_HEIGHT, textAlign: align }}>
      {fit.lines.join('\n')}
    </Text>
  );
};

/** 左端の縦書きの見出しと、その右に積む行 */
const Section = ({ title, titleSize, height, children }) => (
  <View style={S.row}>
    <Cell w={W_GROUP} h={height}><VerticalText text={title} size={titleSize} /></Cell>
    <View>{children}</View>
  </View>
);

const CornerCell = () => (
  <View style={[S.cell, { width: W_CORNER, height: H_HEADER, paddingHorizontal: 0 }]}>
    <Svg width={W_CORNER - BW} height={H_HEADER - BW} style={{ position: 'absolute', top: 0, left: 0 }}>
      <Line x1={0} y1={0} x2={W_CORNER - BW} y2={H_HEADER - BW} strokeWidth={1.2} stroke="#000" />
    </Svg>
    <Text style={{ position: 'absolute', top: 2, right: 3, fontSize: 7 }}>日付</Text>
    <Text style={{ position: 'absolute', bottom: 2, left: 3, fontSize: 7 }}>項目</Text>
  </View>
);

const EMPTY_TIME = ':　〜　:';

const SiteSection = ({ g, cells, departureTimes }) => {
  const h = H_SITE[g];
  const hasDeparture = !!h.departure;
  return (
    <Section title={`現場${'①②③'[g]}`} titleSize={10} height={h.name + (h.departure || 0) + h.time + h.content}>
      <View style={S.row}>
        <Cell w={W_LABEL} h={h.name}><Text style={S.label}>現場名</Text></Cell>
        {cells.map((c, i) => (
          <Cell key={i} w={W_DAY} h={h.name}>
            {c.kind !== 'empty' && (
              <Lines lines={[c.siteName]} w={W_DAY} h={h.name} base={8} align="center" />

            )}
          </Cell>
        ))}
      </View>
      {hasDeparture && (
        <View style={S.row}>
          <Cell w={W_LABEL} h={h.departure}>
            <Text style={{ fontSize: 6.5, textAlign: 'center', lineHeight: 1 }}>出発時間</Text>
            <Text style={{ fontSize: 3.8, textAlign: 'center', lineHeight: 1 }}>(早出の時のみ記入)</Text>
          </Cell>
          {cells.map((_, i) => (
            <Cell key={i} w={W_DAY} h={h.departure}>
              {departureTimes?.[i] ? <Text style={{ fontSize: 7.8 }}>{departureTimes[i]}</Text> : null}
            </Cell>
          ))}
        </View>
      )}
      <View style={S.row}>
        <Cell w={W_LABEL} h={h.time}><Text style={S.label}>時間</Text></Cell>
        {cells.map((c, i) => (
          <Cell key={i} w={W_DAY} h={h.time}>
            {c.kind === 'label' ? null
              : c.kind === 'work' && c.timeLines.length > 0
                ? <Lines lines={c.timeLines} w={W_DAY} h={h.time} base={7.8} align="center" />
                : <Text style={{ fontSize: 7.8 }}>{EMPTY_TIME}</Text>}
          </Cell>
        ))}
      </View>
      <View style={S.row}>
        <Cell w={W_LABEL} h={h.content}><Text style={S.label}>{'作業\n内容'}</Text></Cell>
        {cells.map((c, i) => (
          <Cell key={i} w={W_DAY} h={h.content} left>
            {c.kind !== 'empty' && c.contentLines.length > 0 && (
              <Lines lines={c.contentLines} w={W_DAY} h={h.content} base={7.8} />
            )}
          </Cell>
        ))}
      </View>
    </Section>
  );
};

const PairRowsSection = ({ title, nameLabel, qtyLabel, rows }) => (
  <Section title={title} titleSize={8.5} height={H_SUB_ROW * rows.length}>
    {rows.map((cells, r) => (
      <View key={r} style={S.row}>
        <Cell w={W_NAME} h={H_SUB_ROW}><Text style={S.smallLabel}>{nameLabel(r)}</Text></Cell>
        <Cell w={W_QTY} h={H_SUB_ROW}><Text style={S.smallLabel}>{qtyLabel}</Text></Cell>
        {cells.map((c, i) => (
          <React.Fragment key={i}>
            <Cell w={W_MAIN} h={H_SUB_ROW} left>
              {c && <Lines lines={[c.name]} w={W_MAIN} h={H_SUB_ROW} base={7.5} />}
            </Cell>
            <Cell w={W_SUB} h={H_SUB_ROW}>
              {c && <Text style={{ fontSize: 7.5 }}>{String(c.count)}</Text>}
            </Cell>
          </React.Fragment>
        ))}
      </View>
    ))}
  </Section>
);

const WorkerReportPage = ({ model }) => (
  <Page size="A4" orientation="landscape" style={S.page}>
    <View style={S.header}>
      <Text style={S.title}>就 労 日 報（R{model.reiwaYear}）</Text>
      <Text style={S.workerName}>作業者名：{model.workerName}</Text>
    </View>

    <View style={S.table}>
      {/* 日付ヘッダー */}
      <View style={S.row}>
        <CornerCell />
        {model.dayHeaders.map((d, i) => (
          <Cell key={i} w={W_DAY} h={H_HEADER}>
            <Text style={{ fontSize: 12, textAlign: 'center' }}>{d.date}</Text>
            <Text style={{ fontSize: 9.5, textAlign: 'center' }}>{d.dow}</Text>
          </Cell>
        ))}
      </View>

      {/* 現場①②③ */}
      {model.siteRows.map((cells, g) => <SiteSection key={g} g={g} cells={cells} departureTimes={model.departureTimes} />)}

      {/* 協力会社 */}
      <PairRowsSection
        title="協力会社"
        nameLabel={r => `社名${'①②③'[r]}`}
        qtyLabel="人数"
        rows={model.subcontractorRows}
      />

      {/* 使用材料（記入欄のみ） */}
      <PairRowsSection
        title="使用材料"
        nameLabel={() => '材料名'}
        qtyLabel="数量"
        rows={[0, 1, 2].map(() => model.dayHeaders.map(() => null))}
      />

      {/* 作業手当 */}
      <View style={S.row}>
        <Cell w={W_GROUP} h={H_ALLOWANCE}><VerticalText text="作業手当" size={6.8} /></Cell>
        <Cell w={W_NAME} h={H_ALLOWANCE}><Text style={{ fontSize: 7.5, textAlign: 'center', lineHeight: 1.05 }}>{'時\n間\n(H)'}</Text></Cell>
        <Cell w={W_QTY} h={H_ALLOWANCE}><VerticalText text="承認サイン" size={5.4} /></Cell>
        {model.allowance.map((a, i) => (
          <React.Fragment key={i}>
            <Cell w={W_MAIN} h={H_ALLOWANCE} left>
              {a.lines.length > 0 && <Lines lines={a.lines} w={W_MAIN} h={H_ALLOWANCE} base={7} />}
            </Cell>
            <Cell w={W_SUB} h={H_ALLOWANCE}>
              {a.approverName ? <Lines lines={[a.approverName]} w={W_SUB} h={H_ALLOWANCE} base={6.5} align="center" /> : null}
            </Cell>
          </React.Fragment>
        ))}
      </View>

      {/* 備考（日計 実働/人工） */}
      <View style={S.row}>
        <Cell w={W_GROUP} h={H_TOTAL}><VerticalText text="備考" size={10} /></Cell>
        <Cell w={W_LABEL} h={H_TOTAL}><Text style={S.label}>実働/人工</Text></Cell>
        {model.dailyTotals.map((t, i) => (
          <Cell key={i} w={W_DAY} h={H_TOTAL}>
            {t ? <Text style={{ fontSize: 8.5 }}>{t}</Text> : null}
            {/* 休憩変更（日本語の途中にハイフンが付かないよう、改行はこちらで入れる） */}
            {t && model.breakNotes[i]
              ? <Text style={{ fontSize: 7, marginTop: 1, textAlign: 'center' }}>{wrapByWidth(model.breakNotes[i], 7, W_DAY - 3).join('\n')}</Text>
              : null}
          </Cell>
        ))}
      </View>

      {/* 注意書き（表の最終行。縦罫線を表の外枠とそろえる） */}
      <View style={S.footnote}>
        <Text>{REPORT_FOOTNOTE_LINES.join('\n')}</Text>
      </View>
    </View>
  </Page>
);

export const WorkerReportDocument = ({ models, title }) => (
  <Document title={title}>
    {models.map((model, i) => <WorkerReportPage key={i} model={model} />)}
  </Document>
);

/** ダウンロードするファイル名（Excel 出力と同じ付け方） */
export const workerReportPdfFileName = (workersDataList, weekPrefix) => (
  workersDataList.length === 1
    ? `${workersDataList[0].workerName}_就労日報_${weekPrefix}.pdf`
    : `${workersDataList.length}名分_就労日報_${weekPrefix}.pdf`
);

/**
 * iPhone / iPad か。ホーム画面に追加したアプリでは <a download> が効かず、
 * PDF がアプリの画面に入れ替わって開き、戻れなくなることがあるため、共有シートで保存させる
 */
const isIOS = () => typeof navigator !== 'undefined' && (
  /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
);

const canShareFile = (file) => {
  try {
    return typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true;
  } catch {
    return false;
  }
};

/**
 * 就労日報を PDF ファイルとして保存する（印刷画面を通さない）。
 * workersDataList は generateMultipleWorkersReportPDF と同じ形（useWeeklyReportData の戻り値）。
 *
 * iPhone / iPad では共有シート（「"ファイル"に保存」など）を開く。PDF を作っている間に
 * タップの効き目が切れて共有シートを開けないため、confirmShare でもう一度タップしてもらってから開く。
 *
 * @param {object} [options]
 * @param {() => Promise<boolean>} [options.confirmShare] 共有シートを開く前の確認。false で取りやめ
 * @returns {Promise<'downloaded'|'shared'|'cancelled'>}
 */
export const downloadWorkerReportPDF = async (workersDataList, weekPrefix, companyHolidays = [], { confirmShare } = {}) => {
  if (!workersDataList || workersDataList.length === 0) return 'cancelled';
  const models = workersDataList.map(data => buildWorkerReportModel({
    ...data,
    // 作業員ごとに取得した休日（週の範囲）を優先し、無ければ共通の引数を使う
    companyHolidays: data.companyHolidays || companyHolidays,
  }));
  const fileName = workerReportPdfFileName(workersDataList, weekPrefix);
  const title = fileName.replace(/\.pdf$/, '');
  const blob = await pdf(<WorkerReportDocument models={models} title={title} />).toBlob();

  if (isIOS()) {
    const file = new File([blob], fileName, { type: 'application/pdf' });
    if (canShareFile(file)) {
      if (confirmShare && !(await confirmShare())) return 'cancelled';
      try {
        await navigator.share({ files: [file], title });
        return 'shared';
      } catch (e) {
        // 共有シートを閉じただけなら何もしない
        if (e?.name === 'AbortError') return 'cancelled';
        throw e;
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    // ダウンロードが始まるまで待ってから解放する
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  return 'downloaded';
};
