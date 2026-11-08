import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

/** Run the real bundled Guide, including its event handlers, against a small DOM bridge. */
export function mountGuide(onMessage: (message: any) => unknown = () => {}) {
  class Element {
    value = '';
    textContent = '';
    innerHTML = '';
    hidden = false;
    disabled = false;
    scrollHeight = 1000;
    scrollTop = 0;
    clientHeight = 200;
    title = '';
    listeners = new Map<string, (event: any) => void>();
    classList = { toggle() {}, add() {}, remove() {} };
    addEventListener(type: string, cb: (event: any) => void) { this.listeners.set(type, cb); }
    querySelector() { return null; }
    appendChild() {}
    remove() {}
    focus() {}
  }
  const nodes = new Map<string, Element>();
  const el = (id: string): Element => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id)!;
  };
  const events = new Map<string, (event: any) => void>();
  const sent: any[] = [];
  const tasks: Promise<unknown>[] = [];
  let receive: (event: any) => void;
  runInNewContext(readFileSync(process.env.GROUNDWORK_GUIDE_TEST_BUNDLE!, 'utf8'), {
    acquireVsCodeApi: () => ({ getState: () => undefined, setState() {}, postMessage: (m: any) => {
      sent.push(structuredClone(m));
      tasks.push(Promise.resolve().then(() => onMessage(m)));
    } }),
    document: { body: { dataset: { surface: 'sidebar' } }, getElementById: el, querySelector: () => el('head'),
      createElement: () => new Element(), addEventListener: (type: string, cb: any) => events.set(type, cb) },
    window: { addEventListener: (_type: string, cb: any) => { receive = cb; } },
    setTimeout: (cb: () => void, ms: number) => { const timer = setTimeout(cb, ms); timer.unref(); return timer; }, clearTimeout,
  });
  return { el, sent,
    receive(message: any) { receive({ data: structuredClone(message) }); },
    async flush() { while (tasks.length) await Promise.all(tasks.splice(0)); },
    type(id: string, text: string) { el(id).value = text; el(id).listeners.get('input')?.({}); },
    click(act: string, data = {}) { events.get('click')!({ target: { closest: () => ({ dataset: { act, ...data } }) } }); },
    enter(id: string, shiftKey = false) { el(id).listeners.get('keydown')!({ key: 'Enter', shiftKey, preventDefault() {} }); },
    escape(id: string) { el(id).listeners.get('keydown')!({ key: 'Escape' }); },
  };
}
