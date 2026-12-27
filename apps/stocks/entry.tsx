import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/index.css'
import AppHost from '@/components/apps/AppHost'
import StocksApp from '@/components/apps/StocksApp'
import { APP_MANIFEST } from '@/components/apps/manifest'

const meta = APP_MANIFEST.find((m) => m.id === 'stocks')!

function goBack() {
  if (window.history.length > 1) {
    window.history.back()
  } else {
    location.href = '../../index.html'
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div className="fixed inset-0 bg-gradient-to-br from-slate-950 via-rose-950/60 to-slate-900">
      <AppHost
        name={meta.name}
        description={meta.description}
        accent={meta.accent}
        icon={meta.icon}
        component={StocksApp}
        sync={meta.sync}
        onBack={goBack}
      />
    </div>
  </StrictMode>,
)
