/**
 * PDF を新しいタブで見せるための窓を、クリック直後（同期）に開く。
 * PDF の部品（@react-pdf/renderer）は重いので動的 import にしている（docs/roadmap.md P1-1）。
 * import を待ってから window.open するとポップアップとして止められうるので、
 * 先にこの関数で窓を確保し、読み込み後に download〜PDF(…, previewWindow) へ渡す。
 */
export const openPdfPreviewWindow = (title = 'PDFを生成中...') => {
    const win = window.open('', '_blank');
    if (win) {
        win.document.write(`
      <html><head><title>${title}</title>
      <style>body{display:flex;justify-content:center;align-items:center;height:100vh;margin:0;
        font-family:sans-serif;background:#f8fafc;color:#64748b;}</style></head>
      <body><p>PDFを生成しています。少々お待ちください...</p></body></html>`);
    }
    return win;
};

/** 読み込みに失敗したときに、確保した窓へ失敗を表示する */
export const showPdfPreviewError = (win, message) => {
    if (win && !win.closed) {
        win.document.body.textContent = `生成に失敗しました: ${message}`;
    }
};
