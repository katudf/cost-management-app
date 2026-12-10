/**
 * 取り込むファイルの大きさの上限（docs/roadmap.md P1-10 / T-11）。
 * 大きすぎる Excel を読むとブラウザが固まる（xlsx はファイル全体をメモリに展開する）ので、読む前に断る。
 * 見積・現場の取込に使う Excel はふつう 1MB に満たない。
 */
export const MAX_EXCEL_IMPORT_BYTES = 10 * 1024 * 1024;

const formatMB = (bytes) => `${Math.round((bytes / (1024 * 1024)) * 10) / 10}MB`;

/** 上限を超えていればエラーの文言を、超えていなければ null を返す */
export const importFileSizeError = (file, maxBytes = MAX_EXCEL_IMPORT_BYTES) => {
    const size = Number(file?.size);
    if (!Number.isFinite(size) || size <= maxBytes) return null;
    return `ファイルが大きすぎます（${formatMB(size)}）。${formatMB(maxBytes)}以下のファイルを選んでください`;
};
