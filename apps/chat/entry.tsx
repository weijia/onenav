import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/index.css'
import AppHost from '@/components/apps/AppHost'
import ChatApp from '@/components/apps/ChatApp'
import { APP_MANIFEST } from '@/components/apps/manifest'

const meta = APP_MANIFEST.find((m) => m.id === 'chat')!

// 返回书签区：优先浏览器后退（从首页点进来），无历史时回首页
function goBack() {
  if (window.history.length > 1) {
    window.history.back()
  } else {
    // 本文件位于 apps/chat/index.html，上两级即根目录首页
    location.href = '../../index.html'
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div className="fixed inset-0 bg-[#0b1020]">
      <AppHost
        name={meta.name}
        description={meta.description}
        accent={meta.accent}
        icon={meta.icon}
        component={ChatApp}
        sync={meta.sync}
        onBack={goBack}
      />
    </div>
  </StrictMode>,
)
