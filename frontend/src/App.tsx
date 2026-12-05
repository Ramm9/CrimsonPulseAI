import { useEffect } from 'react'
import { RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { router } from './router'
import { checkBackendHealth } from './services/api'
import { authService } from './services/authService'
import { organizationService } from './services/organizationService'
import { applyThemeToDocument, useAppStore } from './store/appStore'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 1000 * 60 * 5,
    },
  },
})

export function App() {
  useEffect(() => {
    const savedLocal = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_theme') : null
    const hasLocalOverride = savedLocal === 'light' || savedLocal === 'dark'
    applyThemeToDocument(useAppStore.getState().theme, false)
    checkBackendHealth()

    if (authService.isAuthenticated()) {
      if (!hasLocalOverride) {
        organizationService
          .getCurrentOrganization()
          .then((org) => {
            const savedTheme = org?.preferences?.appearance?.theme
            if (savedTheme === 'light' || savedTheme === 'dark') {
              useAppStore.getState().setTheme(savedTheme)
            }
          })
          .catch(() => {})
      }
    }
  }, [])

  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}
export default App
