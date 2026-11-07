// The game. The city is a map of the codebase: one plot per code file, grouped into districts by folder.
//   lot       nobody has looked at this file yet
//   scaffold  you or the agent looked at it, but you haven't shown you understand it
//   small     partly understood, or changed without tests
//   full      understood (answered a check about it), or fixed with passing tests
//   fire      you skipped a check about it (strict mode); understanding it later puts the fire out
// Everything is a pure function of the side files (events.jsonl, editor_events.jsonl, mayor.jsonl), so it can be
// rebuilt any time and always agrees with what happened. Tune the numbers here.
import type { AgentEvent, Building, BuildingSize, CityEvent, EditorEvent, MayorNote, Mode } from '../shared/types';

export const POINTS = {
  checkCorrect: 40,
  checkPartly: 20,
  checkWrong: 10,
  fixedTested: 30,
  fixedUntested: 15,
  explored: 5,
  fireOut: 25,
  streak: 30,
  /** a file you read on your own for at least 30 s (first time per file) */
  selfExplored: 3,
  /** a debugger run of at least 20 s before asking */
  debugged: 5,
};

/** Only source code builds the city; READMEs, data and config files don't get plots. */
const CODE = /\.(py|pyi|ts|tsx|js|jsx|mjs|go|rs|java|kt|rb|php|cs|swift|vue|svelte|sql)$/i;
export const isCode = (file: string) => CODE.test(file);

/** "shop/orders.py" → "shop", "src/api/routes.py" → "api", "app.py" → "root". Each district is a neighbourhood. */
export function districtFor(file?: string): string {
  if (!file) return 'root';
  const parts = file.split('/').filter(Boolean);
  if (parts.length <= 1) return 'root';
  if (['src', 'app', 'lib', 'packages'].includes(parts[0]) && parts.length > 2) return parts[1];
  return parts[0];
}

type State = 'lot' | 'scaffold' | 'small' | 'full' | 'fire';
const RANK: Record<State, number> = { lot: 0, scaffold: 1, fire: 1, small: 2, full: 3 };
const filesOf = (e?: AgentEvent) => (e ? [...new Set([...e.files_changed, ...e.files_read])].filter(isCode) : []);

