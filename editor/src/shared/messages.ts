// Messages between the extension and the webviews.
// Rule: the extension owns all state. Webviews send actions; the extension sends back the whole session.
import type { Anchor, LessonNavigation, Mode, Session } from './types';

/** webview → extension */
export type ToExt =
  | { type: 'ready' }
  /** branch: true only when the user explicitly opens a side lesson; otherwise the chat just continues */
  | { type: 'send'; text: string; selection?: Anchor; branch?: boolean }
  | { type: 'returnToParent' }
  | { type: 'openChild'; id: string }
  | { type: 'refreshLesson' }
  | { type: 'stop' }
  /** The completed lesson's quiz: answer it, ask for a hint, or skip it */
  | { type: 'answer'; text: string }
  | { type: 'hint' }
  | { type: 'skipQuestion' }
  /** open VS Code's diff view for one file the agent changed in a message */
  | { type: 'viewDiff'; turn: number; file: string }
  /** start the offered lesson (optionally at a given step); exit clears every highlight */
  | { type: 'startLesson'; index?: number }
  | { type: 'exitLesson' }
  | { type: 'finishLesson' }
  | { type: 'openStep'; index: number }
  /** Next (+1) / Back (-1) through the walkthrough */
  | { type: 'stepBy'; delta: number }
  /** hover (open: false) highlights only if the file is visible; click (open: true) opens it */
  | { type: 'hoverAnchor'; anchor?: Anchor; open?: boolean }
  /** a file reference in a reply, e.g. "shop/orders.py" or "shop/orders.py:14" */
  | { type: 'openRef'; ref: string }
  | { type: 'replay' }
  /** light up a message's flow / connections in the code (all of it, or one stop), or turn the highlights off */
  | { type: 'showTrail'; turn: number; index?: number }
  | { type: 'hideTrail' }
  | { type: 'setMode'; mode: Mode }
  /** open the changed file itself (not the diff) */
  | { type: 'openFile'; file: string }
  /** move the Guide into an editor tab you can drag to any side */
  | { type: 'openTab' }
  | { type: 'openCity' }
  | { type: 'openMap' }
  /** write a markdown summary of the session to a file the user picks (never inside the workspace) */
  | { type: 'saveNotes' }
  | { type: 'newSession' };

export type BuddyMood = 'idle' | 'point' | 'cheer' | 'worry' | 'think';

export type Meta = {
  /** false when ./agent can't be found; the panel then shows how to set groundwork.agentPath */
  agentFound: boolean;
  agentPath: string;
};

/** extension → webviews */
export type ToPanel =
  | { type: 'state'; session: Session; meta: Meta; navigation?: LessonNavigation }
  | { type: 'buddy'; mood: BuddyMood; text: string }
  | { type: 'reward'; points: number; reason: string };
