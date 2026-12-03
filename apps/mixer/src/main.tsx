import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../packages/ui/base.css'
import './mixer.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
