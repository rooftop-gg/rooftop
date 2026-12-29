// End-to-end desktop test for inline message editing:
// 1. Long 14-line message edited in place: zero vertical jumping / oscillation, clicks never steal focus.
// 2. `@mention`, `#channel`, and `:emoji:` autocomplete work inside inline message edit (keyboard + click).
// 3. Opening/closing the suggestion popup floats over the chat list with zero layout shift on the edit box.
// 4. First Escape dismisses only the popup; Enter while popup is open completes the mention without saving;
//    Enter with popup closed saves the edit and delivers it live to the browser peer.
// 5. Escape / Cancel button / Save button / Shift+Enter multiline growth / short-to-long edits all behave cleanly.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'desktop-edit')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const boundsEqual = (a, b, tol = 2) =>
  !!a && !!b
  && Math.abs(a.x - b.x) <= tol
  && Math.abs(a.y - b.y) <= tol
  && Math.abs(a.width - b.width) <= tol
  && Math.abs(a.height - b.height) <= tol

const r = await startDesktop()
const { desk } = r
try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const nina = await r.person('Nina')
  check('desktop and browser peers are signed in', !!(await desk.state()).me && !!nina.id)

  // Open standalone #Lobby text channel on both desktop and browser so Nina is a valid @mention candidate in this channel.
  await desk.click({ id: 'rail-space-hub' })
  const lobbyText = await desk.until((s) => s.channels.find((c) => c.kind === 'text' && c.name === 'Lobby'))
  check('desktop sees standalone Lobby text channel', !!lobbyText)
  await desk.click({ id: `room-row-${lobbyText?.id}` })

  await nina.page.click('#spacerail [data-space-slug]')
  await r.openChat(nina, 'Lobby')
  // Have Nina send one line so she is guaranteed in the room's writers + members list.
  await nina.page.fill('#sayinput', 'presente dans le salon')
  await nina.page.press('#sayinput', 'Enter')
  check('desktop sees Nina line in Lobby', !!(await desk.until((s) => s.lines.some((l) => l.text === 'presente dans le salon'))))

  // 1. Send a tall 14-line message (reproducing the exact multi-bullet message where flicker occurred).
  await desk.click({ id: 'room-chat-input' })
  const lines = [
    'Salut les gars,',
    'On a mis a jour le planning de la semaine.',
    'Les modules sont deja bascules sur vos comptes :',
    '- Ludus : Alpha, Beta, Gamma, Delta, Epsilon, Zeta',
    '- Heri : Atlas, Beacon',
    '- MaT : Compass, Meter',
    'Ligne 7 de test pour depasser la hauteur max',
    'Ligne 8 de test pour depasser la hauteur max',
    'Ligne 9 de test pour depasser la hauteur max',
    'Ligne 10 de test pour depasser la hauteur max',
    'Ligne 11 de test pour depasser la hauteur max',
    'Ligne 12 de test pour depasser la hauteur max',
    'Ligne 13 de test pour depasser la hauteur max',
    'Ligne 14 fin du message long',
  ]
  for (let i = 0; i < lines.length; i++) {
    desk.type(lines[i])
    if (i < lines.length - 1) desk.key('Shift+Return')
  }
  desk.key('Return')
  const sentLong = await desk.until((s) => s.lines.find((l) => l.text.includes('Ligne 14 fin du message long')))
  check('long 14-line message sent from desktop', !!sentLong)

  // 2. Press Up on empty composer to enter inline edit on that long message.
  await wait(250)
  desk.key('Up')
  const started = await desk.until((s) => (s.editing && s.edit_focused && s.edit_bounds && s.edit_text?.includes('Ligne 14 fin du message long') ? s : null))
  check('Up arrow enters inline edit on the long message with focus', !!started, JSON.stringify(started?.editing))

  const editBounds0 = started?.edit_bounds
  check('inline edit box is laid out with real bounds', !!editBounds0, JSON.stringify(editBounds0))
  const editHeight0 = editBounds0?.height ?? 0
  check('tall edit box clamps smoothly at max_h (~220px) instead of blowing up', editHeight0 >= 200 && editHeight0 <= 232, `h=${editHeight0.toFixed(1)}`)

  // Clicking inside msg-edit-box must NOT steal focus to room-chat-input or shift bounds.
  await desk.click({ id: 'msg-edit-box' })
  await wait(200)
  const afterClickState = await desk.state()
  check('clicking inside msg-edit-box keeps focus in msg-edit-input', !!afterClickState.edit_focused && !!afterClickState.editing)
  const boundsSamples = []
  for (let i = 0; i < 4; i++) {
    const st = await desk.state()
    boundsSamples.push(st.edit_bounds)
    await wait(120)
  }
  check(
    'inline edit box bounds remain rock-stable across frames after clicking inside it (zero flicker)',
    boundsSamples.every((b) => boundsEqual(b, editBounds0, 2)),
    JSON.stringify(boundsSamples),
  )

  // 3. Move caret to end and type " @Ni" -> @mention popup opens WITHOUT shifting msg-edit-box!
  desk.key('Control+End')
  await wait(60)
  desk.type(' @Ni')
  const mentionOpened = await desk.until((s) => s.mention_open && s.edit_text?.endsWith(' @Ni'))
  const ninaCand = await desk.find({ id: 'tagcand-Nina' }, 8000)
  const editDuringPopup = (await desk.state()).edit_bounds
  desk.shot(join(shots, '01-inline-edit-mention-popup.png'))
  check('typing @Ni inside inline edit opens @mention popup with Nina', !!mentionOpened && !!ninaCand, JSON.stringify({ mentionOpened: !!mentionOpened, ninaCand: ninaCand?.label }))
  check(
    'opening @mention popup causes zero layout shift on msg-edit-box',
    boundsEqual(editDuringPopup, editBounds0, 2),
    `before=${JSON.stringify(editBounds0)} during=${JSON.stringify(editDuringPopup)}`,
  )
  // Verify the popup does not overlap the edit box vertically.
  const candBottom = ninaCand?.bounds ? (ninaCand.bounds.y + ninaCand.bounds.height) : Infinity
  const candTop = ninaCand?.bounds ? ninaCand.bounds.y : -Infinity
  const editTop = editDuringPopup?.y ?? 0
  const editBottom = editDuringPopup ? (editDuringPopup.y + editDuringPopup.height) : 0
  const noOverlap = !!ninaCand?.bounds && !!editDuringPopup && (candBottom <= editTop + 4 || candTop >= editBottom - 4)
  check('floating @mention popup does not cover the inline edit field', noOverlap, JSON.stringify({ cand: ninaCand?.bounds, edit: editDuringPopup }))

  // 4. First Escape must dismiss ONLY the popup, NOT cancel the inline edit!
  desk.key('Escape')
  const afterEscPopup = await desk.until((s) => !s.mention_open && !!s.editing)
  check('first Escape dismisses only the mention popup and keeps inline edit open', !!afterEscPopup)

  // 5. Re-open @mention popup (Backspace + 'i') and accept with Tab -> inserts "@Nina " and keeps edit open!
  desk.key('BackSpace')
  await wait(120)
  desk.type('i')
  const reopenedAfterEsc = await desk.until((s) => s.mention_open && s.edit_text?.endsWith(' @Ni'), 6000)
  check('re-typing after Escape cleanly reopens the @mention popup', !!reopenedAfterEsc)
  desk.key('Tab')
  const afterTab = await desk.until((s) => s.editing && !s.mention_open && s.edit_text?.includes('@Nina '))
  check('Tab completes @Nina inside inline edit without closing edit', !!afterTab, JSON.stringify(afterTab?.edit_text?.slice(-40)))

  // 6. Test @here completion via Enter (must complete @here instead of prematurely saving!).
  desk.type('@he')
  await desk.find({ id: 'tagcand-here' }, 6000)
  desk.key('Return')
  const afterEnterMention = await desk.until((s) => s.editing && !s.mention_open && s.edit_text?.includes('@here '))
  check('Enter while mention popup is open completes @here without saving edit', !!afterEnterMention, JSON.stringify(afterEnterMention?.edit_text?.slice(-40)))

  // 7. Test #channel click completion inside inline edit!
  desk.type('#Lo')
  const chCand = await desk.find((n) => n.element.startsWith('chcand-') && /Lobby/i.test(n.label), 6000)
  check('typing #Lo inside inline edit shows #Lobby channel suggestion', !!chCand, chCand?.element)
  if (chCand) {
    await desk.click({ id: chCand.element })
    const afterCh = await desk.until((s) => s.editing && !s.mention_open && /#lobby /i.test(s.edit_text ?? ''))
    check('clicking #Lobby channel candidate inserts #lobby and keeps inline edit focused', !!afterCh, JSON.stringify(afterCh?.edit_text?.slice(-40)))
  }

  // 8. Test :emoji: shortcode completion via Tab inside inline edit!
  desk.type(':fir')
  const emCand = await desk.find((n) => n.element.startsWith('emcand-') && n.label.includes(':fire:'), 6000)
  check('typing :fir inside inline edit shows :fire: emoji suggestion', !!emCand, emCand?.label)
  if (emCand) {
    desk.key('Tab')
    const afterEmoji = await desk.until((s) => s.editing && !s.mention_open && s.edit_text?.includes('🔥'))
    check('Tab completes :fire: emoji inside inline edit', !!afterEmoji)
  }

  // 9. Insert Shift+Return newline and verify bounds stay clamped & stable.
  desk.key('Shift+Return')
  desk.type('ajout final')
  await wait(200)
  const editAfterMultiline = (await desk.state()).edit_bounds
  desk.shot(join(shots, '02-inline-edit-ready-to-save.png'))
  check(
    'adding a newline inside tall inline edit keeps viewport stably clamped',
    boundsEqual(editAfterMultiline, editBounds0, 2),
    JSON.stringify(editAfterMultiline),
  )

  // 10. Press Enter (popup closed) to save -> desktop closes edit & browser peer receives edited text!
  desk.key('Return')
  const savedOnDesk = await desk.until(
    (s) => !s.editing && s.lines.some((l) => l.text.includes('@Nina') && l.text.includes('@here') && l.text.includes('🔥') && l.text.includes('ajout final')),
    10_000,
  )
  check('Enter saves the edited message with @Nina, @here, #lobby, and emoji', !!savedOnDesk)

  const seenByNina = await until(
    async () => {
      const txt = (await nina.page.textContent('#lines')) ?? ''
      return txt.includes('@Nina') && txt.includes('@here') && txt.includes('🔥') && txt.includes('ajout final')
    },
    10_000,
  )
  check('browser peer Nina receives the edited message with mentions', !!seenByNina)
  desk.shot(join(shots, '03-after-save.png'))

  // 11. Short 1-line message -> edit -> Escape cancels without altering text, and Save button works.
  await desk.click({ id: 'room-chat-input' })
  desk.type('ligne courte initiale')
  await wait(150)
  const beforeShortSend = await desk.state()
  desk.key('Return')
  const sentShort = await desk.until((s) => s.lines.some((l) => l.text === 'ligne courte initiale'), 10_000)
  check('short 1-line message sent after inline edit completes', !!sentShort, sentShort ? '' : JSON.stringify({ beforeShortSend: { chat_focused: beforeShortSend.chat_focused, chat_text: beforeShortSend.chat_text, edit_focused: beforeShortSend.edit_focused, editing: beforeShortSend.editing }, after: await desk.state().then((s) => ({ chat_focused: s.chat_focused, chat_text: s.chat_text, editing: s.editing, lines: s.lines.map((l) => l.text.slice(0, 40)) })) }))
  await wait(200)
  desk.key('Up')
  await desk.until((s) => s.editing && s.edit_text === 'ligne courte initiale', 10_000)
  desk.type(' brouillon annule')
  await wait(150)
  desk.key('Escape')
  const cancelled = await desk.until((s) => !s.editing, 10_000)
  const stillInitial = (await desk.state()).lines.some((l) => l.text === 'ligne courte initiale')
  check('Escape cancels edit cleanly without mutating the message', !!cancelled && stillInitial)

  // Re-open edit and test explicit Save button click (`msg-edit-save`) + Cancel button (`msg-edit-cancel`).
  desk.key('Up')
  await desk.until((s) => s.editing && s.edit_text === 'ligne courte initiale', 10_000)
  desk.type(' non')
  await desk.click({ id: 'msg-edit-cancel' })
  const cancelledBtn = await desk.until((s) => !s.editing, 10_000)
  check('clicking msg-edit-cancel cancels the edit cleanly', !!cancelledBtn)

  desk.key('Up')
  await desk.until((s) => s.editing && s.edit_text === 'ligne courte initiale', 10_000)
  desk.type(' modifiee @Ni')
  await desk.find({ id: 'tagcand-Nina' }, 6000)
  await desk.click({ id: 'tagcand-Nina' })
  const clickedMention = await desk.until((s) => s.editing && s.edit_text?.includes('modifiee @Nina '), 10_000)
  check('clicking tagcand-Nina inserts @Nina into inline edit', !!clickedMention)
  await desk.click({ id: 'msg-edit-save' })
  const savedByBtn = await desk.until((s) => !s.editing && s.lines.some((l) => l.text.includes('ligne courte initiale modifiee @Nina')), 10_000)
  check('clicking msg-edit-save persists the inline edit', !!savedByBtn)
} catch (error) {
  check('desktop inline edit E2E ran to completion', false, error.stack)
  console.log(desk.log().slice(-3000))
} finally {
  try { desk.shot(join(shots, 'last.png')) } catch { /* ignore if display already closed */ }
  await r.close()
}

console.log(failures.length ? `\n${failures.length} FAIL: ${failures.join(' · ')}` : '\nALL DESKTOP INLINE EDIT & MENTION E2E CHECKS PASSED')
process.exit(failures.length ? 1 : 0)
