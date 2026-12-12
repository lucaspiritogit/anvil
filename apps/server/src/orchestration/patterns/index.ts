import type { CrewPattern } from '@anvil/protocol/crews'
import type { CrewPatternRunner } from '../engine'
import { singlePattern } from './single'
import { builderVerifierPattern } from './builder-verifier'
import { bestOfNPattern } from './best-of-n'
import { lanesPattern } from './lanes'
import { councilPattern } from './council'
import { superTeamPattern } from './super-team'

export const CREW_PATTERN_RUNNERS: Record<CrewPattern, CrewPatternRunner> = {
  single: singlePattern,
  'builder-verifier': builderVerifierPattern,
  lanes: lanesPattern,
  'best-of-n': bestOfNPattern,
  council: councilPattern,
  'super-team': superTeamPattern
}
