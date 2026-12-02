import { StrictMode, Component } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

// 萬一畫面程式出錯，不要整個變黑：顯示提示和錯誤內容（可截圖給開發者），資料不會被動到
class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  render() {
    if (!this.state.error) return this.props.children
    const msg = String((this.state.error && (this.state.error.stack || this.state.error.message)) || this.state.error)
    return (
      <div style={{ padding: 20, fontFamily: 'sans-serif', background: '#F4EFE4', minHeight: '100vh', color: '#222' }}>
        <h2 style={{ margin: '0 0 8px' }}>畫面發生錯誤</h2>
        <p style={{ margin: '0 0 12px' }}>你的出勤紀錄沒有遺失。請按下方按鈕重新整理，並把這個畫面截圖傳給開發者。</p>
        <button
          onClick={() => window.location.reload()}
          style={{ padding: '10px 18px', fontSize: 16, borderRadius: 8, border: 'none', background: '#2B2B2B', color: '#fff' }}
        >
          重新整理
        </button>
        <pre style={{ marginTop: 16, fontSize: 11, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{msg.slice(0, 1200)}</pre>
      </div>
    )
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

// 註冊 Service Worker，讓 App 第一次開過之後可離線使用（只在正式版啟用）
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
