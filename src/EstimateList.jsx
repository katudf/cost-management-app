// src/EstimateList.jsx
// 見積書一覧画面

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Plus, FileText, Copy, Trash2, Edit, Download, ChevronDown, ChevronRight, RotateCcw, X, Upload, Loader2, Settings } from 'lucide-react';
import {
  fetchEstimates,
  deleteEstimate,
  duplicateEstimate,
  fetchEstimateById,
  formatCurrency,
  fetchSystemSettings,
  fetchDeletedEstimates,
  restoreEstimate,
  ESTIMATE_TRASH_RETENTION_DAYS,
  createEstimate,
  createCustomer,
  getNextEstimateSeq,
  fetchCustomers,
  findAvailableBranchNumber,
  buildSaveItemsPayload,
  saveEstimateItemsV2,
  calcTopSheetTotals,
} from './supabaseEstimates';
import { buildPdfEstimateFromSaved } from './estimate-editor/savedEstimatePdfData';
import { useToast } from './components/Toast';
import { ESTIMATE_STATUS, ESTIMATE_STATUS_LABEL } from './utils/constants';
import CustomerResolveModal from './components/estimate/CustomerResolveModal';
import FixedFeeSettingsTab from './components/estimate/FixedFeeSettingsTab';
import { useConfirmLeave } from './hooks/useUnsavedGuard';
import { loadChunk } from './utils/chunkLoad';
import {
  buildImportItems,
  buildImportEstimateHeader,
  buildEstimatePrefix,
  createEstimateWithRetry,
} from './utils/projectExcelImport';

// ステータス表示設定（ラベルは constants の定数を参照）
const STATUS_CONFIG = {
  [ESTIMATE_STATUS.DRAFT]:     { label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.DRAFT],     className: 'bg-slate-100 text-slate-600' },
  [ESTIMATE_STATUS.PENDING]:   { label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.PENDING],   className: 'bg-yellow-100 text-yellow-700' },
  [ESTIMATE_STATUS.APPROVED]:  { label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.APPROVED],  className: 'bg-green-100 text-green-700' },
  [ESTIMATE_STATUS.RETURNED]:  { label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.RETURNED],  className: 'bg-red-100 text-red-600' },
  [ESTIMATE_STATUS.SUBMITTED]: { label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.SUBMITTED], className: 'bg-blue-100 text-blue-700' },
  [ESTIMATE_STATUS.ORDERED]:   { label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.ORDERED],   className: 'bg-emerald-100 text-emerald-700' },
  [ESTIMATE_STATUS.LOST]:      { label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.LOST],      className: 'bg-rose-100 text-rose-700' },
};

