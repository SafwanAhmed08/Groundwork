// The game. The city is a pure function of the agent's events (events.jsonl), so it can be rebuilt any time and
// always agrees with what happened. Tune the numbers here.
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

/** "shop/orders.py" → "shop", "src/api/routes.py" → "api", "app.py" → "root". Each district is a neighbourhood. */
export function districtFor(file?: string): string {
  if (!file) return 'root';
  const parts = file.split('/').filter(Boolean);
  if (parts.length <= 1) return 'root';
  if (['src', 'app', 'lib', 'packages'].includes(parts[0]) && parts.length > 2) return parts[1];
  return parts[0];
}

/** Only source code builds the city; READMEs, data and config files don't get their own district. */
const CODE = /\.(py|pyi|ts|tsx|js|jsx|mjs|go|rs|java|kt|rb|php|cs|swift|vue|svelte|sql)$/i;
export const isCode = (file: string) => CODE.test(file);

const mainFile = (e: AgentEvent) =>
  e.files_changed.find(isCode) ?? e.files_read.find(isCode) ?? e.files_changed[0] ?? e.files_read[0];

export function computeCity(
  events: AgentEvent[],
  mode: Mode,
  editorEvents: EditorEvent[] = [],
  mayor: MayorNote[] = [],
): { buildings: Building[]; feed: CityEvent[]; points: number } {
  const buildings: Building[] = [];
  const feed: CityEvent[] = [];
  let points = 0;
  let streak = 0;

  const award = (turn: number, pts: number, text: string) => {
    points += pts;
    feed.push({ turn, points: pts, text });
  };
  const build = (turn: number, district: string, size: BuildingSize, label: string, kind: Building['kind'] = 'building') => {
    // A new building in a district that's on fire puts the fire out instead.
    const fire = kind === 'building' ? buildings.find((b) => b.district === district && b.onFire) : undefined;
    if (fire) {
      fire.onFire = false;
      fire.size = size;
      fire.label = `${label} (rebuilt)`;
      award(turn, POINTS.fireOut, `Fire's out in ${district}`);
      return;
    }
    buildings.push({ id: `t${turn}-${buildings.length}`, district, size, kind, turn, label });
  };

  // What the user did on their own in the editor before each message.
  const seenFiles = new Set<string>();
  for (const ev of editorEvents) {
    for (const f of ev.files) {
      if (f.seconds < 30 || seenFiles.has(f.file) || !isCode(f.file)) continue;
      seenFiles.add(f.file);
      award(ev.turn, POINTS.selfExplored, `Read ${f.file} on your own`);
      buildings.push({ id: `e${ev.turn}-${f.file}`, district: districtFor(f.file), size: 'small', kind: 'tree', turn: ev.turn, label: 'Explored on your own' });
    }
    if (ev.debug_sessions > 0 && ev.debug_seconds >= 20) award(ev.turn, POINTS.debugged, 'Used the debugger before asking');
  }

  events
    .filter((e) => e.kind === 'turn')
    .forEach((e, i, all) => {
      const prev = i > 0 ? all[i - 1] : undefined;
      const prevDistrict = districtFor(prev && mainFile(prev));

      // Did they answer our last check question?
      if (prev?.asked_question) {
        if (e.previous_check === 'correct') {
          streak += 1;
          award(e.turn, POINTS.checkCorrect, 'Answered the check question');
          build(e.turn, prevDistrict, 'full', 'Understood');
          if (streak % 3 === 0) {
            award(e.turn, POINTS.streak, '3 right in a row: a landmark');
            build(e.turn, prevDistrict, 'landmark', 'Landmark');
          }
        } else if (e.previous_check === 'partly') {
          streak = 0;
          award(e.turn, POINTS.checkPartly, 'Partly right');
          build(e.turn, prevDistrict, 'small', 'Partly understood');
        } else if (e.previous_check === 'wrong') {
          streak = 0;
          award(e.turn, POINTS.checkWrong, 'Not quite, but you tried');
        } else if (e.previous_check === 'not_answered' && mode === 'strict') {
          streak = 0;
          buildings.push({ id: `t${e.turn}-fire`, district: prevDistrict, size: 'small', kind: 'building', turn: e.turn, label: 'Skipped check', onFire: true });
          feed.push({ turn: e.turn, points: 0, text: `Skipped the check: fire in ${prevDistrict}` });
        }
      }

      // Code fixed this turn.
      if (e.edited && e.files_changed.length) {
        const tested = e.tests.length > 0 && e.tests[e.tests.length - 1].ok;
        award(e.turn, tested ? POINTS.fixedTested : POINTS.fixedUntested, tested ? 'Fixed, and the tests pass' : 'Changed code (not tested)');
        build(e.turn, districtFor(mainFile(e)), tested ? 'full' : 'small', tested ? 'Fixed' : 'Untested change');
      } else if (e.files_read.some(isCode)) {
        award(e.turn, POINTS.explored, 'Explored the code');
        build(e.turn, districtFor(mainFile(e)), 'small', 'Explored', 'tree');
      }
    });

  // The Mayor names the main building each turn earned and adds a headline to the news feed.
  for (const note of mayor) {
    const b = buildings.find((x) => x.turn === note.turn && x.kind === 'building' && !x.onFire) ?? buildings.find((x) => x.turn === note.turn);
    if (b) {
      b.label = note.building_name;
      b.story = note.headline;
    }
    if (note.headline) feed.push({ turn: note.turn, points: 0, text: note.headline, news: true });
  }
  feed.sort((a, b) => a.turn - b.turn || Number(!!a.news) - Number(!!b.news));

  return { buildings, feed, points };
}
