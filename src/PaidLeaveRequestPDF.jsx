// src/PaidLeaveRequestPDF.jsx
// 年次有給休暇取得申請書（docs/specs/paid-leave.md §13）。紙の様式をそのまま印字する（@react-pdf/renderer）。
// 中身は src/utils/paidLeaveFormUtils.js の buildLeaveForm で作る。1 枚 = 1 ページ。

import React from 'react';
import { Document, Page, Text, View, StyleSheet, Font, pdf } from '@react-pdf/renderer';
import { LEAVE_FORM_LINE, formDateParts, formTimeParts } from './utils/paidLeaveFormUtils';

const fontBase = typeof window !== 'undefined' ? `${window.location.origin}/fonts` : '/fonts';

Font.register({
  family: 'NotoSansJP',
  fonts: [
    { src: `${fontBase}/NotoSansJP-Regular.ttf`, fontWeight: 'normal' },
    { src: `${fontBase}/NotoSansJP-Bold.ttf`, fontWeight: 'bold' },
  ],
});
Font.registerHyphenationCallback((word) => [word]);

// 印鑑の朱色
const STAMP_RED = '#d22d2d';

const S = StyleSheet.create({
  page: { fontFamily: 'NotoSansJP', fontSize: 10.5, paddingTop: 64, paddingBottom: 48, paddingHorizontal: 72, color: '#111' },
  pendingMark: { position: 'absolute', top: 28, right: 40, fontSize: 9, color: '#b45309', borderWidth: 1, borderColor: '#b45309', paddingHorizontal: 6, paddingVertical: 2 },
  title: { fontSize: 21, textAlign: 'center', letterSpacing: 1, marginBottom: 44 },
  rightBlock: { alignSelf: 'flex-end', width: 190 },
  dateRow: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'flex-end', marginBottom: 26 },
  late: { fontSize: 8.5, marginLeft: 4 },
  labelRow: { flexDirection: 'row', marginBottom: 6 },
  label: { width: 36 },
  value: { flex: 1 },
  proxy: { fontSize: 8.5, marginLeft: 36, marginTop: -2 },
  lead: { textAlign: 'center', marginTop: 44, marginBottom: 52 },
  heading: { marginBottom: 6 },
  lineRow: { flexDirection: 'row', alignItems: 'flex-end', marginLeft: 14, height: 20 },
  num: { width: 52 },
  slot: { textAlign: 'center' },
  note: { fontSize: 8.5, marginLeft: 66, marginTop: 1, marginBottom: 2, color: '#333' },
  reasonBox: { marginLeft: 30, marginTop: 4, marginBottom: 28 },
  reasonLine: { borderBottomWidth: 0.8, borderBottomColor: '#111', height: 22, justifyContent: 'flex-end', paddingBottom: 2, paddingLeft: 4 },
  table: { alignSelf: 'flex-end', flexDirection: 'row', borderWidth: 0.8, borderColor: '#111', marginBottom: 20 },
  col: { width: 84 },
  colBorder: { borderLeftWidth: 0.8, borderLeftColor: '#111' },
  cellHead: { height: 26, borderBottomWidth: 0.8, borderBottomColor: '#111', justifyContent: 'center' },
  cellHeadText: { textAlign: 'center', letterSpacing: 4 },
  cellBody: { height: 58, justifyContent: 'center', alignItems: 'center' },
  stampWrap: { alignItems: 'center' },
  stampProxy: { fontSize: 6.5, color: STAMP_RED, marginBottom: 1 },
  stamp: { width: 38, height: 38, borderRadius: 19, borderWidth: 1.3, borderColor: STAMP_RED, alignItems: 'center', justifyContent: 'center' },
  stampChar: { color: STAMP_RED, fontWeight: 'bold', textAlign: 'center' },
  conditions: { fontSize: 10, lineHeight: 1.7 },
});

