"""仕入先台帳の全件移行: 元のシステムの「仕入先台帳」PDF と「仕入明細表」Excel から
SupplierLedgerEntries に入れる SQL と照合報告を作る（docs/specs/supplier-ledger.md）。

  python scripts/supplier-ledger-migrate.py --ledger-pdf 仕入先台帳_通し.pdf \
      --year-pdf 仕入先台帳_令和5年.pdf [...] \
      --detail-xlsx 仕入明細表_令和4年01月01日～令和4年12月31日.xlsx [...] \
      --out-sql supplier_ledger_import.sql --report supplier_ledger_report.md

- 仕入の行は仕入明細表（名称が切れない・仕入先CD・工事CD・単位・税抜がある）から取る。
  年は各ファイル名の出力期間（令和N年MM月DD日～令和N年MM月DD日、1 年以内）で決まる
- 支払の行（振込・現金・手形・相殺・値引き・その他）と要素・差引残高は台帳 PDF から取る
- 台帳 PDF の行には年がない。--year-pdf（1 年ごとに出した台帳 PDF）の行と通しの台帳の行を
  差引残高ごと突き合わせて年を決める（年ごとの PDF がない年が 1 つだけなら、残りの行はその年）。
  決まらない行は、明細と対応した行の年を手がかりに台帳の順から決める
- PDF の仕入行・値引き行と明細の行を仕入先・月日・税込・数量（・単価・名称）で突き合わせる
- 突き合わなかった行も入れる（明細にない PDF の仕入行は PDF の文字のまま。メモに書く）。報告に一覧を出す
- 出力した行で仕入先ごとに残高を計算し、PDF の差引残高と照らす

DB には触らない。出来た SQL は確認してから `npx supabase db query --linked -f <sql>` などで当てる。
--replace を付けると、同じ source_file の行を消してから入れる（流し直し用）。
要るもの: pdfplumber, openpyxl
"""
import argparse
import collections
import re
import unicodedata
from pathlib import Path

import openpyxl
import pdfplumber

PAYMENT_KINDS = {'振込', '現金', '手形', '相殺', '値引き', 'その他'}
KIND_FIX = {'その': 'その他', '値引': '値引き'}
REIWA_OFFSET = 2018

# PDF の列（x 座標。文字は左端 x0、数値は右端 x1 で振り分ける）
TEXT_COLS = [('date', 0, 65), ('kubun', 65, 88), ('youso', 88, 118), ('koji', 118, 270), ('name', 270, 455), ('spec', 455, 512)]
NUM_COLS = [('qty', 512, 545), ('price', 545, 595), ('incl', 595, 650), ('tax', 650, 705), ('pay', 705, 757), ('bal', 757, 900)]


def nfkc(s):
    return unicodedata.normalize('NFKC', str(s or ''))


def strict_supplier_key(name):
    """仕入先名の厳しめの照合用（NFKC・中点のゆれをそろえ・空白を除く）"""
    s = re.sub(r'[·・･•]', '・', nfkc(name))
    return re.sub(r'\s+', '', s)


def supplier_key(name):
    """仕入先名のゆるい照合用（さらに 株式会社 → (株) などにそろえる）"""
    s = re.sub(r'[·・･•]', '・', nfkc(name))
    for a, b in (('株式会社', '(株)'), ('有限会社', '(有)'), ('合同会社', '(同)'), ('一般社団法人', '(一社)')):
        s = s.replace(a, b)
    return re.sub(r'\s+', '', s)


def to_num(text):
    s = text.replace(',', '').replace('△', '-').replace('▲', '-')
    try:
        return float(s) if '.' in s else int(s)
    except ValueError:
        return None


