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
  /** how the agent answered this message (from events.jsonl), shown as a row of chips so the persona is visible */
  persona?: string | null;
  intent?: string | null;
  refused?: string[];
  /** the check question this reply ended with, if any */
  question?: string;
};

// ---- mirrors of agent_core side files ----

/** Places in the code to light up for a flow, a set of connections, or one location. */
export type TrailKind = 'flow' | 'links' | 'where' | 'none';
export type TrailItem = { label: string; anchor: Anchor };
export type Trail = { kind: Exclude<TrailKind, 'none'>; items: TrailItem[] };

/** steps.json, written by agent_core/tutor.py */
export type Walkthrough = {
  turn: number;
  /** the answer in 1-2 sentences, shown first */
  summary?: string;
  /** the one question for the user (the reply's own closing question, or a check) */
  question?: string;
  /** empty when a lesson isn't worth it */
  steps: { title: string; text: string; anchor: Anchor }[];
  /** the person asked to SEE how things run (flow), connect (links) or where one thing is (where); needs no lesson */
  show?: TrailKind;
  trail?: TrailItem[];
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
  tests: { target: string; ok: boolean; passed: number; failed: number; summary: string; revision?: number }[];
  refused: string[];
  asked_question: boolean;
  seconds: number;
  revision?: number;
  // ---- understanding-vs-cost inputs (docs/metrics.md); absent in events logged before them ----
  /** prompting usage per role (persona, fixer, reviewer); never the tutor or Mayor */
  tokens?: Record<string, { in: number; out: number; cost_usd_est?: number }>;
  tokens_in?: number;
  tokens_out?: number;
  /** estimate from PRICES_PER_1M_USD in agent_core/config.py */
  cost_usd_est?: number;
  /** AI-written lines per file, counted by the edit tools */
  ai_lines_changed?: Record<string, { added: number; removed: number }>;
  specificity?: Specificity;
  prompt_chars?: number;
  pasted_code_lines?: number;
};

export const SPEC_FEATURES = ['names_real_symbol', 'has_error', 'expected_vs_actual', 'has_hypothesis', 'has_constraint'] as const;
export type SpecFeature = (typeof SPEC_FEATURES)[number];
/** written by agent_core/specificity.py */
export type Specificity = { score: number } & Record<SpecFeature, boolean>;

/** one entry of history.json, written by agent_core/state.py */
export type HistoryTurn = { user: string; reply: string; notes?: { files_read?: string[]; files_changed?: string[]; tests?: { summary?: string; ok?: boolean }[] }; t?: number };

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
  /** the game mode when this message was sent, so switching modes never re-scores the past */
  mode?: Mode;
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
  /** top-level folder of the file this exchange was about: the district it is built in */
  district: string;
  /** share of this exchange's AI lines that are understood (undefined when it changed no code) */
  coverage?: number;
  /** AI code nobody has checked yet: drawn with scaffolding */
  scaffolding?: boolean;
  /** 0-1: lit windows */
  occupancy: number;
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
  /** per message: the flow / connections / location the editor can light up (no lesson needed) */
  trails?: Record<number, Trail>;
  /** which message's trail is lit in the editor right now, and which stop (if one is singled out) */
  litTrail?: { turn: number; index?: number };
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
  /** correct check answers in a row */
  streak?: number;
  /** understanding vs cost, from src/game/metrics.ts */
  metrics?: Metrics;
  points: number;
  mode: Mode;
  busy: boolean;
  status?: string;
  error?: string;
};

// ---- understanding vs cost (src/game/metrics.ts, docs/metrics.md) ----

export type MetricKey = 'population' | 'treasury' | 'efficiency' | 'approval' | 'pollution';

/** One user message, with the running totals after it. */
export type TurnMetric = {
  turn: number;
  linesChanged: number;
  /** running totals after this turn */
  changed: number;
  understood: number;
  coverage: number | null;
  debt: number;
  cost: number;
  costPerUnderstood: number | null;
  /** this turn only */
  costTurn: number;
  tokensIn: number;
  tokensOut: number;
  specificity: number | null;
};

export type Mover = { turn: number; text: string; delta?: string; good?: boolean };

export type Tip = {
  id: 'new-chat' | 'specificity' | 'paste' | 'cheap-model' | 'walkthrough';
  metric: MetricKey;
  title: string;
  body: string;
  /** e.g. the user's own last prompt, rewritten */
  example?: string;
  action?: { label: string; message: 'saveNotes' | 'startLesson' };
};

export type Metrics = {
  changed: number;
  understood: number;
  coverage: number | null;
  debt: number;
  cost: number;
  costPerUnderstood: number | null;
  specificity: { mean: number | null; trend: number | null; n: number; missing: Record<SpecFeature, number> };
  series: TurnMetric[];
  moved: Record<MetricKey, Mover[]>;
  files: { file: string; lines: number; understood: number }[];
  districts: Record<string, { lines: number; debt: number }>;
  budget: Record<string, { in: number; out: number; cost: number }>;
  /** 0 dirt, 1 paved, 2 paved + power lines */
  roadTier: 0 | 1 | 2;
  approvalLow: boolean;
  tips: Tip[];
};
