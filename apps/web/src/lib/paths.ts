/** Project routes and dashboard entry points, shared by navigation and links. */
export function parseWorkspaceSlug(pathname: string): string | null {
  const match = /^\/w\/([^/?#]+)\/?$/.exec(pathname)
  try { return match?.[1] ? decodeURIComponent(match[1]) : null }
  catch { return null }
}

export const isDashboardPath = (pathname: string): boolean => /^\/(?:dashboard\/?)?$/.test(pathname)

export function workspacePath(slug: string): string {
  return `/w/${encodeURIComponent(slug)}`
}