# ---------------------------------------------------------------- PDF
def parse_ledger_pdf(path):
    """台帳 PDF を行にする。戻り値: (rows, totals, same_name, period)。rows は仕入先ごとの台帳の順。
    period は PDF に印字された出力期間 ((年, 月, 日), (年, 月, 日))。ファイル名ではなく中身から読む
    仕入先の区切りは見出しで見る（ページ番号が 1 に戻った・名前が変わった・※合計※ のあと）。
    住所を落とすと同じ名前になる別の仕入先は、名前に住所（なければ番号）を付けて分ける"""
    rows, totals_by_section = [], {}
    sections = []  # [{'name', 'addr'}]
    section = None
    page_in_section = None
    closed = True  # ※合計※ が出たら、次の見出しから別の仕入先
    period = None
    with pdfplumber.open(path) as pdf:
        for page_no, page in enumerate(pdf.pages, 1):
            lines = {}
            for w in page.extract_words():
                lines.setdefault(round(w['top']), []).append(w)
            merged = []
            for top in sorted(lines):
                if merged and top - merged[-1][0] <= 2:
                    merged[-1][1].extend(lines[top])
                else:
                    merged.append([top, list(lines[top])])
            expect_supplier = False
            for _top, words in merged:
                words.sort(key=lambda w: w['x0'])
                text = ''.join(w['text'] for w in words)
                if '仕入先台帳' in text or '日日付付' in text or '振込先' in text:
                    continue
                if '出力期間' in text:
                    expect_supplier = True
                    if period is None:
                        period = parse_period(text)
                    m_page = re.search(r'ページ(\d+)', text)
                    page_in_section = int(m_page[1]) if m_page else None
                    continue
                if expect_supplier:
                    head = ' '.join(w['text'] for w in words if w['x0'] < 400)
                    name, _, addr = head.partition('〒')  # 住所が続くことがある
                    name, addr = name.strip(), ('〒' + addr.strip()) if addr else ''
                    if not addr:
                        # 〒 のない住所（「有限会社 藤澤塗装 奥州市水沢里鎗22-1」）: 市区町村名と番地を含む語から後ろを住所とする
                        m_addr = re.search(r'\s+(\S*[都道府県市区町村郡]\S*\d\S*(?:\s.*)?)$', name)
                        if m_addr:
                            name, addr = name[:m_addr.start()].strip(), m_addr[1].strip()
                    if closed or section is None or page_in_section == 1 or sections[section]['name'] != name:
                        sections.append({'name': name, 'addr': addr})
                        section = len(sections) - 1
                        closed = False
                    expect_supplier = False
                    continue
                r = {'section': section, 'page': page_no}
                for w in words:
                    for key, lo, hi in TEXT_COLS:
                        if lo <= w['x0'] < hi:
                            r[key] = (r[key] + ' ' + w['text']) if key in r else w['text']
                            break
                    else:
                        for key, lo, hi in NUM_COLS:
                            if lo <= w['x1'] < hi:
                                r[key] = to_num(w['text'])
                                break
                if r.get('name', '').replace(' ', '') == '※合計※':
                    totals_by_section[section] = (r.get('incl') or 0, r.get('tax') or 0, r.get('pay') or 0)
                    closed = True
                    continue
                if not r.get('date'):
                    # 「その他」「値引き」の折り返し（2 行目は「他」「き」だけ）
                    # 前の行は「その」→「その他」に直し済みなので、知らない区分のときだけつなぐ
                    if rows and r.get('kubun') and set(r) <= {'section', 'page', 'kubun'}:
                        prev = rows[-1]
                        if prev.get('kubun') not in PAYMENT_KINDS | {'仕入'}:
                            prev['kubun'] = (prev.get('kubun') or '') + r['kubun']
                    continue
                r['kubun'] = KIND_FIX.get(r.get('kubun'), r.get('kubun'))
                if r.get('youso'):
                    r['youso'] = r['youso'].replace(' ', '')
                m, d = map(int, r['date'].split('/'))
                r['md'] = (m, d)
                rows.append(r)
    # 表示名: 同じ名前の仕入先が複数あれば住所（なければ番号）を付けて分ける
    count = collections.Counter(sec['name'] for sec in sections)
    seen = collections.Counter()
    same_name = []
    for sec in sections:
        if count[sec['name']] > 1:
            seen[sec['name']] += 1
            sec['display'] = f"{sec['name']} {sec['addr']}" if sec['addr'] else f"{sec['name']}（{seen[sec['name']]}）"
            same_name.append(sec['display'])
        else:
            sec['display'] = sec['name']
    # 住所を付けても重なるとき（住所も同じ）は番号で分ける
    disp = collections.Counter(sec['display'] for sec in sections)
    k = collections.Counter()
    for sec in sections:
        if disp[sec['display']] > 1:
            k[sec['display']] += 1
            sec['display'] = f"{sec['display']}（{k[sec['display']]}）"
    for i, r in enumerate(rows):
        r['seq'] = i + 1
        r['supplier'] = sections[r['section']]['display']
    totals = {sections[i]['display']: t for i, t in totals_by_section.items()}
    return rows, totals, same_name, period


