import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './mobile/mobile.css'
import App from './App.tsx'
import { isMobileApp } from './mobile/platform'
import { installBackButton } from './mobile/back'

if (isMobileApp) {
  document.documentElement.classList.add('mobile-app')
  installBackButton()
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
