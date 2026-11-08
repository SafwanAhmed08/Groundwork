import type { Session } from './types';

/** Closing a lesson or reaching its last step is not completion. */
export function quizReady(s: Session): boolean {
  return !!s.pending && !s.busy && !s.staleLessonFiles?.length && !!s.walkthrough?.steps.length
    && s.walkthrough.turn === s.pending.turn && s.completedLessonTurn === s.pending.turn;
}
