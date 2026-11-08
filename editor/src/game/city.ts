// The game. Every exchange (what you asked or answered, and Pip's reply) builds one building in your town.
//   WHAT gets built: the Mayor, an observer agent that reads the exchange, picks the kind that fits the topic
//                    (mayor.jsonl). If it didn't run, a kind is picked from what the exchange was about.
//   HOW BIG: fixed rules from how it went (below), so points and sizes stay fair and predictable. An exchange that
//            changed code is sized by its coverage (metrics.ts): the share of its AI lines you have shown you
//            understand, so it grows when you later pass a check on that code. Unchecked AI code is scaffolding.
//   WHERE:   in the district (top-level folder) of the file the exchange was about.
//   MODES:   neither mode ever blocks a message or forces an answer. Strict only raises the stakes (MODE_RULES):
//                                     LENIENT              STRICT
//              right answer           +40                  +80
//              partly right           +20                  +10
//              wrong answer           +10 (you tried)      0
//              3 right in a row       landmark +30         landmark +60
//              skip / move on         nothing              if that exchange CHANGED CODE: its building catches fire
//                                                          (a question about something you only read never burns)
//              fire out               -                    next right answer puts out the oldest fire, +25
//            The mode that counts is the one set when the message was sent (recorded per message), so switching
//            modes never re-scores the past.
// Everything is a pure function of the side files (events.jsonl, editor_events.jsonl, mayor.jsonl), so the town can
// be rebuilt any time and always agrees with what happened. Tune the numbers here.
import type { AgentEvent, Building, BuildingKind, BuildingSize, CityEvent, EditorEvent, MayorNote, Mode } from '../shared/types';
import { KINDS } from '../shared/types';
import { district, turnCoverage, understanding } from './metrics';

/** What an answer to Pip's check is worth, and whether skipping a check on changed code starts a fire. */
export const MODE_RULES: Record<Mode, { correct: number; partly: number; wrong: number; streak: number; fires: boolean }> = {
  lenient: { correct: 40, partly: 20, wrong: 10, streak: 30, fires: false },
  strict: { correct: 80, partly: 10, wrong: 0, streak: 60, fires: true },
};

export const POINTS = {
  fixedTested: 30,
  fixedUntested: 15,
  explored: 5,
  fireOut: 25,
  /** a file you read on your own for at least 30 s (first time per file) */
  selfExplored: 3,
  /** a debugger run of at least 20 s before asking */
  debugged: 5,
};

const OCCUPANCY: Record<BuildingSize, number> = { kiosk: 0.25, small: 0.5, full: 0.85, landmark: 1 };

/** Only source code counts as "exploring"; READMEs, data and config files don't. */
const CODE = /\.(py|pyi|ts|tsx|js|jsx|mjs|go|rs|java|kt|rb|php|cs|swift|vue|svelte|sql)$/i;
export const isCode = (file: string) => CODE.test(file);

/** Used only when the Mayor didn't run: a sensible kind for what the exchange was about. */
function fallbackKind(e: AgentEvent): BuildingKind {
  if (e.edited) return 'tower';
  if (e.intent === 'hints' || e.intent === 'review_attempt') return 'library';
  if (e.intent === 'explain') return 'windmill';
  return KINDS[e.turn % KINDS.length];
}

