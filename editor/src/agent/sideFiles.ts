// Reads what the agent wrote to STATE_DIR after a message.
import * as fs from 'fs';
import * as path from 'path';
import type { AgentEvent, Profile, Walkthrough } from '../shared/types';

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export function readProfile(dir: string): Profile {
  return readJson<Profile>(path.join(dir, 'profile.json')) ?? {};
}

export function readWalkthrough(dir: string): Walkthrough | undefined {
  const w = readJson<Walkthrough>(path.join(dir, 'steps.json'));
  return w && Array.isArray(w.steps) ? w : undefined;
}

export function readEvents(dir: string): AgentEvent[] {
  try {
    return fs
      .readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AgentEvent);
  } catch {
    return [];
  }
}

export type CodeMap = {
  files: Record<string, { functions: { name: string; kind: string; start: number; end: number; calls: string[] }[]; visits: number; changed?: number }>;
  edges: { from: string; to: string }[];
};

export function readCodeMap(dir: string): CodeMap {
  return readJson<CodeMap>(path.join(dir, 'codemap.json')) ?? { files: {}, edges: [] };
}
