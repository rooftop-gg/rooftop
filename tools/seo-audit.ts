export interface SeoAudit {
  score: number
  robotsOk: boolean
  sitemapOk: boolean
  hasDescription: boolean
  hasCanonical: boolean
  hasOgImage: boolean
  hasTwitterCard: boolean
  hasJsonLd: boolean
  hasHreflang: boolean
  hasRenderedMedia: boolean
  hasHeroFetchPriority: boolean
  backButtonGuard: boolean
  missing: string[]
}

/** Deterministic static HTML SEO hygiene check (meta tags, canonical, JSON-LD, hreflang, back-button guard). */
export function auditSeoHtml(html: string, robotsOk: boolean, sitemapOk: boolean): SeoAudit {
  const hasDescription = /<meta\s[^>]*name=["']description["'][^>]*content=["'][^"']+["']/i.test(html)
  const hasCanonical = /<link\s[^>]*rel=["']canonical["'][^>]*href=["'][^"']+["']/i.test(html)
  const hasOgImage = /<meta\s[^>]*property=["']og:image["'][^>]*content=["'][^"']+["']/i.test(html)
  const hasTwitterCard = /<meta\s[^>]*name=["']twitter:card["'][^>]*content=["'][^"']+["']/i.test(html)
  const hasJsonLd = /<script\s[^>]*type=["']application\/ld\+json["']/i.test(html)
  const hasHreflang = /<link\s[^>]*hreflang=["'][^"']+["']/i.test(html)
  const hasRenderedMedia = /<(?:img|video|picture)\b/i.test(html)
  const hasHeroFetchPriority = /fetchpriority=["']high["']/i.test(html)
  const hasPopstateTrap = /(?:addEventListener\(\s*["']popstate["']|onpopstate\s*=)[\s\S]{0,400}history\.(?:pushState|replaceState)/i.test(html)
  const hasZeroRefreshLoop = /<meta\b[^>]*http-equiv=["']refresh["'][^>]*content=["']0\s*;/i.test(html)
  const backButtonGuard = !hasPopstateTrap && !hasZeroRefreshLoop
  const checks: Array<[boolean, string, number]> = [
    [robotsOk, 'robots.txt', 10],
    [sitemapOk, 'sitemap.xml', 15],
    [hasDescription, 'meta description', 10],
    [hasCanonical, 'rel=canonical', 10],
    [hasOgImage, 'og:image', 10],
    [hasTwitterCard, 'twitter:card', 5],
    [hasJsonLd, 'JSON-LD SoftwareApplication', 15],
    [hasHreflang, 'hreflang (FR/EN)', 10],
    [hasRenderedMedia, 'visible HTML media (img/video)', 5],
    [hasHeroFetchPriority, 'hero image priority (fetchpriority=high)', 5],
    [backButtonGuard, 'back button navigation guard', 5],
  ]
  let score = checks.reduce((acc, [ok, , pts]) => acc + (ok ? pts : 0), 0)
  if (!backButtonGuard) score = Math.max(0, score - 25)
  const missing = checks.filter(([ok]) => !ok).map(([, name]) => name)
  return {
    score,
    robotsOk,
    sitemapOk,
    hasDescription,
    hasCanonical,
    hasOgImage,
    hasTwitterCard,
    hasJsonLd,
    hasHreflang,
    hasRenderedMedia,
    hasHeroFetchPriority,
    backButtonGuard,
    missing,
  }
}