const StatusBadge = ({ status }) => {
  const cfg = STATUS_CONFIG[status] || STATUS_CONFIG[ESTIMATE_STATUS.DRAFT];
  return (
    <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${cfg.className}`}>
      {cfg.label}
    </span>
  );
};

// ============================================================
// 見積有効期限バッジ
// ------------------------------------------------------------
// valid_until が今日より前なら「期限切れ」、7日以内なら「期限間近」を表示。
// 承認済み・返却済み・受注の見積は期限管理の対象外として非表示にする。
// ============================================================
const EXPIRY_SOON_THRESHOLD_DAYS = 7;

const getExpiryInfo = (validUntil) => {
  if (!validUntil) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(validUntil);
  target.setHours(0, 0, 0, 0);
  const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return 'expired';
  if (diffDays <= EXPIRY_SOON_THRESHOLD_DAYS) return 'soon';
  return null;
};

const ExpiryBadge = ({ validUntil, status }) => {
  if ([ESTIMATE_STATUS.APPROVED, ESTIMATE_STATUS.RETURNED, ESTIMATE_STATUS.ORDERED].includes(status)) return null;
  const info = getExpiryInfo(validUntil);
  if (!info) return null;

  if (info === 'expired') {
    return (
      <span className="ml-1.5 px-2 py-0.5 rounded-full text-xs font-bold bg-red-100 text-red-600">
        期限切れ
      </span>
    );
  }
  return (
    <span className="ml-1.5 px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-700">
      期限間近
    </span>
  );
};

// ============================================================
// 見積番号グルーピング
// ------------------------------------------------------------
// estimate_number は `{発行日8桁prefix}-{連番seq}-{枝番branch}` の形式
// （例: 260714-0001-001）。prefix-seq が同じものを同一グループとして
// まとめ、枝番が最小のものを親、それ以外を子（ツリーの折りたたみ対象）とする。
// ============================================================
const getEstimateGroupKey = (estimateNumber) => {
  if (!estimateNumber) return null;
  const parts = estimateNumber.split('-');
  if (parts.length < 3) return null;
  return `${parts[0]}-${parts[1]}`;
};

const buildEstimateGroups = (list) => {
  const groups = new Map();
  const singles = [];

  list.forEach(estimate => {
    const key = getEstimateGroupKey(estimate.estimate_number);
    if (!key) {
      singles.push(estimate);
      return;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(estimate);
  });

  const groupNodes = [];
  groups.forEach((members, key) => {
    if (members.length === 1) {
      singles.push(members[0]);
      return;
    }
    const sorted = [...members].sort((a, b) =>
      (a.estimate_number || '').localeCompare(b.estimate_number || '')
    );
    groupNodes.push({
      key,
      parent: sorted[0],
      children: sorted.slice(1),
      // グループ内の最新作成日時をソートキーに使う（一覧の並びは作成日降順のため）
      latestCreatedAt: sorted.reduce(
        (max, e) => (e.created_at > max ? e.created_at : max),
        sorted[0].created_at
      ),
    });
  });

  // 単独行とグループ行を作成日時降順でマージ
  const merged = [
    ...singles.map(e => ({ type: 'single', estimate: e, sortKey: e.created_at })),
    ...groupNodes.map(g => ({ type: 'group', ...g, sortKey: g.latestCreatedAt })),
  ];
  merged.sort((a, b) => (b.sortKey || '').localeCompare(a.sortKey || ''));
  return merged;
};

// ============================================================
// メインコンポーネント
// ============================================================
const EstimateList = ({ onEdit }) => {
  const { showToast } = useToast();
  const [estimates, setEstimates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchText, setSearchText] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null); // 削除確認対象のID
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  const [showTrash, setShowTrash] = useState(false);
  const [deletedEstimates, setDeletedEstimates] = useState([]);
  const [loadingTrash, setLoadingTrash] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pendingImport, setPendingImport] = useState(null); // 顧客未確定のExcel取込データ
  const confirmLeave = useConfirmLeave();
  const [view, setView] = useState('list'); // 'list' = 見積書一覧 / 'settings' = 設定（法定福利費・安全費）
  const fileInputRef = useRef(null);

  const toggleGroup = (key) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // 一覧取得
  const loadEstimates = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await fetchEstimates();
      setEstimates(data);
    } catch (e) {
      setError('見積書の読み込みに失敗しました: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadEstimates(); }, [loadEstimates]);

  // フィルタリング
  const filtered = estimates.filter(e => {
    const matchStatus = statusFilter === 'all' || e.status === statusFilter;
    const q = searchText.toLowerCase();
    const matchSearch = !q
      || e.estimate_number?.toLowerCase().includes(q)
      || e.title?.toLowerCase().includes(q)
      || e.customer?.name?.toLowerCase().includes(q);
    return matchStatus && matchSearch;
  });

  // 枝番付き見積をグループ化してツリー構造に変換
  const treeRows = useMemo(() => buildEstimateGroups(filtered), [filtered]);

  // 検索中は該当グループを自動展開して結果が隠れないようにする
  const isSearching = searchText.trim().length > 0;
  const isGroupExpanded = (key) => isSearching || expandedGroups.has(key);

  // 削除
  const handleDelete = async (id) => {
    try {
      await deleteEstimate(id);
      setEstimates(prev => prev.filter(e => e.id !== id));
      setConfirmDelete(null);
    } catch (e) {
      showToast('削除に失敗しました: ' + e.message, 'error');
    }
  };

  // ゴミ箱（削除済み一覧）を開く
  const handleOpenTrash = async () => {
    setShowTrash(true);
    setLoadingTrash(true);
    try {
      const data = await fetchDeletedEstimates();
      setDeletedEstimates(data);
    } catch (e) {
      showToast('削除済み見積書の読み込みに失敗しました: ' + e.message, 'error');
    } finally {
      setLoadingTrash(false);
    }
  };

  // 復元
  const handleRestore = async (id) => {
    try {
      await restoreEstimate(id);
      setDeletedEstimates(prev => prev.filter(e => e.id !== id));
      showToast('見積書を復元しました', 'success');
      loadEstimates();
    } catch (e) {
      showToast('復元に失敗しました: ' + e.message, 'error');
    }
  };

  // 複製
  const handleDuplicate = async (estimate) => {
    try {
      const newEst = await duplicateEstimate(estimate.id);
      await loadEstimates();
      onEdit(newEst.id); // 複製後すぐ編集画面へ
    } catch (e) {
      showToast('複製に失敗しました: ' + e.message, 'error');
    }
  };

  const handleDownloadPDF = async (estimate) => {
    try {
      console.log('[PDF] 見積データ取得開始:', estimate.id);
      // 明細データを含む完全な見積書を取得
      const full = await fetchEstimateById(estimate.id);
      console.log('[PDF] 見積データ取得完了, items:', full?.items?.length);

      // システム設定（自社情報）を取得
      const settings = await fetchSystemSettings();
      console.log('[PDF] システム設定取得完了:', settings?.company_name);

      console.log('[PDF] PDF生成開始...');
      // エディタのPDFプレビューと同じ形（シートごとの明細・リンク解決済みの値）に整えてから出力する
      // PDF の部品（@react-pdf/renderer）は重いので使うときに読み込む（docs/roadmap.md P1-1）
      const { downloadEstimatePDF } = await loadChunk(() => import('./EstimatePDF'));
      await downloadEstimatePDF(buildPdfEstimateFromSaved(full), settings);
      console.log('[PDF] PDF生成完了');
    } catch (e) {
      console.error('[PDF] エラー:', e);
      showToast('PDF生成に失敗しました: ' + e.message, 'error');
    }
  };

  // Excel取込
  const handleExcelImport = async (e) => {
    const file = e.target.files[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const { parseExcelForEstimate } = await loadChunk(() => import('./utils/excelImportUtils'));
      const result = await parseExcelForEstimate(file);
      if (!result.items || result.items.length === 0) {
        throw new Error('取り込めるデータが見つかりませんでした');
      }
      // 顧客は必須（estimates.customer_id は NOT NULL）。名前が無い・一致しない場合はモーダルで選ばせる
      // 見積番号はモーダルで待つ間に他者に使われうるため、作成直前に採番する（continueExcelImport）
      const customers = await fetchCustomers();
      const found = result.customerName && customers.find(c => c.name === result.customerName);
      if (found) {
        await continueExcelImport({ file, result, customerId: found.id });
      } else {
        setPendingImport({ file, result, customers, customerName: result.customerName || null });
        setImporting(false);
      }
    } catch (err) {
      showToast('Excelの取り込みに失敗しました: ' + err.message, 'error');
      setImporting(false);
    }
  };

  // 見積の作成〜明細保存（現場管理タブの取込と同じ部品を使う）
  const continueExcelImport = async ({ file, result, customerId }) => {
    try {
      const now = new Date();
      const saveableItems = buildImportItems(result);
      if (saveableItems.length === 0) throw new Error('取り込めるデータが見つかりませんでした');
      const header = buildImportEstimateHeader({
        customerId,
        title: result.projectName || file.name.replace(/\.[^/.]+$/, ''),
        parsed: result,
        now,
        calcTopSheetTotals,
        items: saveableItems,
      });
      const created = await createEstimateWithRetry(
        { getNextEstimateSeq, findAvailableBranchNumber, createEstimate },
        buildEstimatePrefix(now),
        (estimateNumber) => ({ ...header, estimate_number: estimateNumber })
      );
      const { payloadSheets, payloadItems } = buildSaveItemsPayload(
        [{ id: null, title: null }],
        saveableItems
      );
      try {
        await saveEstimateItemsV2(created.id, payloadSheets, payloadItems);
      } catch (itemsErr) {
        // 明細0件の見積を残さない（失敗しても元のエラーを優先して通知する）
        try { await deleteEstimate(created.id); } catch (_) { /* ゴミ箱に残るだけ */ }
        throw itemsErr;
      }
      onEdit(created.id);
    } catch (err) {
      showToast('Excelの取り込みに失敗しました: ' + err.message, 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleResolveAsNewCustomer = async () => {
    const pending = pendingImport;
    setPendingImport(null);
    setImporting(true);
    try {
      const newCust = await createCustomer(pending.customerName);
      await continueExcelImport({ ...pending, customerId: newCust.id });
    } catch (err) {
      showToast('顧客の登録に失敗しました: ' + err.message, 'error');
      setImporting(false);
    }
  };

  const handleResolveAsExistingCustomer = async (customerId) => {
    const pending = pendingImport;
    setPendingImport(null);
    setImporting(true);
    await continueExcelImport({ ...pending, customerId });
  };

  const handleCancelPendingImport = () => {
    setPendingImport(null);
  };

  // ============================================================
  // レンダリング
  // ============================================================
  return (
    <div className="p-4 md:p-6">

      {/* ヘッダー */}
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-3 mb-5">
        <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2 md:pt-2">
          <FileText size={22} className="text-blue-600" />
          見積書管理
        </h2>
        <div className="flex flex-col items-end gap-1">
          <div className="flex items-center gap-2">
            <button
              onClick={() => onEdit(null)}
              title="まったく新しい見積書を白紙から作成します"
              className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-bold transition"
            >
              <Plus size={18} />
              新規作成
            </button>
            <input
              type="file"
              accept=".xlsx,.xls"
              ref={fileInputRef}
              onChange={handleExcelImport}
              className="hidden"
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
              aria-label="Excelから取込"
              title="Excelから取込"
              className={`flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg font-bold transition ${importing ? 'opacity-60 pointer-events-none' : ''}`}
            >
              {importing ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
              {importing ? '取込中...' : 'Excelから取込'}
            </button>
            <button
              onClick={handleOpenTrash}
              aria-label="ゴミ箱（削除済み見積書）"
              title="ゴミ箱（削除済み見積書）"
              className="flex items-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-600 px-4 py-2 rounded-lg font-bold transition"
            >
              <Trash2 size={18} />
              ゴミ箱
            </button>
          </div>
          <p className="text-xs text-slate-400">
            似た見積書がある場合は一覧の<Copy size={11} className="inline mx-0.5 -mt-0.5" />「複製」が早く作成できます
          </p>
        </div>
      </div>

      {/* 一覧 / 設定 の切り替え */}
      <div className="flex gap-1 border-b border-slate-200 mb-4" role="tablist" aria-label="見積書管理の表示">
        {[
          { key: 'list', label: '見積書一覧', Icon: FileText },
          { key: 'settings', label: '設定', Icon: Settings },
        ].map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            onClick={async () => { if (key !== view && await confirmLeave()) setView(key); }}
            className={`flex items-center gap-1.5 px-4 py-2 text-sm font-bold border-b-2 -mb-px transition ${
              view === key
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </div>

      {view === 'settings' && <FixedFeeSettingsTab />}

      {view === 'list' && (<>
      {/* 検索・フィルター */}
      <div className="flex flex-col md:flex-row gap-2 mb-4">
        <input
          type="text"
          placeholder="見積No・工事名・顧客名で検索..."
          value={searchText}
          onChange={e => setSearchText(e.target.value)}
          className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
        />
        <div className="flex gap-1 flex-wrap">
          {[
            { key: 'all',                      label: 'すべて' },
            { key: ESTIMATE_STATUS.DRAFT,      label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.DRAFT] },
            { key: ESTIMATE_STATUS.PENDING,    label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.PENDING] },
            { key: ESTIMATE_STATUS.APPROVED,   label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.APPROVED] },
            { key: ESTIMATE_STATUS.RETURNED,   label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.RETURNED] },
            { key: ESTIMATE_STATUS.SUBMITTED,  label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.SUBMITTED] },
            { key: ESTIMATE_STATUS.ORDERED,    label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.ORDERED] },
            { key: ESTIMATE_STATUS.LOST,       label: ESTIMATE_STATUS_LABEL[ESTIMATE_STATUS.LOST] },
          ].map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setStatusFilter(key)}
              className={`px-3 py-1.5 rounded-lg text-sm font-bold transition ${
                statusFilter === key
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* エラー表示 */}
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 mb-4 text-sm">
          {error}
        </div>
      )}

      {/* ローディング */}
      {loading && (
        <div className="text-center py-12 text-slate-400">読み込み中...</div>
      )}

      {/* テーブル */}
      {!loading && (
        <>
          {filtered.length === 0 ? (
            <div className="text-center py-16 text-slate-400">
              <FileText size={40} className="mx-auto mb-3 opacity-30" />
              <p>見積書がありません</p>
              {statusFilter !== 'all' && (
                <button
                  onClick={() => setStatusFilter('all')}
                  className="mt-2 text-blue-500 text-sm underline"
                >
                  フィルターを解除する
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 text-slate-500 text-left">
                    <th className="px-4 py-3 font-semibold whitespace-nowrap">見積No</th>
                    <th className="px-4 py-3 font-semibold min-w-[16rem]">工事名</th>
                    <th className="px-4 py-3 font-semibold whitespace-nowrap">顧客</th>
                    <th className="px-4 py-3 font-semibold whitespace-nowrap">作成者</th>
                    <th className="px-4 py-3 font-semibold whitespace-nowrap">見積日</th>
                    <th className="px-4 py-3 font-semibold text-right whitespace-nowrap">税込合計</th>
                    <th className="px-4 py-3 font-semibold whitespace-nowrap">ステータス</th>
                    <th className="px-4 py-3 font-semibold text-center whitespace-nowrap">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {treeRows.map(row => {
                    if (row.type === 'single') {
                      const estimate = row.estimate;
                      return (
                        <EstimateRow
                          key={estimate.id}
                          estimate={estimate}
                          onEdit={() => onEdit(estimate.id)}
                          onDuplicate={() => handleDuplicate(estimate)}
                          onDelete={() => setConfirmDelete(estimate)}
                          onDownload={() => handleDownloadPDF(estimate)}
                        />
                      );
                    }
                    const expanded = isGroupExpanded(row.key);
                    return (
                      <React.Fragment key={row.key}>
                        <EstimateRow
                          estimate={row.parent}
                          onEdit={() => onEdit(row.parent.id)}
                          onDuplicate={() => handleDuplicate(row.parent)}
                          onDelete={() => setConfirmDelete(row.parent)}
                          onDownload={() => handleDownloadPDF(row.parent)}
                          groupToggle={{
                            expanded,
                            childCount: row.children.length,
                            onToggle: () => toggleGroup(row.key),
                          }}
                        />
                        {expanded && row.children.map(child => (
                          <EstimateRow
                            key={child.id}
                            estimate={child}
                            onEdit={() => onEdit(child.id)}
                            onDuplicate={() => handleDuplicate(child)}
                            onDelete={() => setConfirmDelete(child)}
                            onDownload={() => handleDownloadPDF(child)}
                            isChild
                          />
                        ))}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* 件数表示 */}
          {filtered.length > 0 && (
            <p className="text-right text-xs text-slate-400 mt-2">
              {filtered.length}件表示
              {statusFilter !== 'all' || searchText ? `（全${estimates.length}件中）` : ''}
            </p>
          )}
        </>
      )}
      </>)}

      {/* 削除確認ダイアログ */}
      {confirmDelete && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-sm w-full p-6">
            <h3 className="font-bold text-slate-800 text-lg mb-2">見積書を削除しますか？</h3>
            <p className="text-slate-500 text-sm mb-1">
              <span className="font-bold">{confirmDelete.estimate_number}</span>
            </p>
            <p className="text-slate-500 text-sm mb-5">{confirmDelete.title}</p>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 font-bold transition"
              >
                キャンセル
              </button>
              <button
                onClick={() => handleDelete(confirmDelete.id)}
                className="px-4 py-2 rounded-lg bg-red-500 hover:bg-red-600 text-white font-bold transition"
              >
                削除する
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ゴミ箱（削除済み見積書一覧） */}
      {showTrash && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
              <h3 className="font-bold text-slate-800 text-lg flex items-center gap-2">
                <Trash2 size={18} className="text-slate-500" />
                ゴミ箱（削除から{ESTIMATE_TRASH_RETENTION_DAYS}日以内のみ復元可能）
              </h3>
              <button
                onClick={() => setShowTrash(false)}
                aria-label="閉じる"
                title="閉じる"
                className="p-1.5 rounded-md hover:bg-slate-100 text-slate-400 transition"
              >
                <X size={18} />
              </button>
            </div>
            <div className="overflow-y-auto flex-1 p-4">
              {loadingTrash ? (
                <div className="text-center py-12 text-slate-400">読み込み中...</div>
              ) : deletedEstimates.length === 0 ? (
                <div className="text-center py-12 text-slate-400">
                  <Trash2 size={32} className="mx-auto mb-2 opacity-30" />
                  <p>削除済みの見積書はありません</p>
                </div>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {deletedEstimates.map(e => {
                    const deletedAt = new Date(e.deleted_at);
                    const daysLeft = ESTIMATE_TRASH_RETENTION_DAYS - Math.floor((Date.now() - deletedAt.getTime()) / (1000 * 60 * 60 * 24));
                    return (
                      <li key={e.id} className="flex items-center justify-between gap-3 py-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-slate-500">{e.estimate_number}</span>
                            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${daysLeft <= 7 ? 'bg-red-100 text-red-600' : 'bg-slate-100 text-slate-500'}`}>
                              残り{Math.max(daysLeft, 0)}日
                            </span>
                          </div>
                          <p className="text-sm text-slate-800 font-medium truncate">{e.title}</p>
                          <p className="text-xs text-slate-400">{e.customer?.name || '-'}</p>
                        </div>
                        <button
                          onClick={() => handleRestore(e.id)}
                          aria-label="復元"
                          title="復元"
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-600 text-sm font-bold transition shrink-0"
                        >
                          <RotateCcw size={14} />
                          復元
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Excel取込：顧客未確定の確認モーダル */}
      {pendingImport && (
        <CustomerResolveModal
          customerName={pendingImport.customerName}
          customers={pendingImport.customers}
          onRegisterNew={handleResolveAsNewCustomer}
          onLinkExisting={handleResolveAsExistingCustomer}
          onCancel={handleCancelPendingImport}
        />
      )}
    </div>
  );
};

