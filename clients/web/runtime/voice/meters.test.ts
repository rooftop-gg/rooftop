import { expect, test } from 'bun:test'
import { createWebAutoGateState, stepWebAutoGate } from './meters'

test('web auto-gate adapts to steady non-speech noise without locking out quiet speakers or cutting sustained speech', () => {
  const st = createWebAutoGateState()
  let now = 1000

  // 1. Steady -32 dBFS non-speech fan/HFP noise for 1.5 s lifts the floor and closes/keeps the gate shut.
  for (let i = 0; i < 80; i += 1) {
    stepWebAutoGate(st, -32, false, true, -50, false, now)
    now += 20
  }
  expect(st.autoFloorDb).toBeGreaterThanOrEqual(-34)
  expect(st.gateOpen).toBe(false)

  // 2. Quiet speaker at -26 dBFS WITH speech spectrum still opens the gate (ceiling capped at -34 dBFS for speech).
  stepWebAutoGate(st, -26, true, true, -50, false, now)
  now += 20
  const opened = stepWebAutoGate(st, -26, true, true, -50, false, now)
  expect(opened).toBe(true)

  // 3. Sustained speech held > 1.5 s freezes the floor and NEVER closes the gate on itself.
  const floorAtStart = st.autoFloorDb
  for (let i = 0; i < 80; i += 1) {
    now += 20
    expect(stepWebAutoGate(st, -26, true, true, -50, false, now)).toBe(true)
  }
  expect(st.autoFloorDb).toBe(floorAtStart)
})
