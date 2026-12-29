import { describe, expect, test } from 'bun:test'
import { clearScript, sshArgs, TELL_TIMEOUT_MS } from './desktop-far.mjs'

describe('desktop-far remote teardown', () => {
  test('Windows cleanup avoids WMI Get-CimInstance and stops scheduled tasks before unregistering', () => {
    const script = clearScript('C:\\Users\\tester\\rooftop-essai.exe', true)
    expect(script).not.toContain('Get-CimInstance')
    expect(script).toContain('Get-Process -Name "rooftop-essai"')
    expect(script).toContain('Stop-Process -Force')
    expect(script).toContain('Stop-ScheduledTask')
    expect(script).toContain('Unregister-ScheduledTask')
    expect(script.indexOf('Stop-ScheduledTask')).toBeLessThan(script.indexOf('Unregister-ScheduledTask'))
  })

  test('macOS/Linux cleanup keeps exact binary pkill', () => {
    const script = clearScript('/Users/someone/.cache/rooftop-essai/rooftop-essai', false)
    expect(script).toBe("pkill -x 'rooftop-essai'; rm -rf /tmp/rooftop-test-*")
  })

  test('SSH args include bounded connect and keepalive timeouts', () => {
    const args = sshArgs(['-p', '2222', 'me@127.0.0.1'], 'echo ok')
    expect(args).toContain('ConnectTimeout=10')
    expect(args).toContain('ServerAliveInterval=10')
    expect(args).toContain('ServerAliveCountMax=2')
    expect(args.at(-1)).toBe('echo ok')
    expect(TELL_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000)
    expect(TELL_TIMEOUT_MS).toBeLessThanOrEqual(60_000)
  })
})