# ---------------------------------------------------------------- Excel
def parse_period(name):
    s = nfkc(name)
    m = re.search(r'令和(\d+)年(\d+)月(\d+)日\s*[～〜~\-ー－]\s*令和(\d+)年(\d+)月(\d+)日', s)
    if not m:
        return None
    a = (REIWA_OFFSET + int(m[1]), int(m[2]), int(m[3]))
    b = (REIWA_OFFSET + int(m[4]), int(m[5]), int(m[6]))
    return a, b


def resolve_date(raw, period):
    if raw is None:
        return None
    if hasattr(raw, 'year'):
        return f'{raw.year:04}-{raw.month:02}-{raw.day:02}'
    s = nfkc(raw).strip()
    m = re.match(r'^(\d{1,2})[/\-.](\d{1,2})$', s)
    if not m:
        m2 = re.match(r'^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$', s)
        return f'{int(m2[1]):04}-{int(m2[2]):02}-{int(m2[3]):02}' if m2 else None
    (sy, sm, sd), (ey, em, ed) = period
    month, day = int(m[1]), int(m[2])
    hits = [y for y in range(sy, ey + 1) if (sy, sm, sd) <= (y, month, day) <= (ey, em, ed)]
    return f'{hits[0]:04}-{month:02}-{day:02}' if len(hits) == 1 else None


DETAIL_HEADERS = {
    'date': ['日付'], 'supplier_code': ['仕入先CD'], 'supplier_name': ['仕入先名'], 'project_code': ['工事CD'],
    'project_name': ['工事名'], 'item_name': ['名称'], 'spec': ['仕様'], 'quantity': ['数量'], 'unit': ['単位'],
    'unit_price': ['単価'], 'amount_excl_tax': ['税抜金額'], 'tax_amount': ['消費税'], 'amount_incl_tax': ['税込金額'],
}


def cell_text(v):
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    s = str(v).strip()
    return s or None


def cell_num(v):
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if isinstance(v, (int, float)):
        return int(v) if float(v).is_integer() else v
    return to_num(nfkc(v).replace('¥', '').strip())


def parse_detail_xlsx(path, errors):
    period = parse_period(Path(path).name)
    if not period:
        raise SystemExit(f'{path}: ファイル名から出力期間（令和N年MM月DD日～令和N年MM月DD日）を読めません')
    (sy, sm, sd), (ey, em, ed) = period
    if (ey * 12 + em) - (sy * 12 + sm) > 12:
        raise SystemExit(f'{path}: 出力期間が 1 年を超えています。1 年ごとに出してください')
    ws = openpyxl.load_workbook(path, data_only=True).active
    out, header = [], None
    for row_no, row in enumerate(ws.iter_rows(values_only=True), 1):
        cells = [nfkc(c).replace(' ', '').replace('\u3000', '') if c is not None else '' for c in row]
        if header is None:
            if '日付' in cells and '仕入先名' in cells:
                header = {k: next((i for i, c in enumerate(cells) if c in names), None) for k, names in DETAIL_HEADERS.items()}
            continue
        get = lambda k: row[header[k]] if header[k] is not None and header[k] < len(row) else None  # noqa: E731
        if all(cell_text(v) is None for v in row):
            continue
        name = cell_text(get('supplier_name'))
        date = resolve_date(get('date'), period)
        if not name or not date:
            errors.append(f'{Path(path).name} {row_no} 行目: 仕入先名か日付が読めません（{get("date")!r} {name!r}）')
            continue
        out.append({
            'entry_date': date, 'supplier_code': cell_text(get('supplier_code')), 'supplier_name': name,
            'project_code': cell_text(get('project_code')), 'project_name': cell_text(get('project_name')),
            'item_name': cell_text(get('item_name')), 'spec': cell_text(get('spec')),
            'quantity': cell_num(get('quantity')), 'unit': cell_text(get('unit')), 'unit_price': cell_num(get('unit_price')),
            'amount_excl_tax': cell_num(get('amount_excl_tax')), 'tax_amount': cell_num(get('tax_amount')),
            'amount_incl_tax': cell_num(get('amount_incl_tax')),
            'source_file': Path(path).name, 'source_row': row_no,
        })
    if header is None:
        raise SystemExit(f'{path}: 見出し行（日付・仕入先名）が見つかりません')
    return out