export function computeCity(
  events: AgentEvent[],
  mode: Mode,
  editorEvents: EditorEvent[] = [],
  mayor: MayorNote[] = [],
): { buildings: Building[]; feed: CityEvent[]; points: number; streak: number } {
  const feed: CityEvent[] = [];
  const buildings: Building[] = [];
  const notes = new Map(mayor.map((n) => [n.turn, n]));
  let points = 0;
  let streak = 0;

  const award = (turn: number, pts: number, text: string) => {
    points += pts;
    feed.push({ turn, points: pts, text });
  };
  const byTurn = (turn: number) => buildings.find((b) => b.turn === turn);
  const burn = (b: Building | undefined, turn: number, why: string) => {
    if (!b || b.onFire) return;
    b.onFire = true;
    feed.push({ turn, points: 0, text: `${why}: ${b.label} is on fire` });
  };
  const putOut = (turn: number) => {
    const burning = buildings.find((b) => b.onFire);
    if (!burning) return;
    burning.onFire = false;
    award(turn, POINTS.fireOut, `Fire's out at ${burning.label}`);
  };

  const turns = events.filter((e) => e.kind === 'turn');
  const coverage = turnCoverage(understanding(turns));

  // The mode each message was sent in (older sessions didn't record it: they use the current mode).
  const modes = new Map<number, Mode>();
  for (const ev of editorEvents) if (ev.mode && !ev.skipped_question) modes.set(ev.turn, ev.mode);
  const rulesAt = (turn: number) => MODE_RULES[modes.get(turn) ?? mode];
  const changedCode = (ev: AgentEvent) => ev.edited && ev.files_changed.some(isCode);

  // Questions the user skipped with the Skip button (the exchange that asked it is the one before the next message),
  // with the mode they were in when they skipped.
  const skipped = new Map<number, Mode>();
  for (const ev of editorEvents) if (ev.skipped_question) skipped.set(ev.turn - 1, ev.mode ?? mode);

  // What the user did on their own in the editor before each message.
  const seenFiles = new Set<string>();
  for (const ev of editorEvents) {
    for (const f of ev.files) {
      if (f.seconds < 30 || seenFiles.has(f.file) || !isCode(f.file)) continue;
      seenFiles.add(f.file);
      award(ev.turn, POINTS.selfExplored, `Read ${f.file} on your own`);
    }
    if (ev.debug_sessions > 0 && ev.debug_seconds >= 20) award(ev.turn, POINTS.debugged, 'Used the debugger before asking');
  }

  turns.forEach((e, i) => {
    const prev = i > 0 ? turns[i - 1] : undefined;
    let size: BuildingSize | undefined;

    // How did the user do on Pip's last question?
    if (prev?.asked_question) {
      const rules = rulesAt(e.turn);
      if (e.previous_check === 'correct') {
        streak += 1;
        award(e.turn, rules.correct, 'Answered the check question');
        size = streak % 3 === 0 ? 'landmark' : 'full';
        if (streak % 3 === 0) award(e.turn, rules.streak, '3 right in a row: a landmark');
        putOut(e.turn);
      } else if (e.previous_check === 'partly') {
        streak = 0;
        award(e.turn, rules.partly, 'Partly right');
        size = 'small';
      } else if (e.previous_check === 'wrong') {
        streak = 0;
        award(e.turn, rules.wrong, rules.wrong ? 'Not quite, but you tried' : 'Not quite');
        size = 'kiosk';
      } else if (e.previous_check === 'not_answered' && rules.fires && changedCode(prev)) {
        // Strict, and the exchange changed code: moving on without answering burns it. Never for a plain question.
        streak = 0;
        burn(byTurn(prev.turn), e.turn, 'Moved on without answering');
      }
    }

    // What the agent did this exchange.
    const lastTest = e.tests[e.tests.length - 1];
    const tested = !!lastTest?.ok && (e.revision === undefined || lastTest.revision === e.revision);
    if (e.edited && e.files_changed.some(isCode)) {
      award(e.turn, tested ? POINTS.fixedTested : POINTS.fixedUntested, tested ? 'Fixed, and the tests pass' : 'Changed code (not tested)');
      size ??= tested ? 'full' : 'small';
    } else if (e.files_read.some(isCode)) {
      award(e.turn, POINTS.explored, 'Explored the code');
    }

    // Exchanges that changed code: size and lit windows from how much of that code is understood now.
    const cov = coverage.get(e.turn);
    if (cov !== undefined) {
      const bySize: BuildingSize = cov >= 0.99 ? 'full' : cov >= 0.5 ? 'small' : 'kiosk';
      size = size === 'landmark' && cov >= 0.99 ? 'landmark' : bySize;
    }
    const finalSize = size ?? 'kiosk';
    const note = notes.get(e.turn);
    const about = e.files_changed[0] ?? e.files_read.find(isCode) ?? e.files_read[0];
    buildings.push({
      id: `t${e.turn}`,
      kind: note?.kind && KINDS.includes(note.kind) ? note.kind : fallbackKind(e),
      size: finalSize,
      turn: e.turn,
      label: note?.building_name || 'New building',
      story: note?.headline,
      district: about ? district(about) : '(root)',
      coverage: cov,
      scaffolding: cov === 0,
      occupancy: cov ?? OCCUPANCY[finalSize],
    });
    const skippedIn = skipped.get(e.turn);
    if (skippedIn && MODE_RULES[skippedIn].fires && changedCode(e)) burn(buildings[buildings.length - 1], e.turn + 1, 'Skipped the question');
  });

  // The Mayor's headlines go in the news feed.
  for (const n of mayor) if (n.headline) feed.push({ turn: n.turn, points: 0, text: n.headline, news: true });
  feed.sort((a, b) => a.turn - b.turn || Number(!!a.news) - Number(!!b.news));
  return { buildings, feed, points, streak };
}