// ============================================================
// テーブル行コンポーネント
// ============================================================
const EstimateRow = ({ estimate, onEdit, onDuplicate, onDelete, onDownload, groupToggle, isChild }) => {
  // 税込合計（保存時にDBに記録される値）
  const total = estimate.total_with_tax;

  return (
    <tr className={`hover:bg-slate-50 transition ${isChild ? 'bg-slate-50/50' : ''}`}>
      <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
        <div className={`flex items-center gap-1 ${isChild ? 'pl-5' : ''}`}>
          {groupToggle && (
            <button
              onClick={groupToggle.onToggle}
              aria-label={groupToggle.expanded ? '子見積を折りたたむ' : `子見積${groupToggle.childCount}件を展開`}
              title={groupToggle.expanded ? '折りたたむ' : `関連見積${groupToggle.childCount}件を展開`}
              className="p-0.5 rounded hover:bg-slate-200 text-slate-500 shrink-0"
            >
              {groupToggle.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          )}
          {isChild && <span className="text-slate-300 shrink-0">└</span>}
          <span>{estimate.estimate_number}</span>
          {groupToggle && !groupToggle.expanded && (
            <span className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500 shrink-0">
              +{groupToggle.childCount}
            </span>
          )}
        </div>
      </td>
      <td className="px-4 py-3 text-slate-800 font-medium min-w-[16rem]">
        <span className="line-clamp-2">{estimate.title}</span>
      </td>
      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
        {estimate.customer?.name || '-'}
      </td>
      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
        {estimate.staff?.name || '-'}
      </td>
      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
        {estimate.issue_date
          ? new Date(estimate.issue_date).toLocaleDateString('ja-JP', {
              year: 'numeric', month: 'numeric', day: 'numeric'
            })
          : '-'}
        <ExpiryBadge validUntil={estimate.valid_until} status={estimate.status} />
      </td>
      <td className="px-4 py-3 text-right font-mono text-slate-700 whitespace-nowrap">
        {total != null ? `¥${formatCurrency(total)}-` : '-'}
      </td>
      <td className="px-4 py-3 whitespace-nowrap">
        <StatusBadge status={estimate.status} />
      </td>
      <td className="px-4 py-3">
        <div className="flex items-center justify-center gap-1">
          {/* PDF出力 */}
          <button
            onClick={onDownload}
            aria-label="PDFプレビュー・印刷"
            title="PDFプレビュー・印刷"
            className="p-1.5 rounded-md hover:bg-green-50 text-green-600 transition"
          >
            <Download size={16} />
          </button>
          {/* 編集 */}
          <button
            onClick={onEdit}
            aria-label="編集"
            title="編集"
            className="p-1.5 rounded-md hover:bg-blue-50 text-blue-600 transition"
          >
            <Edit size={16} />
          </button>
          {/* 複製 */}
          <button
            onClick={onDuplicate}
            aria-label="複製"
            title="複製"
            className="p-1.5 rounded-md hover:bg-slate-100 text-slate-500 transition"
          >
            <Copy size={16} />
          </button>
          {/* 削除 */}
          <button
            onClick={onDelete}
            aria-label="削除"
            title="削除"
            className="p-1.5 rounded-md hover:bg-red-50 text-red-500 transition"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </td>
    </tr>
  );
};

export default EstimateList;