# ---------------------------------------------------------------- 突き合わせ
def name_prefix(s, n=6):
    s = re.sub(r'[〜～~]', '~', nfkc(s))  # NFKC は 〜(U+301C) と ～ をそろえない
    return re.sub(r'\s+', '', s).rstrip('…')[:n]


def match_score(x, p):
    """明細の行 x と PDF の仕入行 p の近さ。月日は一致していること"""
    score = 0
    if p.get('incl') is not None and x['amount_incl_tax'] is not None and p['incl'] == x['amount_incl_tax']:
        score += 4
    elif p.get('incl') is None and x['amount_incl_tax'] is None:
        score += 2  # 金額が空欄の行どうし（名称も合えば対応させる）
    if p.get('qty') is not None and x['quantity'] is not None and p['qty'] == x['quantity']:
        score += 2
    if p.get('price') is not None and x['unit_price'] is not None and p['price'] == x['unit_price']:
        score += 1
    pn = name_prefix(p.get('name'))
    if pn and pn == name_prefix(x['item_name'])[:len(pn)]:
        score += 3
    return score


def match_supplier(details, pdf_rows, pdf_years=None):
    """1 仕入先分。details は日付順、pdf_rows は台帳の順。戻り値: {明細の添字: PDF 行}。
    pdf_years（年ごとの PDF で決まった行の年）があれば、年が同じ行だけを候補にする"""
    pdf_years = pdf_years or {}
    # 値引きは仕入明細表ではマイナスの仕入行として出る
    purchases = [p for p in pdf_rows if p.get('kubun') in ('仕入', '値引き')]
    by_md = collections.defaultdict(list)
    for p in purchases:
        by_md[p['md']].append(p)
    used, result = set(), {}
    for i, x in enumerate(details):
        md = (int(x['entry_date'][5:7]), int(x['entry_date'][8:10]))
        best, best_score = None, 0
        for p in by_md.get(md, []):
            if p['seq'] in used:
                continue
            if p['seq'] in pdf_years and pdf_years[p['seq']] != int(x['entry_date'][:4]):
                continue
            s = match_score(x, p)
            # 同点なら台帳で前にある行（同じ月日が別の年にもあるときは年の手がかりで後で確かめる）
            if s > best_score:
                best, best_score = p, s
        if best is not None and best_score >= 5:
            used.add(best['seq'])
            result[i] = best
    return result


def assign_years(pdf_rows, anchors):
    """台帳の順に年を付ける。anchors: seq → 年（明細と対応した行）。
    手がかりのない区間は前の行から（月日が戻ったら 1 年進める）。最初の手がかりより前は逆向きに。
    戻り値: (years, conflicts)。conflicts は手がかりの年が台帳の順と食い違う行
    （前の行より年が戻る・月日が戻ったのに年が進まない）。明細との対応の取り違えを疑う"""
    years, conflicts = {}, []
    first = next((i for i, r in enumerate(pdf_rows) if r['seq'] in anchors), None)
    if first is None:
        return None, []
    y = anchors[pdf_rows[first]['seq']]
    for i in range(first, len(pdf_rows)):
        r = pdf_rows[i]
        rolled = i > first and r['md'] < pdf_rows[i - 1]['md']
        expected = y + 1 if rolled else y
        if r['seq'] in anchors:
            a = anchors[r['seq']]
            if a < expected:
                conflicts.append(r)
            y = a
        else:
            y = expected
        years[r['seq']] = y
    y = anchors[pdf_rows[first]['seq']]
    for i in range(first - 1, -1, -1):
        if pdf_rows[i]['md'] > pdf_rows[i + 1]['md']:
            y -= 1
        years[pdf_rows[i]['seq']] = y
    return years, conflicts


