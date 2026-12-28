import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/** The editor as far as the panel uses it: one window, whose events the tests fire. */
const editor = vi.hoisted(() => {
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    return {
        listeners,
        documents: [] as unknown[],
        posted: [] as Array<Record<string, unknown>>,
        fire: (name: string, event: unknown) => (listeners.get(name) ?? []).forEach(one => one(event)),
        on: (name: string) => (listener: (event: unknown) => void) => {
            listeners.set(name, [...listeners.get(name) ?? [], listener]);
            return { dispose: () => listeners.set(name, (listeners.get(name) ?? []).filter(one => one !== listener)) };
        }
    };
});

vi.mock('vscode', async () => {
    const { URI, Utils } = await import('vscode-uri');
    return {
        Uri: { parse: URI.parse, file: URI.file, joinPath: Utils.joinPath },
        ViewColumn: { One: 1, Beside: -2 },
        ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3 },
        TabInputWebview: class {},
        workspace: {
            get textDocuments() { return editor.documents; },
            getWorkspaceFolder: () => undefined,
            getConfiguration: () => ({ get: () => undefined }),
            onDidChangeTextDocument: editor.on('change'),
            onDidSaveTextDocument: editor.on('save'),
            onDidCloseTextDocument: editor.on('close')
        },
        window: {
            activeColorTheme: { kind: 1 },
            tabGroups: { all: [], onDidChangeTabs: editor.on('tabs'), onDidChangeTabGroups: editor.on('groups') },
            onDidChangeActiveTextEditor: editor.on('active'),
            onDidChangeTextEditorSelection: editor.on('selection'),
            onDidChangeActiveColorTheme: editor.on('theme'),
            setStatusBarMessage: () => undefined,
            showErrorMessage: (message: string) => { throw new Error(message); },
            createWebviewPanel: (viewType: string) => ({
                viewType, active: false, viewColumn: 2, title: '', reveal: () => undefined,
                onDidDispose: editor.on('dispose'),
                webview: {
                    html: '', cspSource: 'x', asWebviewUri: (uri: unknown) => uri,
                    onDidReceiveMessage: editor.on('message'),
                    postMessage: (message: Record<string, unknown>) => { editor.posted.push(message); }
                }
            })
        },
        commands: { executeCommand: () => Promise.resolve() }
    };
});

const { StatePanel } = await import('../src/state-panel.js');
const { URI } = await import('vscode-uri');

interface Sent {
    view: { nodes: Array<{ id: string; kind: string }>; groups: Array<{ name: string; verdict: string }> };
    positions: Record<string, { x: number; y: number; width: number; height: number }>;
    routes: Record<string, unknown>;
    states: { all: unknown[]; only?: string };
    fit?: boolean;
}

/** Two states that do not come out, which a fixture may not have: every one of those validates. */
const FAILING = `
state Tuesday like Monday {
    individual L2: Loan { borrower = Bo, bike = Red, lentOn = date "2026-05-05", dueOn = date "2026-05-01" }
}

state Broken of shop {
    individual Cy: Persn
}
`;

let folder: string;
let text: string;
let document: { uri: unknown; languageId: string; getText: () => string };

const models = () => editor.posted.filter(one => one.type === 'model') as unknown as Sent[];
const last = () => models().at(-1)!;
const send = (message: unknown) => editor.fire('message', message);
/** Until the panel has answered with another drawing. */
const drawnAfter = async (act: () => void) => {
    const count = models().length;
    act();
    await vi.waitFor(() => expect(models().length).toBeGreaterThan(count), { timeout: 8000 });
    return last();
};

beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'tonto-states-'));
    cpSync(resolve(import.meta.dirname, '../../view/test/fixtures/shop'), folder, { recursive: true });
    const file = join(folder, 'Week.state');
    text = readFileSync(file, 'utf8') + FAILING;
    document = { uri: URI.parse(pathToFileURL(file).toString()), languageId: 'tonto-state', getText: () => text };
    editor.posted.length = 0;
    editor.documents.splice(0, Infinity, document);
    const opened = StatePanel.open(URI.file(resolve(import.meta.dirname, '..')) as never, document as never);
    send({ type: 'ready' });
    await opened;
});

afterEach(() => {
    editor.fire('dispose', undefined);
    editor.listeners.clear();
    rmSync(folder, { recursive: true });
});

