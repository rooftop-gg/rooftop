/**
 * The link to give for a space: `site/i/<slug>`, with its key when one is known (a private space's comes with its
 * welcome, so only the one being looked at has it). Null for a private space whose key is not here.
 */
export function spaceLink(site: string, slug: string, access: 'public' | 'private', key = ''): string | null {
  if (access === 'private' && !key) return null
  return `${site.replace(/\/+$/, '')}/i/${slug}${key ? `#${key}` : ''}`
}
