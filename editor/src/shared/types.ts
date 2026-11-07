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
};

// ---- mirrors of agent_core side files ----

/** steps.json, written by agent_core/tutor.py */
export type Walkthrough = {
  turn: number;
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

// ---- the game ----

export type BuildingSize = 'kiosk' | 'small' | 'full' | 'landmark';

export type Building = {
  id: string;
  district: string;
  size: BuildingSize;
  kind: 'building' | 'tree';
  turn: number;
  label: string;
  onFire?: boolean;
};

export type CityEvent = { turn: number; points: number; text: string };

export type Mode = 'lenient' | 'strict';

export type Session = {
  id: string;
  messages: ChatMessage[];
  turns: number;
  walkthrough?: Walkthrough;
  currentStep: number;
  profile: Profile;
  city: Building[];
  feed: CityEvent[];
  points: number;
  mode: Mode;
  busy: boolean;
  status?: string;
  error?: string;
};
