import { useCallback, useEffect, useState } from 'react'

import { isDashboardPath, parseWorkspaceSlug, workspacePath } from './paths'
export { isDashboardPath, parseWorkspaceSlug, workspacePath } from './paths'

export function useWorkspaceRoute(): {
  slug: string | null
  isDashboard: boolean
  navigate: (slug: string, replace?: boolean) => void
  navigateDashboard: () => void
} {
  const [pathname, setPathname] = useState(() => window.location.pathname)

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const navigate = useCallback((nextSlug: string, replace = false) => {
    const nextPath = workspacePath(nextSlug)
    if (window.location.pathname !== nextPath) {
      if (replace) {
        window.history.replaceState(null, '', nextPath)
      } else {
        window.history.pushState(null, '', nextPath)
      }
    }
    setPathname(nextPath)
  }, [])

  const navigateDashboard = useCallback(() => {
    if (window.location.pathname !== '/dashboard') window.history.pushState(null, '', '/dashboard')
    setPathname('/dashboard')
  }, [])

  return { slug: parseWorkspaceSlug(pathname), isDashboard: isDashboardPath(pathname), navigate, navigateDashboard }
}
