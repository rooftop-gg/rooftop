import { afterAll, describe, expect, test } from 'bun:test'
import { wellKnownResponse } from '../../shared/well-known'
import { start } from './start'
import { folder } from '../tests/testkit'

describe('.well-known mobile link verification', () => {
  test('wellKnownResponse formats AASA and assetlinks.json from env', async () => {
    const aasaRes = wellKnownResponse('/.well-known/apple-app-site-association', {
      APPLE_TEAM_ID: 'AB12CD34EF',
    })
    expect(aasaRes).not.toBeNull()
    expect(aasaRes!.status).toBe(200)
    expect(aasaRes!.headers.get('content-type')).toContain('application/json')
    const aasa = await aasaRes!.json() as {
      applinks: { apps: string[]; details: { appID: string; appIDs: string[]; paths: string[]; components: { '/': string }[] }[] }
      webcredentials: { apps: string[] }
    }
    expect(aasa.applinks.apps).toEqual([])
    expect(aasa.applinks.details[0]?.appID).toBe('AB12CD34EF.gg.rooftop.Rooftop')
    expect(aasa.applinks.details[0]?.appIDs).toEqual(['AB12CD34EF.gg.rooftop.Rooftop'])
    expect(aasa.applinks.details[0]?.paths).toEqual(['/i/*', '/r/*', '/u/*', '/dm/*'])
    expect(aasa.applinks.details[0]?.components.map((c) => c['/'])).toEqual(['/i/*', '/r/*', '/u/*', '/dm/*'])
    expect(aasa.webcredentials.apps).toEqual(['AB12CD34EF.gg.rooftop.Rooftop'])

    const linksRes = wellKnownResponse('/.well-known/assetlinks.json', {
      ANDROID_SHA256_CERT: 'AA:BB:CC, DD:EE:FF',
    })
    expect(linksRes).not.toBeNull()
    expect(linksRes!.status).toBe(200)
    expect(linksRes!.headers.get('content-type')).toContain('application/json')
    const links = await linksRes!.json() as {
      relation: string[]
      target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] }
    }[]
    expect(links).toHaveLength(1)
    expect(links[0]?.relation).toContain('delegate_permission/common.handle_all_urls')
    expect(links[0]?.relation).toContain('delegate_permission/common.get_login_creds')
    expect(links[0]?.target.namespace).toBe('android_app')
    expect(links[0]?.target.package_name).toBe('gg.rooftop.Rooftop')
    expect(links[0]?.target.sha256_cert_fingerprints).toEqual(['AA:BB:CC', 'DD:EE:FF'])

    expect(wellKnownResponse('/.well-known/unknown')).toBeNull()
  })

  const closing: (() => void)[] = []
  afterAll(() => { for (const close of closing) close() })

  test('HTTP server serves both /.well-known endpoints with 200 application/json', async () => {
    const prevTeam = process.env.APPLE_TEAM_ID
    const prevCert = process.env.ANDROID_SHA256_CERT
    process.env.APPLE_TEAM_ID = '99ZZ88YY77'
    process.env.ANDROID_SHA256_CERT = '11:22:33:44'
    const srv = start({ port: 0, data: folder(), media: false, quiet: true })
    closing.push(() => {
      srv.stop()
      if (prevTeam === undefined) delete process.env.APPLE_TEAM_ID
      else process.env.APPLE_TEAM_ID = prevTeam
      if (prevCert === undefined) delete process.env.ANDROID_SHA256_CERT
      else process.env.ANDROID_SHA256_CERT = prevCert
    })
    const base = `http://127.0.0.1:${srv.port}`

    const aasaRes = await fetch(`${base}/.well-known/apple-app-site-association`)
    expect(aasaRes.status).toBe(200)
    expect(aasaRes.headers.get('content-type')).toContain('application/json')
    const aasa = await aasaRes.json() as { applinks: { details: { appID: string }[] }; webcredentials: { apps: string[] } }
    expect(aasa.applinks.details[0]?.appID).toBe('99ZZ88YY77.gg.rooftop.Rooftop')
    expect(aasa.webcredentials.apps).toEqual(['99ZZ88YY77.gg.rooftop.Rooftop'])

    const assetRes = await fetch(`${base}/.well-known/assetlinks.json`)
    expect(assetRes.status).toBe(200)
    expect(assetRes.headers.get('content-type')).toContain('application/json')
    const assets = await assetRes.json() as { target: { package_name: string; sha256_cert_fingerprints: string[] } }[]
    expect(assets[0]?.target.package_name).toBe('gg.rooftop.Rooftop')
    expect(assets[0]?.target.sha256_cert_fingerprints).toEqual(['11:22:33:44'])
  })
})
