// 日報の印刷画面（src/utils/pdfExportUtils.js が window.open で開く窓）の「印刷 / PDF保存」ボタンを動かす。
// 印刷画面の中で完結させるため、別ファイルにして読み込む。
// - HTML に onclick を書くと、引き継いだ CSP（script-src 'self'）に止められる
// - 開いた側から処理を付けると、元のタブを閉じる・再読み込みすると動かなくなる
document.querySelector('.print-btn-bar button')?.addEventListener('click', () => window.print());