def pdf_row_key(r):
    return (supplier_key(r['supplier']), r['md'], r.get('kubun'), r.get('incl'), r.get('pay'), r.get('bal'))


def year_pdf_anchors(full_rows, full_period, year_pdfs):
    """1 年ごとに出した台帳 PDF の行を通しの台帳 PDF の行と突き合わせ、行ごとの年を決める。
    差引残高は通しで続いているので、仕入先・月日・区分・税込・支払・差引残高で 1 対 1 に対応する。
    年ごとの PDF がない年が 1 つだけなら、対応しなかった行はその年とする。
    戻り値: (seq → 年, 報告の行のリスト)"""
    pool = collections.defaultdict(list)
    for r in full_rows:
        pool[pdf_row_key(r)].append(r)
    years, notes, covered = {}, [], set()
    for path in year_pdfs:
        rows, _totals, _same, period = parse_ledger_pdf(path)
        if not period or period[0][0] != period[1][0]:
            raise SystemExit(f'{path}: 出力期間が 1 年の中に収まっていません（{period}）')
        y = period[0][0]
        covered.add(y)
        miss = 0
        for r in rows:
            c = pool.get(pdf_row_key(r))
            if c:
                years[c.pop(0)['seq']] = y
            else:
                miss += 1
        notes.append(f'{Path(path).name}: 出力期間 {y} 年・{len(rows):,} 行のうち通しの台帳と対応 {len(rows) - miss:,} 行'
                     + (f'（対応しない {miss} 行）' if miss else ''))
    if full_period and covered:
        rest = [y for y in range(full_period[0][0], full_period[1][0] + 1) if y not in covered]
        left = [r for r in full_rows if r['seq'] not in years]
        if len(rest) == 1:
            for r in left:
                years[r['seq']] = rest[0]
            notes.append(f'年ごとの PDF がない {rest[0]} 年: 残りの {len(left):,} 行をこの年とした')
        elif left:
            notes.append(f'年ごとの PDF がない年が {rest} あるため、{len(left):,} 行は台帳の順から年を推定')
    return years, notes


def naive_years(pdf_rows, start_year):
    years, y = {}, start_year
    for i, r in enumerate(pdf_rows):
        if i > 0 and r['md'] < pdf_rows[i - 1]['md']:
            y += 1
        years[r['seq']] = y
    return years


def split_shifted(r):
    """工事名が長くて「…」の後ろに名称がはみ出した行を直す（明細にない PDF の行だけに使う）"""
    koji, name, spec = r.get('koji'), r.get('name'), r.get('spec')
    if koji and '…' in koji and not koji.endswith('…'):
        head, tail = koji.split('…', 1)
        spec = ' '.join(x for x in (name, spec) if x) or None
        return head + '…', tail.strip(), spec
    return koji, name, spec


# ---------------------------------------------------------------- SQL
COLUMNS = ['entry_date', 'entry_type', 'cost_element', 'supplier_code', 'supplier_name', 'project_code', 'project_name',
           'item_name', 'spec', 'quantity', 'unit', 'unit_price', 'amount_excl_tax', 'tax_amount', 'amount_incl_tax',
           'payment_amount', 'source_balance', 'note', 'sort_order', 'source_file', 'source_row']


def sql_value(v):
    if v is None:
        return 'NULL'
    if isinstance(v, bool):
        return 'TRUE' if v else 'FALSE'
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("'", "''") + "'"


