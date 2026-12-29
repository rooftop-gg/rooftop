/** The moderation log as people read it: one card a line, its time, who did it in bold, what, where, and why. */
import type { ModLogEntry } from '../../../../shared/protocol'
import { t, tr } from '../../words'
import { make } from '../core'
import { dayName, stamp } from '../index'

export function modLogList(entries: readonly ModLogEntry[], withRoom: boolean): HTMLElement {
  const list = make('div', 'audit-log-list')
  for (const one of entries.slice(0, 100)) {
    const row = make('div', 'audit-log-row')
    const main = make('div', 'audit-log-main')
    const sentence = t.modLogLine(one.actorName, one.action, one.targetName ?? '', one.detail ?? '')
    const text = make('span', 'audit-log-text')
    text.append(make('b', '', one.actorName), sentence.slice(one.actorName.length))
    main.append(make('time', 'audit-log-time', `${dayName(one.at)} ${stamp(one.at)}`), text)
    if (withRoom && one.roomName) main.append(make('span', 'audit-log-room', `#${one.roomName}`))
    row.append(main)
    if (one.reason) row.append(make('div', 'audit-log-reason', `${tr('Raison', 'Reason')} : ${one.reason}`))
    list.append(row)
  }
  return list
}