/** 印鑑の字の大きさ（字数が多いほど小さくして丸に収める） */
const STAMP_FONT = { 1: 15, 2: 12.5, 3: 9.5, 4: 7.5 };
/** 字の行の下側の余白の分だけ字が下に寄るので、字数ごとに上げる量（pt。PDF にして測った値） */
const STAMP_LIFT = { 1: 3.8, 2: 3.2, 3: 2.4, 4: 1.6 };

/**
 * 印鑑風の承認（朱色の丸に姓を縦に。日付は入れない）。代理承認は丸の上に「代理」と添える。
 * @param {{ stamp: { name: string, proxy: boolean } }} props
 */
const Stamp = ({ stamp }) => {
  const chars = [...stamp.name];
  const size = STAMP_FONT[chars.length] || STAMP_FONT[4];
  const lift = STAMP_LIFT[chars.length] || STAMP_LIFT[4];
  return (
    <View style={S.stampWrap}>
      {stamp.proxy && <Text style={S.stampProxy}>代理</Text>}
      <View style={S.stamp}>
        <View style={{ position: 'relative', top: -lift }}>
          {chars.map((c, i) => <Text key={i} style={[S.stampChar, { fontSize: size, lineHeight: 1.05 }]}>{c}</Text>)}
        </View>
      </View>
    </View>
  );
};

/** 様式の空欄。値があれば印字し、無ければ幅だけ空ける */
const Slot = ({ value, width }) => <Text style={[S.slot, { width }]}>{value || ' '}</Text>;

/** 「2026 年 12 月 24 日（ 木 曜日）」 */
const DateSlots = ({ date }) => {
  const p = formDateParts(date);
  return (
    <>
      <Slot value={p.y} width={40} /><Text>年</Text>
      <Slot value={p.m} width={26} /><Text>月</Text>
      <Slot value={p.d} width={26} /><Text>日（</Text>
      <Slot value={p.dow} width={16} /><Text>曜日）</Text>
    </>
  );
};

const TimeSlots = ({ start, end }) => {
  const s = formTimeParts(start);
  const e = formTimeParts(end);
  return (
    <>
      <Slot value={s.h} width={20} /><Text>時</Text>
      <Slot value={s.mi} width={24} /><Text>分から</Text>
      <Slot value={e.h} width={20} /><Text>時</Text>
      <Slot value={e.mi} width={24} /><Text>分まで</Text>
    </>
  );
};

/** 理由を 4 行の罫線に収める（1 行あたりの字数で区切る） */
const REASON_LINES = 4;
const REASON_CHARS_PER_LINE = 38;
const reasonLines = (reason) => {
  const chars = [...(reason || '').replace(/\s+/g, ' ')];
  const lines = [];
  for (let i = 0; i < REASON_LINES; i += 1) {
    const isLast = i === REASON_LINES - 1;
    const chunk = chars.slice(i * REASON_CHARS_PER_LINE, isLast ? undefined : (i + 1) * REASON_CHARS_PER_LINE);
    lines.push(isLast && chunk.length > REASON_CHARS_PER_LINE ? `${chunk.slice(0, REASON_CHARS_PER_LINE - 1).join('')}…` : chunk.join(''));
  }
  return lines;
};

const formatPrinted = (date) => {
  const p = formDateParts(date);
  return `${p.y}年${p.m}月${p.d}日`;
};

