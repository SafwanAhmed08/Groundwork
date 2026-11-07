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
export type MayorNote = { turn: number; building_name: string; headline: string };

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

/** lot: a file nobody has looked at yet; scaffold: looked at, not yet shown to be understood */
export type BuildingSize = 'lot' | 'scaffold' | 'kiosk' | 'small' | 'full' | 'landmark';

export type Building = {
  id: string;
  district: string;
  size: BuildingSize;
  kind: 'building' | 'tree';
  turn: number;
  label: string;
  /** the code file this plot stands for */
  file?: string;
  /** the Mayor's headline for the turn that built it */
  story?: string;
  onFire?: boolean;
};

/** `news` items are the Mayor's headlines (no points) */
export type CityEvent = { turn: number; points: number; text: string; news?: boolean };

export type Mode = 'lenient' | 'strict';

export type Session = {
  id: string;
  messages: ChatMessage[];
  turns: number;
  walkthrough?: Walkthrough;
  /** offered: a card you can start; active: stepping through it (highlights on); closed: a small chip to reopen */
  lesson?: 'offered' | 'active' | 'closed';
  currentStep: number;
  profile: Profile;
  codemap?: CodeMap;
  /** per message: what the agent looked at and changed, and the per-file changes */
  turnInfo: Record<number, TurnInfo>;
  changes: Record<number, FileChange[]>;
  /** Pip's open question, pinned above the input until answered or skipped */
  pending?: { turn: number; question: string };
  /** every code file in the workspace (the city's plots) */
  codeFiles: string[];
  city: Building[];
  feed: CityEvent[];
  points: number;
  mode: Mode;
  busy: boolean;
  status?: string;
  error?: string;
};