export function computeCity(
  events: AgentEvent[],
  mode: Mode,
  editorEvents: EditorEvent[] = [],
  mayor: MayorNote[] = [],
  codeFiles: string[] = [],
): { buildings: Building[]; feed: CityEvent[]; points: number } {
  const feed: CityEvent[] = [];
  const plots = new Map<string, { state: State; turn: number }>();
  const extras: Building[] = [];
  const understoodAt = new Map<number, string[]>();
  let points = 0;
  let streak = 0;

  for (const f of codeFiles) plots.set(f, { state: 'lot', turn: 0 });
  const award = (turn: number, pts: number, text: string) => {
    points += pts;
    feed.push({ turn, points: pts, text });
  };
  const touch = (files: string[], turn: number) => {
    for (const f of files) {
      const p = plots.get(f);
      if (!p || p.state === 'lot') plots.set(f, { state: 'scaffold', turn });
    }
  };
  const understand = (files: string[], turn: number, level: 'small' | 'full') => {
    let firesOut = 0;
    for (const f of files) {
      const p = plots.get(f) ?? { state: 'lot' as State, turn };
      if (p.state === 'fire') firesOut++;
      if (p.state === 'fire' || RANK[level] > RANK[p.state]) plots.set(f, { state: level, turn });
    }
    if (firesOut) award(turn, POINTS.fireOut, `Fire's out (${firesOut} ${firesOut === 1 ? 'file' : 'files'})`);
    understoodAt.set(turn, [...(understoodAt.get(turn) ?? []), ...files]);
  };
  const burn = (files: string[], turn: number) => {
    for (const f of files) {
      const p = plots.get(f);
      if (!p || RANK[p.state] < RANK.small) plots.set(f, { state: 'fire', turn });
    }
  };

  const turns = events.filter((e) => e.kind === 'turn');
  const byTurn = new Map(turns.map((e) => [e.turn, e]));

  // What the user did on their own in the editor before each message.
  const seenFiles = new Set<string>();
  for (const ev of editorEvents) {
    for (const f of ev.files) {
      if (f.seconds < 30 || seenFiles.has(f.file) || !isCode(f.file)) continue;
      seenFiles.add(f.file);
      award(ev.turn, POINTS.selfExplored, `Read ${f.file} on your own`);
      touch([f.file], ev.turn);
    }
    if (ev.debug_sessions > 0 && ev.debug_seconds >= 20) award(ev.turn, POINTS.debugged, 'Used the debugger before asking');
    if (ev.skipped_question && mode === 'strict') {
      const asked = filesOf(byTurn.get(ev.turn - 1));
      burn(asked, ev.turn);
      feed.push({ turn: ev.turn, points: 0, text: 'Skipped the question: fire!' });
    }
  }

  turns.forEach((e, i) => {
    const prev = i > 0 ? turns[i - 1] : undefined;
    // Did they answer our last question?
    if (prev?.asked_question) {
      if (e.previous_check === 'correct') {
        streak += 1;
        award(e.turn, POINTS.checkCorrect, 'Answered the check question');
        understand(filesOf(prev), e.turn, 'full');
        if (streak % 3 === 0) {
          award(e.turn, POINTS.streak, '3 right in a row: a landmark');
          const d = districtFor(filesOf(prev)[0]);
          extras.push({ id: `landmark-${e.turn}`, district: d, size: 'landmark', kind: 'building', turn: e.turn, label: 'Landmark' });
        }
      } else if (e.previous_check === 'partly') {
        streak = 0;
        award(e.turn, POINTS.checkPartly, 'Partly right');
        understand(filesOf(prev), e.turn, 'small');
      } else if (e.previous_check === 'wrong') {
        streak = 0;
        award(e.turn, POINTS.checkWrong, 'Not quite, but you tried');
      } else if (e.previous_check === 'not_answered' && mode === 'strict') {
        streak = 0;
        burn(filesOf(prev), e.turn);
        feed.push({ turn: e.turn, points: 0, text: 'Moved on without answering: fire!' });
      }
    }
    // What the agent did this message.
    const changed = e.files_changed.filter(isCode);
    if (e.edited && changed.length) {
      const tested = e.tests.length > 0 && e.tests[e.tests.length - 1].ok;
      award(e.turn, tested ? POINTS.fixedTested : POINTS.fixedUntested, tested ? 'Fixed, and the tests pass' : 'Changed code (not tested)');
      understand(changed, e.turn, tested ? 'full' : 'small');
    }
    if (e.files_read.some(isCode)) {
      if (!e.edited) award(e.turn, POINTS.explored, 'Explored the code');
      touch(e.files_read.filter(isCode), e.turn);
    }
  });

  const name = (f: string) => f.split('/').pop() ?? f;
  const buildings: Building[] = [...plots].map(([file, p]) => ({
    id: `f:${file}:${p.state}`,
    district: districtFor(file),
    size: (p.state === 'fire' ? 'small' : p.state) as BuildingSize,
    kind: 'building',
    turn: p.turn,
    label: name(file),
    file,
    onFire: p.state === 'fire' || undefined,
  }));
  buildings.push(...extras);

  // The Mayor's headline for each message goes on what was understood then, and into the news feed.
  for (const note of mayor) {
    const files = understoodAt.get(note.turn + 1) ?? understoodAt.get(note.turn) ?? [];
    for (const b of buildings) {
      if (b.file && files.includes(b.file)) b.story = note.headline;
    }
    if (note.headline) feed.push({ turn: note.turn, points: 0, text: note.headline, news: true });
  }
  feed.sort((a, b) => a.turn - b.turn || Number(!!a.news) - Number(!!b.news));
  return { buildings, feed, points };
}
