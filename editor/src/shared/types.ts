// THE CONTRACT between the extension and its two webviews (guide panel, city tab).
// The agent's side files (STATE_DIR/groundwork_<session>/*.json) are mirrored by Walkthrough, Profile and AgentEvent;
// if you change what agent_core writes, update these too.

/** Lines in one file, 1-based and inclusive. `file` is relative to the workspace root, with forward slashes. */
export type Anchor = { file: string; start: number; end: number; symbol?: string };

/** A sentence tied to the code it talks about. `pin` is the number shown in the editor gutter. */
export type Segment = { text: string; anchor?: Anchor; pin?: number };

/** What the editor highlights: sentences with anchors, and a path for the animated trace. */
export type Walk = { segments: Segment[]; trace: Anchor[] };

export type FollowUp = {
  id: string;
  question: string;
  selection?: Anchor;
  color: string;
  answer: Segment[];
  quality: 'vague' | 'ok' | 'specific';
  pending?: boolean;
};

export type ChatMessage = {
  id: string;
  role: 'user' | 'agent';
  text: string;
  turn: number;
  pending?: boolean;
  selection?: Anchor;
  /** user messages that answered Pip's question: how the answer was judged */
  grade?: 'correct' | 'partly' | 'wrong';
};

/** A file the agent changed in one message, for the Changes card and "View diff". */
export type FileChange = { file: string; added: number; removed: number };

/** What the agent did in one message (from events.jsonl), for the "Looked at … · changed …" line. */
export type TurnInfo = {
  files_read: string[];
  files_changed: string[];
  tests?: string;
  tests_ok?: boolean;
  before?: string;
  after?: string;
  /** the Tutor's 1-2 sentence summary of the reply, shown first */
  summary?: string;
};

// ---- mirrors of agent_core side files ----

/** steps.json, written by agent_core/tutor.py */
export type Walkthrough = {
  turn: number;
  /** the answer in 1-2 sentences, shown first */
  summary?: string;
  /** the one question for the user (the reply's own closing question, or a check) */
  question?: string;
  /** empty when a lesson isn't worth it */
  steps: { title: string; text: string; anchor: Anchor }[];
  check_question: string;
  minutes: number;
};

/** profile.json, written by agent_core/persona.py */
export type Profile = {
  persona?: 'beginner' | 'engineer' | 'vibe_coder';
  confidence?: number;
  off_limits?: string[];
  signals?: string[];
  notes?: string[];
  intents?: Record<string, number>;
  checks?: Record<string, number>;
};

/** one line of events.jsonl, written by agent_core/main.py */
export type AgentEvent = {
  t: number;
  kind: 'turn';
  turn: number;
  persona?: string | null;
  intent?: string | null;
  edited: boolean;
  previous_check: 'correct' | 'partly' | 'wrong' | 'not_answered' | 'none';
  files_read: string[];
  files_changed: string[];
  tests: { target: string; ok: boolean; passed: number; failed: number; summary: string }[];
  refused: string[];
  asked_question: boolean;
  seconds: number;
};

/** codemap.json, written by agent_core/cartographer.py */
export type CodeMap = {
  files: Record<string, { functions: { name: string; kind: string; start: number; end: number; calls: string[] }[]; visits: number; changed?: number }>;
  edges: { from: string; to: string }[];
};

/** one line of mayor.jsonl, written by agent_core/mayor.py */
export type MayorNote = { turn: number; building_name: string; headline: string; kind?: BuildingKind };

/** one line of editor_events.jsonl, written by the extension (what the user did in the editor before a message) */
export type EditorEvent = {
  turn: number;
  files: { file: string; seconds: number }[];
  debug_sessions: number;
  debug_seconds: number;
  selections: Anchor[];
  /** the user pressed Skip on Pip's question for this message */
  skipped_question?: boolean;
};

// ---- the game ----

/**
 * What the Mayor can build. Keep in sync with KINDS in agent_core/mayor.py. The Mayor picks the one that fits the
 * topic of an exchange (error handling → lighthouse, data → library, web → windmill, ...); the webview draws each.
 */
export const KINDS = [
  'cottage', 'bakery', 'tower', 'lighthouse', 'windmill', 'clocktower',
  'library', 'fountain', 'park', 'observatory', 'castle', 'greenhouse',
] as const;
export type BuildingKind = (typeof KINDS)[number];

/** How well the exchange went: kiosk (tried) < small (partly) < full (got it, or a tested fix) < landmark (3 in a row) */
export type BuildingSize = 'kiosk' | 'small' | 'full' | 'landmark';

/** One building per exchange: what you asked, what you answered. The Mayor chooses the kind; rules choose the size. */
export type Building = {
  id: string;
  kind: BuildingKind;
  size: BuildingSize;
  turn: number;
  /** the Mayor's name for it, e.g. "Payment Error Lighthouse" */
  label: string;
  /** the Mayor's headline for the exchange */
  story?: string;
  onFire?: boolean;
};

/** `news` items are the Mayor's headlines (no points) */
export type CityEvent = { turn: number; points: number; text: string; news?: boolean };

export type Mode = 'lenient' | 'strict';

export type LessonNavigation = {
  parent?: { id: string; title: string; step: number; total: number };
  title: string;
  children: { id: string; title: string }[];
  canBranch: boolean;
};

export type Session = {
  id: string;
  messages: ChatMessage[];
  turns: number;
  walkthrough?: Walkthrough;
  /** offered: a card you can start; active: stepping through it (highlights on); closed: a small chip to reopen */
  lesson?: 'offered' | 'active' | 'closed';
  currentStep: number;
  /** Set only by Finish lesson, scoped to this walkthrough's turn. */
  completedLessonTurn?: number;
  /** Shared files changed since this lesson was generated; old highlights and quiz are paused. */
  staleLessonFiles?: string[];
  profile: Profile;
  codemap?: CodeMap;
  /** per message: what the agent looked at and changed, and the per-file changes */
  turnInfo: Record<number, TurnInfo>;
  changes: Record<number, FileChange[]>;
  /** Quiz for this turn, kept hidden until the matching lesson is explicitly completed. */
  pending?: { turn: number; question: string };
  city: Building[];
  feed: CityEvent[];
  points: number;
  mode: Mode;
  busy: boolean;
  status?: string;
  error?: string;
};
