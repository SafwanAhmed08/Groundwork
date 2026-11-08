// Reads and writes the side files in STATE_DIR/groundwork_<session>/ shared with the agent.
import * as fs from 'fs';
import * as path from 'path';
import type { AgentEvent, CodeMap, EditorEvent, HistoryTurn, MayorNote, Profile, Walkthrough } from '../shared/types';

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

function readJsonl<T>(file: string): T[] {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  } catch {
    return [];
  }
}

export const readProfile = (dir: string): Profile => readJson<Profile>(path.join(dir, 'profile.json')) ?? {};
export const readEvents = (dir: string): AgentEvent[] => readJsonl<AgentEvent>(path.join(dir, 'events.jsonl'));
export const readMayor = (dir: string): MayorNote[] => readJsonl<MayorNote>(path.join(dir, 'mayor.jsonl'));
export const readEditorEvents = (dir: string): EditorEvent[] => readJsonl<EditorEvent>(path.join(dir, 'editor_events.jsonl'));
export const readHistory = (dir: string): HistoryTurn[] => {
  const h = readJson<HistoryTurn[]>(path.join(dir, 'history.json'));
  return Array.isArray(h) ? h : [];
};
export const readCodeMap = (dir: string): CodeMap => readJson<CodeMap>(path.join(dir, 'codemap.json')) ?? { files: {}, edges: [] };

export function readWalkthrough(dir: string): Walkthrough | undefined {
  const w = readJson<Walkthrough>(path.join(dir, 'steps.json'));
  return w && Array.isArray(w.steps) ? w : undefined;
}

/** Before each message: what the user did in the editor, for the agent (editor_activity.json) and the game. */
export function writeActivity(dir: string, event: EditorEvent): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'editor_activity.json'), JSON.stringify(event, null, 2));
  fs.appendFileSync(path.join(dir, 'editor_events.jsonl'), JSON.stringify(event) + '\n');
}

/** Record something the user did in the editor outside a message (e.g. skipping Pip's question). */
export function appendEditorEvent(dir: string, event: EditorEvent): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'editor_events.jsonl'), JSON.stringify(event) + '\n');
}

/** New session: start from the last profile so Pip keeps what it learned about you. */
export function carryProfile(fromDir: string, toDir: string): void {
  const profile = path.join(fromDir, 'profile.json');
  if (!fs.existsSync(profile)) return;
  fs.mkdirSync(toDir, { recursive: true });
  fs.copyFileSync(profile, path.join(toDir, 'profile.json'));
}