describe('the state panel', () => {
    test.each(['untitled', 'tonto-example'])('draws unsaved %s states with their originating axioms', async scheme => {
        const uri = scheme === 'untitled'
            ? URI.file(join(folder, 'Unsaved.state')).with({ scheme })
            : URI.from({ scheme, path: '/Unsaved.state', query: `allowed ${URI.file(join(folder, 'shop.axioms'))}` });
        const preview = { uri, languageId: 'tonto-state', getText: () => text };
        editor.documents.push(preview);
        await StatePanel.open(URI.file(resolve(import.meta.dirname, '..')) as never, preview as never);
        expect(last().view.groups.find(group => group.name === 'Late')?.verdict).toBe('violates-as-expected');
        expect(last().view.nodes.length).toBeGreaterThan(0);
        expect((last().view.nodes.find(node => node.id === 'Monday/Ana') as unknown as { source: { uri: string } }).source.uri).toBe(uri.toString());
    });

    test('draws every state of the file, and fits them once', async () => {
        expect(last().view.groups.map(group => group.name)).toEqual(['Monday', 'Late', 'Two', 'Empty', 'Tuesday', 'Broken']);
        expect(last().fit).toBe(true);
        expect(last().view.nodes.every(node => last().positions[node.id])).toBe(true);
    });

    test('draws one state alone, in the place it had among the others', async () => {
        const before = last().positions;
        const alone = await drawnAfter(() => send({ type: 'states', states: { only: 'state:Late' } }));
        expect(alone.view.groups.map(group => group.name)).toEqual(['Late']);
        expect(alone.states).toMatchObject({ only: 'state:Late' });
        expect(alone.states.all).toHaveLength(6);
        expect(alone.positions['Late/Ana']).toEqual(before['Late/Ana']);
        const all = await drawnAfter(() => send({ type: 'states', states: { only: null } }));
        expect(all.positions).toEqual(before);
    });

    test('follows the text and moves nothing that was there', async () => {
        const before = last().positions;
        text = text.replace('individual Bo: Person', 'individual Dee: Person\n    individual Bo: Person');
        const after = await drawnAfter(() => editor.fire('change', { document }));
        expect(after.positions['Monday/Dee']).toBeDefined();
        const offsets = new Set(Object.keys(before).filter(id => id.startsWith('Monday/')).map(id =>
            `${after.positions[id]!.x - before[id]!.x},${after.positions[id]!.y - before[id]!.y}`));
        expect(offsets.size).toBe(1);
    });

    test('takes a change in the axioms from the editor, unsaved', async () => {
        expect(last().view.groups[4]!.verdict).toBe('fails');
        const axioms = {
            uri: URI.file(join(folder, 'shop.axioms')), languageId: 'tonto-axioms',
            getText: () => readFileSync(join(folder, 'shop.axioms'), 'utf8').replace('dueOn > lentOn', 'some lentOn')
        };
        editor.documents.push(axioms);
        const after = await drawnAfter(() => editor.fire('change', { document: axioms }));
        expect(after.view.groups[4]!.verdict).toBe('satisfies');
    });

    test('keeps the individuals while the ontology does not parse', async () => {
        const count = last().view.nodes.filter(node => node.kind === 'individual').length;
        const ontology = {
            uri: URI.file(join(folder, 'shop.tonto')), languageId: 'tonto',
            getText: () => readFileSync(join(folder, 'shop.tonto'), 'utf8').replace('kind Bicycle {', 'kind Bicycle { {')
        };
        editor.documents.push(ontology);
        const after = await drawnAfter(() => editor.fire('change', { document: ontology }));
        expect(after.view.groups.every(group => group.verdict === 'unchecked')).toBe(true);
        expect(after.view.nodes.filter(node => node.kind === 'individual').length).toBeGreaterThanOrEqual(count - 1);
    });

    test('keeps a dragged individual where it was dropped, and undoes that', async () => {
        const before = last().positions['Monday/Ana']!;
        send({ type: 'moved', positions: { 'Monday/Ana': { x: before.x + 8, y: before.y + 8 } }, rerouted: [] });
        const after = await drawnAfter(() => send({ type: 'display', display: { showColors: false } }));
        expect(after.positions['Monday/Ana']).toMatchObject({ x: before.x + 8, y: before.y + 8 });
        const undone = await drawnAfter(() => send({ type: 'undo' }));
        expect(undone.positions['Monday/Ana']).toEqual(before);
        const redone = await drawnAfter(() => send({ type: 'redo' }));
        expect(redone.positions['Monday/Ana']).toMatchObject({ x: before.x + 8, y: before.y + 8 });
    });

    test('makes room for links that follow, unless something was placed by hand', async () => {
        const before = last().positions;
        const computed = await drawnAfter(() => send({ type: 'states', states: { showComputed: true } }));
        expect(computed.positions['Monday/L1']).not.toEqual(before['Monday/L1']);
        const { x, y } = computed.positions['Monday/L1']!;
        send({ type: 'moved', positions: { 'Monday/L1': { x: x + 8, y } }, rerouted: [] });
        const plain = await drawnAfter(() => send({ type: 'states', states: { showComputed: false } }));
        expect(plain.positions['Monday/L1']).toMatchObject({ x: x + 8, y });
    });

    test('arranges one state without moving the others', async () => {
        const before = last().positions;
        await drawnAfter(() => send({ type: 'states', states: { only: 'state:Two' } }));
        await drawnAfter(() => send({ type: 'autoLayout' }));
        const all = await drawnAfter(() => send({ type: 'states', states: { only: null } }));
        for (const id of Object.keys(before).filter(one => one.startsWith('Monday/'))) {
            expect(all.positions[id]).toEqual(before[id]);
        }
    });
});
