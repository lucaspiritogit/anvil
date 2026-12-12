import type { CrewPatternRunner } from '../engine'
import { buildVerifyFinished, builderRecipients, restartCycle } from './builder-verifier'
import { councilFinished, startCouncil } from './council'

/** Super team: council → builder + verifier → reviewers, each stage decided by code. */
export const superTeamPattern: CrewPatternRunner = {
  start: startCouncil,
  async onWorkerFinished(context, crew, worker, exit) {
    if (await councilFinished(context, crew, worker, exit)) return
    await buildVerifyFinished(context, crew, worker, exit)
  },
  recipients: builderRecipients,
  onUserMessage: restartCycle
}
