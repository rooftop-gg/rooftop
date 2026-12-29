import { expect, test } from 'bun:test'
import { moved, over } from '../tools/design-debt'
import { chains, countPieces, handMade, PIECES } from '../tools/pieces-debt'

const found = (rust: string) => chains(rust).map(handMade).filter(Boolean)

test('no desktop screen gains a cross, a window frame or a button drawn by hand (take it from clients/desktop/src/ui/pieces)', () => {
  expect(over(countPieces(), PIECES, 'tools/pieces-debt.ts')).toEqual([])
})

test('what counts as drawn by hand', () => {
  expect(found('div().id("a").hover(|s| s.bg(t.c(t.s3))).flex().items_center().justify_center().child(icon("x", 14., t.c(t.t2)))')).toEqual(['cross'])
  expect(found('div().id("a").hover(f).flex().items_center().justify_center().child(icon("copy", 14., c))')).toEqual(['button'])
  expect(found('div().id("a :)").bg(t.btn_pri_bg()).hover(f).flex().items_center().font_weight(b).child(w.t("Oui", "Yes"))')).toEqual(['button'])
  expect(found('div().w(px(w.min(max_w))).bg(t.c(t.s1)).border_1().shadow(t.floating_shadow()).child(head)')).toEqual(['frame'])
  expect(found('div() // piece-ok: the stream is on air\n.id("a").hover(f).flex().items_center().justify_center().child(icon("x", 14., c))')).toEqual([])
  // A row of a list, a piece, a sign alone: not one of them.
  expect(found('div().id("row").px_3().hover(f).flex().items_center().child(avatar).child(name)')).toEqual([])
  expect(found('icon_button("a", 28., icon("x", 14., c), h).on_click(f); div().flex().items_center().child(icon("x", 9., c))')).toEqual([])
})

test('a file renamed or split takes its allowance along, and the total never grows', () => {
  const before = { 'a.rs': 5, 'b.rs': 1 }
  expect(moved({ 'c.rs': 5, 'b.rs': 1 }, before, 'a.rs', ['c.rs'])).toEqual({ 'b.rs': 1, 'c.rs': 5 })
  expect(moved({ 'a.rs': 2, 'c.rs': 2 }, before, 'a.rs', ['c.rs'])).toEqual({ 'a.rs': 2, 'b.rs': 1, 'c.rs': 2 })
  expect(() => moved({ 'c.rs': 6 }, before, 'a.rs', ['c.rs'])).toThrow('6 now, at most 5')
  expect(() => moved({ 'd.rs': 1 }, before, 'c.rs', ['d.rs'])).toThrow('no allowance')
  expect(over({ 'new.rs': 1 }, PIECES, 'tools/pieces-debt.ts')[0]).toContain('bun tools/pieces-debt.ts move <old path> new.rs')
})