def write_sql(entries, path, replace_files):
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write('-- 仕入先台帳の全件移行（scripts/supplier-ledger-migrate.py が作成）\n')
        f.write(f'-- {len(entries)} 行\nBEGIN;\n')
        if replace_files:
            files = ', '.join(sql_value(x) for x in sorted(replace_files))
            f.write(f'DELETE FROM public."SupplierLedgerEntries" WHERE source_file IN ({files});\n')
        for i in range(0, len(entries), 500):
            f.write(f'INSERT INTO public."SupplierLedgerEntries" ({", ".join(COLUMNS)}) VALUES\n')
            f.write(',\n'.join('(' + ', '.join(sql_value(e.get(c)) for c in COLUMNS) + ')' for e in entries[i:i + 500]))
            f.write(';\n')
        f.write('COMMIT;\n')


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--ledger-pdf', required=True)
    ap.add_argument('--detail-xlsx', nargs='*', default=[])
    ap.add_argument('--year-pdf', nargs='*', default=[],
                    help='1 年ごとに出した仕入先台帳 PDF（行の年を推定なしで決める。出力期間は PDF の印字から読む）')
    ap.add_argument('--out-sql', required=True)
    ap.add_argument('--report', required=True)
    ap.add_argument('--start-year', type=int, default=2022, help='明細と対応しない仕入先の最初の年（台帳の出力期間の開始年）')
    ap.add_argument('--replace', action='store_true', help='同じ source_file の行を消してから入れる')
    args = ap.parse_args()

    report = []
    errors = []
    pdf_name = Path(args.ledger_pdf).name
    pdf_rows, totals, same_name, full_period = parse_ledger_pdf(args.ledger_pdf)
    pdf_years, year_notes = year_pdf_anchors(pdf_rows, full_period, args.year_pdf) if args.year_pdf else ({}, [])

    # PDF の読み取りの確かめ: 残高のつながりと ※合計※
    by_supplier = collections.OrderedDict()
    for r in pdf_rows:
        by_supplier.setdefault(r['supplier'], []).append(r)
    chain_bad, total_bad = [], []
    for s, rs in by_supplier.items():
        bal, sums = 0, [0, 0, 0]
        for r in rs:
            bal += (r.get('incl') or 0) - (r.get('pay') or 0)
            if r.get('bal') is not None and r['bal'] != bal:
                chain_bad.append(f'{s} p.{r["page"]} {r["date"]} 計算 {bal:,} / PDF {r["bal"]:,}')
                bal = r['bal']
            sums[0] += r.get('incl') or 0
            sums[1] += r.get('tax') or 0
            sums[2] += r.get('pay') or 0
        if s in totals and tuple(sums) != totals[s]:
            total_bad.append(f'{s}: 行の合計 {sums} / ※合計※ {totals[s]}')
        if s not in totals:
            total_bad.append(f'{s}: ※合計※ の行がありません')
    kinds = collections.Counter(r.get('kubun') for r in pdf_rows)

    details = []
    for x in args.detail_xlsx:
        details.extend(parse_detail_xlsx(x, errors))
    # 明細の仕入先 → 台帳 PDF の仕入先。厳しめの照合で 1 社に決まればそれ、だめならゆるい照合で 1 社に決まればそれ。
    # （「ケーエムマテリアル㈱」と「ｹｰｴﾑﾏﾃﾘｱﾙ 株式会社」のように、ゆるく照らすと同じになる別の仕入先がある）
    by_strict, by_loose = collections.defaultdict(list), collections.defaultdict(list)
    for sname in by_supplier:
        by_strict[strict_supplier_key(sname)].append(sname)
        by_loose[supplier_key(sname)].append(sname)
    supplier_map, ambiguous_suppliers = {}, []
    for xname in {x['supplier_name'] for x in details}:
        cands = by_strict.get(strict_supplier_key(xname)) or by_loose.get(supplier_key(xname)) or []
        if len(cands) == 1:
            supplier_map[xname] = cands[0]
        elif len(cands) > 1:
            ambiguous_suppliers.append(f'{xname} → 候補 {" / ".join(cands)}')
    details_by_supplier = collections.defaultdict(list)
    entries = []
    unmatched_details, pdf_only, no_anchor, year_conflicts = [], [], [], []
    for x in details:
        if x['supplier_name'] in supplier_map:
            details_by_supplier[supplier_map[x['supplier_name']]].append(x)
        else:
            unmatched_details.append(x)
    for v in details_by_supplier.values():
        v.sort(key=lambda x: (x['entry_date'], x['source_file'], x['source_row']))

    for supplier, rs in by_supplier.items():
        xs = details_by_supplier.get(supplier, [])
        matched = match_supplier(xs, rs, pdf_years)
        excel_anchors = {p['seq']: int(xs[i]['entry_date'][:4]) for i, p in matched.items()}
        # 年ごとの PDF で決まった年を優先する。明細と対応させた行の年がそれと違えば取り違えとして報告する
        anchors = {r['seq']: pdf_years[r['seq']] for r in rs if r['seq'] in pdf_years}
        for seq, y in excel_anchors.items():
            if seq in anchors and anchors[seq] != y:
                r = next(x for x in rs if x['seq'] == seq)
                year_conflicts.append(f'{supplier} p.{r["page"]} {r["date"]} {r.get("name") or ""}: 年ごとのPDFでは {anchors[seq]} 年・明細では {y} 年')
            anchors.setdefault(seq, y)
        years, conflicts = assign_years(rs, anchors)
        if years is None:
            years = naive_years(rs, args.start_year)
            no_anchor.append(supplier)
        # 月日・金額が同じ行が別の年にもあると、明細と別の年の行を対応させうる。台帳の順と年が食い違う対応を報告する
        year_conflicts.extend(
            f'{supplier} p.{r["page"]} {r["date"]} {r.get("name") or ""}: 明細の年 {anchors[r["seq"]]}' for r in conflicts)
        code = next((x['supplier_code'] for x in xs if x['supplier_code']), None)
        matched_by_seq = {p['seq']: xs[i] for i, p in matched.items()}
        for r in rs:
            y = years[r['seq']]
            base = {
                'supplier_name': supplier, 'supplier_code': code, 'cost_element': r.get('youso'),
                'source_balance': r.get('bal'), 'sort_order': r['seq'],
            }
            x = matched_by_seq.get(r['seq'])
            if x is not None:
                e = dict(x)
                e.update(base)
                e['entry_type'] = '値引き' if r.get('kubun') == '値引き' else '仕入'
                e['payment_amount'] = r.get('pay')
                e['note'] = None
                entries.append(e)
                continue
            koji, name, spec = split_shifted(r)
            e = dict(base)
            e.update({
                'entry_date': f'{y:04}-{r["md"][0]:02}-{r["md"][1]:02}',
                'entry_type': r.get('kubun') if r.get('kubun') in PAYMENT_KINDS | {'仕入'} else 'その他',
                'project_code': None, 'project_name': koji, 'item_name': name, 'spec': spec,
                'quantity': r.get('qty'), 'unit': None, 'unit_price': r.get('price'),
                'amount_excl_tax': None, 'tax_amount': r.get('tax'), 'amount_incl_tax': r.get('incl'),
                'payment_amount': r.get('pay'), 'source_file': pdf_name, 'source_row': r['page'],
                'note': None,
            })
            if r.get('kubun') == '仕入':
                e['note'] = '仕入明細表に見つからない行（台帳PDFの文字のまま。名称が「…」で切れていることがある）'
                pdf_only.append(e)
            elif r.get('kubun') not in PAYMENT_KINDS:
                e['note'] = f'台帳PDFの区分「{r.get("kubun")}」'
            entries.append(e)
        matched_ids = {id(xs[i]) for i in matched}
        for x in xs:
            if id(x) not in matched_ids:
                e = dict(x)
                e.update({'supplier_name': supplier, 'supplier_code': x['supplier_code'] or code, 'entry_type': '仕入',
                          'cost_element': None, 'payment_amount': None, 'source_balance': None,
                          'sort_order': 0, 'note': '仕入先台帳PDFに見つからない行'})
                unmatched_details.append(e)
                entries.append(e)
    for x in unmatched_details:
        if 'entry_type' not in x:  # PDF に仕入先ごとない明細
            e = dict(x)
            e.update({'entry_type': '仕入', 'cost_element': None, 'payment_amount': None, 'source_balance': None,
                      'sort_order': 0, 'note': '仕入先台帳PDFに仕入先が見つからない行'})
            entries.append(e)

    # 出力した行で残高を計算し、PDF の差引残高と照らす（画面と同じ並び: 仕入先 → 日付 → sort_order）
    entries.sort(key=lambda e: (e['supplier_name'], e['entry_date'], e['sort_order']))
    bal_bad = collections.Counter()
    bal_first = {}
    cur, bal = None, 0
    for e in entries:
        if e['supplier_name'] != cur:
            cur, bal = e['supplier_name'], 0
        bal += (e.get('amount_incl_tax') or 0) - (e.get('payment_amount') or 0)
        if e.get('source_balance') is not None and e['source_balance'] != bal:
            bal_bad[cur] += 1
            bal_first.setdefault(cur, f'{e["entry_date"]} {e.get("item_name") or e["entry_type"]}: 計算 {bal:,} / PDF {e["source_balance"]:,}')

    replace_files = {e['source_file'] for e in entries} if args.replace else None
    write_sql(entries, args.out_sql, replace_files)

    n_purchase_pdf = kinds.get('仕入', 0)
    report += [
        '# 仕入先台帳 移行の照合報告', '',
        f'- 台帳 PDF: {pdf_name}（{len(by_supplier)} 社・{len(pdf_rows):,} 行）',
        f'- 区分: ' + ' / '.join(f'{k} {v:,}' for k, v in kinds.most_common()),
        f'- 仕入明細表: {len(args.detail_xlsx)} ファイル・{len(details):,} 行',
        f'- 年ごとの台帳 PDF: {len(args.year_pdf)} ファイル', *[f'  - {x}' for x in year_notes],
        f'- 出力した行: {len(entries):,} 行 → {args.out_sql}', '',
        '## PDF の読み取り', '',
        f'- 残高のつながりが切れた行: {len(chain_bad)}', *[f'  - {x}' for x in chain_bad[:50]],
        f'- ※合計※ と合わない仕入先: {len(total_bad)}', *[f'  - {x}' for x in total_bad[:50]], '',
        '## 突き合わせ', '',
        f'- PDF の仕入行 {n_purchase_pdf:,} 行のうち、明細と対応: {n_purchase_pdf - len(pdf_only):,} / 明細にない: {len(pdf_only):,}',
        f'- 明細の行で PDF にないもの: {len(unmatched_details):,}',
        f'- 明細と対応する行がなく、年を {args.start_year} 年から推定した仕入先: {len(no_anchor)}',
        *[f'  - {x}' for x in no_anchor],
        f'- 明細と対応させた行の年が台帳の順と食い違う行（取り違えの疑い。年と支払の行の年を確かめる）: {len(year_conflicts)}',
        *[f'  - {x}' for x in year_conflicts[:100]],
        f'- 明細の仕入先名で、台帳 PDF の仕入先が 1 社に決まらないもの（取り込みはするが対応させていない）: {len(ambiguous_suppliers)}',
        *[f'  - {x}' for x in ambiguous_suppliers],
        f'- 住所を落とすと同じ名前になる仕入先（住所・番号を付けて分けた。明細の行はこれらに対応させていない）: {len(same_name)}',
        *[f'  - {x}' for x in same_name], '',
        '## 残高の照合（出力した行で計算 → PDF の差引残高）', '',
        f'- 合わない行がある仕入先: {len(bal_bad)}',
        *[f'  - {s}: {n} 行（最初: {bal_first[s]}）' for s, n in bal_bad.most_common()], '',
        '## 明細にない PDF の仕入行（先頭 100 件）', '',
        *[f'- {e["supplier_name"]} {e["entry_date"]} {e.get("item_name") or ""} 税込 {e.get("amount_incl_tax")}' for e in pdf_only[:100]], '',
        '## PDF にない明細の行（先頭 100 件）', '',
        *[f'- {e["supplier_name"]} {e["entry_date"]} {e.get("item_name") or ""} 税込 {e.get("amount_incl_tax")}（{e["source_file"]} {e["source_row"]} 行目）' for e in unmatched_details[:100]], '',
        '## 読めなかった明細の行', '', *[f'- {x}' for x in errors[:100]], '',
    ]
    Path(args.report).write_text('\n'.join(report), encoding='utf-8')
    print('\n'.join(report[:30]))


if __name__ == '__main__':
    main()
