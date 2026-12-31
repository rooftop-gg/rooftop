import type { MlsServerOp } from '../../../../shared/mls'

/**
 * What the call heard of the server, for the error reports: counts and durations, never an id nor a key. The desktop app
 * says the same (`ServerWord` in rooftop-rtc/src/livekit_client/e2ee.rs).
 */
export class ServerWord {
  /** Times the connection came back during this call. */
  private backs = 0
  /** Since the last of them: when it was, what the server said, and how many times it said where the group stands. */
  private backAt: number | null = null
  private said = 0
  private states = 0
  /** When it last said anything, and when new keys were last put in place. */
  private wordAt: number | null = null
  private keysAt: number | null = null

  constructor(private readonly openedAt: number) {}

  back(now: number): void {
    this.backs += 1
    this.backAt = now
    this.said = 0
    this.states = 0
  }

  heard(now: number, op: MlsServerOp): void {
    this.said += 1
    this.wordAt = now
    if (op.op === 'state') this.states += 1
  }

  newKeys(now: number): void {
    this.keysAt = now
  }

  /**
   * `standing` is where the handshake stood when it went wrong, before the call asked for new keys. The numbers come after
   * « more: », so that the same reason is not sent again for having other ones.
   */
  report(reason: string, standing: string, now: number): string {
    const ago = (at: number | null): string => at === null ? 'never' : `${Math.round(now - at)}ms`
    return `${reason} more: ${standing} back=${ago(this.backAt)} said=${this.said} states=${this.states} backs=${this.backs} open=${Math.round((now - this.openedAt) / 1000)}s word=${ago(this.wordAt)} keys=${ago(this.keysAt)}`
  }
}
