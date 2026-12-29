import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const SCRIPT = join(ROOT, 'deploy', 'install-server.sh')

function runSh(args: string[], extraPath?: string) {
  return Bun.spawnSync(['sh', SCRIPT, ...args], {
    env: {
      ...process.env,
      PATH: extraPath ? `${extraPath}:${process.env.PATH ?? ''}` : process.env.PATH,
      ROOFTOP_DOMAIN: '',
      ROOFTOP_DIR: '',
      ROOFTOP_MEDIA_IP: '',
      ROOFTOP_VERSION: '',
      ROOFTOP_IMAGE: '',
      ROOFTOP_PORT: '',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

describe('deploy/install-server.sh', () => {
  test('dry-run writes compose, Caddyfile, and 0600 .env while preserving existing customizations on re-run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-test-'))
    try {
      const target = join(dir, 'inst')
      const first = runSh(['--dry-run', '--dir', target, 'HTTPS://Voice.MyTeam.org:443/app'])
      expect(first.exitCode).toBe(0)
      expect(readFileSync(join(target, 'docker-compose.yml'), 'utf8')).toContain('ghcr.io/rooftop-gg/rooftop:')
      expect(readFileSync(join(target, 'Caddyfile'), 'utf8')).toContain('reverse_proxy rooftop:4300')
      expect(readFileSync(join(target, '.env'), 'utf8').trim()).toBe('ROOFTOP_DOMAIN=voice.myteam.org')
      expect(statSync(join(target, '.env')).mode & 0o777).toBe(0o600)

      writeFileSync(join(target, '.env'), `${readFileSync(join(target, '.env'), 'utf8')}ROOFTOP_MAIL_URL=smtp://u:p@mail.test:587\n`)
      const second = runSh(['--dry-run', '--dir', target, '--ip', '203.0.113.10', 'next.myteam.org'])
      expect(second.exitCode).toBe(0)
      const envAfter = readFileSync(join(target, '.env'), 'utf8')
      expect(envAfter).toContain('ROOFTOP_DOMAIN=next.myteam.org\n')
      expect(envAfter).toContain('ROOFTOP_MEDIA_IP=203.0.113.10\n')
      expect(envAfter).toContain('ROOFTOP_MAIL_URL=smtp://u:p@mail.test:587\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('--local mode skips Caddy, binds localhost:<port>, and supports custom --image', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-local-'))
    try {
      const target = join(dir, 'local')
      const res = runSh(['--dry-run', '--local', '--port', '4455', '--image', 'rooftop:local', '--dir', target])
      expect(res.exitCode).toBe(0)
      const compose = readFileSync(join(target, 'docker-compose.yml'), 'utf8')
      expect(compose).toContain('image: rooftop:local\n')
      expect(compose).not.toContain('rooftop:local}')
      expect(compose).toContain('127.0.0.1:4455:4300/tcp')
      expect(compose).toContain('ROOFTOP_URL: "http://localhost:4455"')
      expect(compose).toContain('ROOFTOP_MEDIA_IP: "${ROOFTOP_MEDIA_IP:-}"')
      expect(compose).not.toContain(':-127.0.0.1')
      expect(compose).not.toContain('caddy:2-alpine')
      expect(existsSync(join(target, 'Caddyfile'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rejects invalid domains, shell injection attempts, malformed IPs, and bad ports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-bad-'))
    try {
      expect(runSh(['--dry-run', '--dir', join(dir, 'a'), 'evil.com; rm -rf /']).exitCode).not.toBe(0)
      expect(runSh(['--dry-run', '--dir', join(dir, 'b'), 'nodot']).exitCode).not.toBe(0)
      expect(runSh(['--dry-run', '--dir', join(dir, 'c'), '--ip', 'not-an-ip', 'good.example.com']).exitCode).not.toBe(0)
      expect(runSh(['--dry-run', '--local', '--port', '99999', '--dir', join(dir, 'd')]).exitCode).not.toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('auto-detects cloud NAT, checks ports, and extracts clickable #owner= URL on first boot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-live-'))
    try {
      const binDir = join(dir, 'bin')
      Bun.spawnSync(['mkdir', '-p', binDir])
      const writeBin = (name: string, body: string) => {
        const p = join(binDir, name)
        writeFileSync(p, body)
        chmodSync(p, 0o755)
      }
      writeBin(
        'docker',
        `#!/bin/sh
if [ "$1" = "info" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "version" ]; then echo "Docker Compose version v2.30.0"; exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "ps" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "pull" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "up" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "logs" ]; then
  printf '  My server\\n  Kept in /data\\n  https://chat.demo.dev/#owner=TestKey_99aBc\\n'
  exit 0
fi
exit 0
`,
      )
      // Simulate NAT cloud VPS: public IP is 198.51.100.42, local interface is 10.0.1.5
      writeBin('curl', '#!/bin/sh\nprintf "198.51.100.42\\n"\n')
      writeBin('ip', '#!/bin/sh\nprintf "2: eth0 inet 10.0.1.5/24 brd 10.0.1.255 scope global eth0\\n"\n')
      writeBin('ss', '#!/bin/sh\nexit 0\n')
      writeBin('ufw', '#!/bin/sh\nexit 1\n')
      writeBin('getent', '#!/bin/sh\nprintf "198.51.100.42 STREAM chat.demo.dev\\n"\n')

      const target = join(dir, 'live')
      const res = runSh(['--dir', target, 'chat.demo.dev'], binDir)
      const out = res.stdout.toString('utf8')
      expect(res.exitCode).toBe(0)
      expect(out).toContain('Cloud NAT detected: set ROOFTOP_MEDIA_IP=198.51.100.42')
      expect(out).toContain('Rooftop is live!')
      expect(out).toContain('rooftop://chat.demo.dev/#owner=TestKey_99aBc')
      expect(out).toContain('https://chat.demo.dev/#owner=TestKey_99aBc')
      expect(out).not.toContain('#admin=')
      expect(out).not.toContain('/admin')
      expect(readFileSync(join(target, '.env'), 'utf8')).toContain('ROOFTOP_MEDIA_IP=198.51.100.42\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('fails fast when required port 80 is already bound by another web server', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-busy-'))
    try {
      const binDir = join(dir, 'bin')
      Bun.spawnSync(['mkdir', '-p', binDir])
      const writeBin = (name: string, body: string) => {
        const p = join(binDir, name)
        writeFileSync(p, body)
        chmodSync(p, 0o755)
      }
      writeBin('docker', '#!/bin/sh\nexit 0\n')
      writeBin('curl', '#!/bin/sh\nexit 1\n')
      writeBin('ss', '#!/bin/sh\nprintf "LISTEN 0 511 0.0.0.0:80 users:((\\\"nginx\\\",pid=99))\\n"\n')

      const res = runSh(['--dir', join(dir, 'busy'), 'chat.busy.dev'], binDir)
      expect(res.exitCode).not.toBe(0)
      expect(res.stderr.toString('utf8')).toContain('Port 80/tcp is already in use')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Dockerfile defaults standalone starter channels to English (ROOFTOP_LANG=en)', () => {
    const dockerfile = readFileSync(join(import.meta.dir, '../deploy/Dockerfile'), 'utf8')
    expect(dockerfile).toContain('ROOFTOP_LANG=en')
  })

  test('accepts "local" shorthand as --local mode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-local-word-'))
    try {
      const target = join(dir, 'srv')
      const res = runSh(['--dry-run', '--dir', target, 'local'])
      expect(res.exitCode).toBe(0)
      const compose = readFileSync(join(target, 'docker-compose.yml'), 'utf8')
      expect(compose).toContain('ROOFTOP_URL: "http://localhost:4300"')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('works when HOME is unset or empty (systemd, cloud-init, minimal CI environments)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-nohome-'))
    try {
      const envNoHome: Record<string, string | undefined> = {
        ...process.env,
        ROOFTOP_DOMAIN: '',
        ROOFTOP_DIR: '',
        ROOFTOP_MEDIA_IP: '',
        ROOFTOP_VERSION: '',
        ROOFTOP_IMAGE: '',
        ROOFTOP_PORT: '',
      }
      delete envNoHome.HOME

      const explicitTarget = join(dir, 'explicit')
      const explicitRes = Bun.spawnSync(['sh', SCRIPT, '--dry-run', '--dir', explicitTarget, 'chat.nohome.dev'], {
        cwd: dir,
        env: envNoHome,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(explicitRes.exitCode).toBe(0)
      expect(explicitRes.stderr.toString('utf8')).not.toContain('HOME')
      expect(readFileSync(join(explicitTarget, '.env'), 'utf8').trim()).toBe('ROOFTOP_DOMAIN=chat.nohome.dev')

      const defaultRes = Bun.spawnSync(['sh', SCRIPT, '--dry-run', '--local'], {
        cwd: dir,
        env: envNoHome,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(defaultRes.exitCode).toBe(0)
      expect(readFileSync(join(dir, 'rooftop', 'docker-compose.yml'), 'utf8')).toContain('ROOFTOP_URL: "http://localhost:4300"')

      const emptyHomeTarget = join(dir, 'empty-home')
      const emptyHomeRes = Bun.spawnSync(['sh', SCRIPT, '--dry-run', '--dir', emptyHomeTarget, 'local'], {
        cwd: dir,
        env: { ...envNoHome, HOME: '' },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(emptyHomeRes.exitCode).toBe(0)
      expect(existsSync(join(emptyHomeTarget, 'docker-compose.yml'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('preserves an existing ROOFTOP_VERSION pin on re-run unless --version is explicitly passed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-pin-'))
    try {
      const target = join(dir, 'pinned')
      expect(runSh(['--dry-run', '--dir', target, '--version', 'v3600', 'pin.example.com']).exitCode).toBe(0)
      expect(readFileSync(join(target, '.env'), 'utf8')).toContain('ROOFTOP_VERSION=v3600\n')

      // Re-run without --version must keep v3600 intact (never overwrite with latest).
      expect(runSh(['--dry-run', '--dir', target, 'pin.example.com']).exitCode).toBe(0)
      expect(readFileSync(join(target, '.env'), 'utf8')).toContain('ROOFTOP_VERSION=v3600\n')

      // Explicit --version updates the pin.
      expect(runSh(['--dry-run', '--dir', target, '--version', 'v3673', 'pin.example.com']).exitCode).toBe(0)
      expect(readFileSync(join(target, '.env'), 'utf8')).toContain('ROOFTOP_VERSION=v3673\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('--no-ip-probe and explicit --ip skip external api.ipify.org lookup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-noip-'))
    try {
      const binDir = join(dir, 'bin')
      const marker = join(dir, 'curl-called')
      Bun.spawnSync(['mkdir', '-p', binDir])
      const writeBin = (name: string, body: string) => {
        const p = join(binDir, name)
        writeFileSync(p, body)
        chmodSync(p, 0o755)
      }
      writeBin('docker', '#!/bin/sh\nif [ "$1" = "compose" ] && [ "$2" = "logs" ]; then printf "https://chat.noip.dev/#owner=Key_1\\n"; fi\nexit 0\n')
      writeBin('curl', `#!/bin/sh\necho "$*" >> "${marker}"\nprintf "198.51.100.42\\n"\n`)
      writeBin('ip', '#!/bin/sh\nprintf "2: eth0 inet 10.0.1.5/24 brd 10.0.1.255 scope global eth0\\n"\n')
      writeBin('ss', '#!/bin/sh\nexit 0\n')
      writeBin('ufw', '#!/bin/sh\nexit 1\n')
      writeBin('getent', '#!/bin/sh\nprintf "198.51.100.42 STREAM chat.noip.dev\\n"\n')

      const res1 = runSh(['--dir', join(dir, 't1'), '--no-ip-probe', 'chat.noip.dev'], binDir)
      expect(res1.exitCode).toBe(0)
      expect(existsSync(marker)).toBe(false)

      const res2 = runSh(['--dir', join(dir, 't2'), '--ip', '203.0.113.55', 'chat.noip.dev'], binDir)
      expect(res2.exitCode).toBe(0)
      expect(existsSync(marker)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('deploy/docker-compose.yml and installer compose forward all documented optional env vars', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-envvars-'))
    try {
      const target = join(dir, 'envcheck')
      expect(runSh(['--dry-run', '--dir', target, 'env.example.com']).exitCode).toBe(0)
      const repoCompose = readFileSync(join(ROOT, 'deploy', 'docker-compose.yml'), 'utf8')
      const genCompose = readFileSync(join(target, 'docker-compose.yml'), 'utf8')
      for (const envVar of [
        'ROOFTOP_METRICS_MODE',
        'ROOFTOP_TRANSLATE_URL',
        'ROOFTOP_TRANSLATE_KEY',
        'ROOFTOP_CLAMD',
        'ROOFTOP_ADMIN_KEY',
        'ROOFTOP_PASSWORD',
        'ROOFTOP_MEDIA_REGION',
        'ROOFTOP_MEDIA_REGIONS',
        'ROOFTOP_PLACE_HOSTS',
      ]) {
        expect(repoCompose).toContain(envVar)
        expect(genCompose).toContain(envVar)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('fresh live install pre-generates ROOFTOP_ADMIN_KEY in 0600 .env without reading secrets from container logs, and Caddy strips country headers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-secretfree-'))
    try {
      const binDir = join(dir, 'bin')
      Bun.spawnSync(['mkdir', '-p', binDir])
      const writeBin = (name: string, body: string) => {
        const p = join(binDir, name)
        writeFileSync(p, body)
        chmodSync(p, 0o755)
      }
      writeBin(
        'docker',
        `#!/bin/sh
if [ "$1" = "info" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "version" ]; then echo "Docker Compose version v2.30.0"; exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "ps" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "pull" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "up" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "logs" ]; then
  printf '  My server\n  Kept in /data\n  Nobody runs this server yet. Claim ownership using the configured ROOFTOP_ADMIN_KEY at https://secretfree.dev/#owner=<key>\n'
  exit 0
fi
exit 0
`,
      )
      writeBin('curl', '#!/bin/sh\nexit 1\n')
      writeBin('ss', '#!/bin/sh\nexit 0\n')
      writeBin('ufw', '#!/bin/sh\nexit 1\n')
      writeBin('getent', '#!/bin/sh\nexit 1\n')

      const target = join(dir, 'secretfree')
      const res = runSh(['--no-ip-probe', '--dir', target, 'secretfree.dev'], binDir)
      expect(res.exitCode).toBe(0)
      const envText = readFileSync(join(target, '.env'), 'utf8')
      const m = envText.match(/^ROOFTOP_ADMIN_KEY=([A-Za-z0-9_-]{16,})$/m)
      expect(m).not.toBeNull()
      expect(statSync(join(target, '.env')).mode & 0o777).toBe(0o600)
      const out = res.stdout.toString('utf8')
      expect(out).toContain(`rooftop://secretfree.dev/#owner=${m![1]}`)
      expect(out).toContain(`https://secretfree.dev/#owner=${m![1]}`)

      for (const caddy of [readFileSync(join(ROOT, 'deploy', 'Caddyfile'), 'utf8'), readFileSync(join(target, 'Caddyfile'), 'utf8')]) {
        expect(caddy).toContain('header_up -CF-Connecting-IP')
        expect(caddy).toContain('header_up -CF-IPCountry')
        expect(caddy).toContain('header_up -X-Country-Code')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('.dockerignore does not block assets required by deploy/Dockerfile and web build', () => {
    const dockerignore = readFileSync(join(ROOT, '.dockerignore'), 'utf8')
    const dockerfile = readFileSync(join(ROOT, 'deploy', 'Dockerfile'), 'utf8')
    expect(dockerfile).toContain('COPY --from=builder /app/LICENSES /usr/local/share/doc/rooftop/LICENSES')
    expect(existsSync(join(ROOT, 'LICENSES/OFL-1.1.txt'))).toBe(true)
    const ignoredLines = dockerignore.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    expect(ignoredLines).not.toContain('LICENSES')
    expect(ignoredLines).not.toContain('LICENSES/')
    expect(ignoredLines).not.toContain('clients/web')
  })

  test('--local detects primary non-loopback LAN IPv4 for Docker WebRTC ICE instead of dead 127.0.0.1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-install-lan-'))
    try {
      const binDir = join(dir, 'bin')
      const target = join(dir, 'local')
      Bun.spawnSync(['mkdir', '-p', binDir])
      const fakeIp = join(binDir, 'ip')
      writeFileSync(fakeIp, '#!/bin/sh\nif [ "$1" = "-4" ] && [ "$2" = "route" ]; then echo "1.1.1.1 via 192.168.1.1 dev eth0 src 192.168.1.42 uid 1000"; exit 0; fi\nexit 1\n')
      chmodSync(fakeIp, 0o755)
      const res = runSh(['--dry-run', '--local', '--dir', target], binDir)
      expect(res.exitCode).toBe(0)
      const envTxt = readFileSync(join(target, '.env'), 'utf8')
      expect(envTxt).toContain('ROOFTOP_MEDIA_IP=192.168.1.42\n')
      expect(envTxt).not.toContain('ROOFTOP_MEDIA_IP=127.0.0.1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
