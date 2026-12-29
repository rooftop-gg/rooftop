/**
 * Universal Links (iOS `apple-app-site-association`) and Android App Links (`assetlinks.json`)
 * served at `/.well-known/*` for `gg.rooftop.Rooftop`.
 */

const APP_BUNDLE_ID = 'gg.rooftop.Rooftop'
const DEFAULT_APPLE_TEAM_ID = 'TEAMID'
const UNIVERSAL_LINK_PATHS = ['/i/*', '/r/*', '/u/*', '/dm/*'] as const

export interface WellKnownEnv {
  APPLE_TEAM_ID?: string
  ROOFTOP_APNS_TEAM_ID?: string
  ANDROID_SHA256_CERT?: string
}

export function appleAppSiteAssociation(env: WellKnownEnv = {}) {
  const teamId = (env.APPLE_TEAM_ID || env.ROOFTOP_APNS_TEAM_ID || DEFAULT_APPLE_TEAM_ID).trim() || DEFAULT_APPLE_TEAM_ID
  const appId = `${teamId}.${APP_BUNDLE_ID}`
  return {
    applinks: {
      apps: [] as string[],
      details: [
        {
          appID: appId,
          appIDs: [appId],
          paths: [...UNIVERSAL_LINK_PATHS],
          components: UNIVERSAL_LINK_PATHS.map((pattern) => ({ '/': pattern })),
        },
      ],
    },
    webcredentials: {
      apps: [appId],
    },
  }
}

export function androidAssetLinks(env: WellKnownEnv = {}) {
  const fingerprints = (env.ANDROID_SHA256_CERT || '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
  return [
    {
      relation: [
        'delegate_permission/common.handle_all_urls',
        'delegate_permission/common.get_login_creds',
      ],
      target: {
        namespace: 'android_app',
        package_name: APP_BUNDLE_ID,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ]
}

const WELL_KNOWN_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'public, max-age=3600',
} as const

export function wellKnownResponse(pathname: string, env: WellKnownEnv = {}): Response | null {
  if (pathname === '/.well-known/apple-app-site-association') {
    return new Response(JSON.stringify(appleAppSiteAssociation(env)), {
      status: 200,
      headers: WELL_KNOWN_HEADERS,
    })
  }
  if (pathname === '/.well-known/assetlinks.json') {
    return new Response(JSON.stringify(androidAssetLinks(env)), {
      status: 200,
      headers: WELL_KNOWN_HEADERS,
    })
  }
  return null
}
