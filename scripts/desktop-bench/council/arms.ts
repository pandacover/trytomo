import { createComputerTask } from '../../../src/main/computer/run'

// Current controls exercise the application directly.
// Only the historical loader can construct A or B.
export type Arm = 'A' | 'B' | 'C'

export function createArmTask(arm: Arm, instruction: string) {
  if (arm !== 'C') throw new Error('Use the pinned source for the historical comparison.')
  return createComputerTask(instruction, { desktopMode: 'minimal' })
}