const LeaveFormPage = ({ form }) => {
  const { line } = form;
  const applied = formDateParts(form.appliedOn);
  // 承認欄は左から「見出しの空いた枠」「2 段目」「1 段目」
  const columns = [{ title: '', stamp: null }, form.approvals[1] || { title: '部長', stamp: null }, form.approvals[0] || { title: '課長', stamp: null }];
  return (
    <Page size="A4" style={S.page}>
      {form.pending && <Text style={S.pendingMark}>承認待ち（{formatPrinted(form.printedOn)} 印刷）</Text>}
      <Text style={S.title}>年次有給休暇取得申請書</Text>

      <View style={S.dateRow}>
        <Slot value={applied.y} width={40} /><Text>年</Text>
        <Slot value={applied.m} width={26} /><Text>月</Text>
        <Slot value={applied.d} width={26} /><Text>日</Text>
        {form.late && <Text style={S.late}>（事後）</Text>}
      </View>
      <View style={S.rightBlock}>
        <View style={S.labelRow}><Text style={S.label}>所属：</Text><Text style={S.value}>{form.departmentPath}</Text></View>
        <View style={S.labelRow}><Text style={S.label}>氏名：</Text><Text style={S.value}>{form.workerName}</Text></View>
        {form.proxyName && <Text style={S.proxy}>（代理入力：{form.proxyName}）</Text>}
      </View>

      <Text style={S.lead}>下記のとおり年次有給休暇を取得しますのでお届けします。</Text>

      <Text style={S.heading}>１．取得日（時間）</Text>
      <View style={S.lineRow}>
        <Text style={S.num}>①</Text>
        <DateSlots date={line.type === LEAVE_FORM_LINE.SINGLE ? line.date : null} />
      </View>
      <View style={S.lineRow}>
        <Text style={S.num}>②</Text>
        <DateSlots date={line.type === LEAVE_FORM_LINE.RANGE ? line.date : null} />
        <Text>から</Text>
        <DateSlots date={line.type === LEAVE_FORM_LINE.RANGE ? line.to : null} />
      </View>
      {line.type === LEAVE_FORM_LINE.RANGE && form.note ? <Text style={S.note}>（{form.note}）</Text> : null}
      <View style={S.lineRow}>
        <Text style={S.num}>③</Text>
        <DateSlots date={line.type === LEAVE_FORM_LINE.TIME ? line.date : null} />
        <TimeSlots start={line.type === LEAVE_FORM_LINE.TIME ? line.startTime : null} end={line.type === LEAVE_FORM_LINE.TIME ? line.endTime : null} />
      </View>

      <Text style={[S.heading, { marginTop: 22 }]}>２．理由</Text>
      <View style={S.reasonBox}>
        {reasonLines(form.reason).map((text, i) => (
          <View key={i} style={S.reasonLine}><Text>{text || ' '}</Text></View>
        ))}
      </View>

      <View style={S.table}>
        {columns.map((c, i) => (
          <View key={i} style={i > 0 ? [S.col, S.colBorder] : S.col}>
            <View style={S.cellHead}><Text style={S.cellHeadText}>{c.title || ' '}</Text></View>
            <View style={S.cellBody}>{c.stamp?.name ? <Stamp stamp={c.stamp} /> : <Text> </Text>}</View>
          </View>
        ))}
      </View>

      <View style={S.conditions}>
        <Text>※有給休暇取得の条件</Text>
        <Text>１．特別な理由が無い限り、基本的に有給休暇取得は、２週間前までに申請すること。</Text>
        <Text>２．申請前に上長への確認・相談を行った上で申請すること。</Text>
      </View>
    </Page>
  );
};

export const PaidLeaveRequestDocument = ({ forms }) => (
  <Document title="年次有給休暇取得申請書">
    {forms.map(form => <LeaveFormPage key={form.key} form={form} />)}
  </Document>
);

/**
 * 申請書の PDF を新しいタブで開く。
 * @param {Array} forms buildLeaveForm の戻り値（1 枚ずつ）
 * @param {Window|null} presetWindow 呼び出し側が先に開いた窓（openPdfPreviewWindow）
 */
export const downloadPaidLeaveRequestPDF = async (forms, presetWindow) => {
  const previewWindow = presetWindow ?? window.open('', '_blank');
  const blob = await pdf(<PaidLeaveRequestDocument forms={forms} />).toBlob();
  const url = URL.createObjectURL(blob);
  if (previewWindow && !previewWindow.closed) {
    previewWindow.location.href = url;
  } else {
    const a = document.createElement('a');
    a.href = url;
    a.download = '年次有給休暇取得申請書.pdf';
    a.click();
  }
};

export default PaidLeaveRequestDocument;
