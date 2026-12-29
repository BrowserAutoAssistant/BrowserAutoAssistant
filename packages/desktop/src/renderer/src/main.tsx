import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { frontendLogger, installGlobalErrorHandlers } from './utils/logger'

installGlobalErrorHandlers()
frontendLogger.debug('system', '渲染进程启动，准备挂载应用')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
