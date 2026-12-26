import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { installErrorLog } from './lib/errorLog'
// ToastProvider・ConfirmProvider は画面ごとに通知の位置を変えるため App.jsx の中に置いている

installErrorLog()

ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>,
)

