/** Entry point: loads the selected frontend, then mounts <App />. */
import { createRoot } from 'react-dom/client'
import { App } from './app/App.tsx'
import { loadFrontend } from './frontend/loadFrontend.ts'

void loadFrontend().catch(() => ({ active: null, notice: null })).then(({ active, notice }) => {
  createRoot(document.getElementById('root')!).render(<App frontend={active} notice={notice} />)
})
