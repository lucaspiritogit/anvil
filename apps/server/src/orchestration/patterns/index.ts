import type { CrewPattern } from '@anvil/protocol/crews'
import type { CrewPatternRunner } from '../engine'
import { singlePattern } from './single'

const unavailable = (pattern: CrewPattern): CrewPatternRunner => ({
  start() { throw new Error(`The ${pattern} pattern is not available yet`) },
  onWorkerFinished() {}
})

export const CREW_PATTERN_RUNNERS: Record<CrewPattern, CrewPatternRunner> = {
  single: singlePattern,
  'builder-verifier': unavailable('builder-verifier'),
  lanes: unavailable('lanes'),
  'best-of-n': unavailable('best-of-n'),
  council: unavailable('council'),
  'super-team': unavailable('super-team')
}
