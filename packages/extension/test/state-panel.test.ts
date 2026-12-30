import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { StateExplorationApiV1, StateExplorationSnapshot } from 'tonto-language';
import { ViewSession } from 'tonto-view/session';
import type { ExplorationControls, ToPanel } from '../src/protocol.js';

/** The editor as far as the panel uses it: one window, whose events the tests fire. */
const editor = vi.hoisted(() => {
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    return {
        listeners,
        documents: [] as unknown[],
        posted: [] as Array<Record<string, unknown>>,
        executeCommand: vi.fn<(command: string, ...rest: unknown[]) => Promise<void>>(() => Promise.resolve()),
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
        extensions: { getExtension: () => ({ exports: { stateExploration: api } }) },
        workspace: {
            get textDocuments() { return editor.documents; },
            openTextDocument: (uri: { toString(): string }) =>
                Promise.resolve(editor.documents.find(one => (one as typeof document).uri.toString() === uri.toString())),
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
        commands: { executeCommand: editor.executeCommand }
    };
});

const { StatePanel } = await import('../src/state-panel.js');
const { URI } = await import('vscode-uri');

type Sent = Extract<ToPanel, { type: 'model' }> & { states: NonNullable<Extract<ToPanel, { type: 'model' }>['states']> };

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
let document: { uri: ReturnType<typeof URI.parse>; languageId: string; getText: () => string };
let exploration: StateExplorationSnapshot | undefined;
const api = {
    version: 1,
    get: (uri?: string) => uri === undefined || uri === exploration?.previewUri ? exploration : undefined,
    onDidChange(listener: (snapshot: StateExplorationSnapshot) => void) {
        return editor.on('exploration')((event: unknown) => listener(event as StateExplorationSnapshot));
    },
    previous: vi.fn<(uri: string) => void>(),
    next: vi.fn<(uri: string) => Promise<void>>(),
    cancel: vi.fn<(uri: string) => void>(),
    saveAsTest: vi.fn<(uri: string) => Promise<void>>()
} satisfies StateExplorationApiV1;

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
    exploration = undefined;
    vi.clearAllMocks();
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
    test.each([
        ['untitled', undefined],
        ['tonto-example', 'allowed shop.axioms'],
        ['tonto-example-state', 'witness shop.tonto']
    ])('draws unsaved %s states with the axioms of the ontology they are about', async (scheme, query) => {
        const [side, origin] = query?.split(' ') ?? [];
        const uri = origin === undefined
            ? URI.file(join(folder, 'Unsaved.state')).with({ scheme })
            : URI.from({ scheme, path: '/Unsaved.state', query: `${side} ${URI.file(join(folder, origin))}` });
        const preview = { uri, languageId: 'tonto-state', getText: () => text };
        editor.documents.push(preview);
        await StatePanel.open(URI.file(resolve(import.meta.dirname, '..')) as never, preview as never);
        expect(last().view.groups.find(group => group.name === 'Late')?.verdict).toBe('violates-as-expected');
        expect(last().view.nodes.length).toBeGreaterThan(0);
        expect((last().view.nodes.find(node => node.id === 'Monday/Ana') as unknown as { source: { uri: string } }).source.uri).toBe(uri.toString());
    });

    test('keeps what it shows when a document does not say where its model is', async () => {
        const before = last();
        const lost = { uri: URI.from({ scheme: 'elsewhere', path: '/Lost.state' }), languageId: 'tonto-state', getText: () => text };
        await expect(StatePanel.open(URI.file(resolve(import.meta.dirname, '..')) as never, lost as never))
            .rejects.toThrow('Cannot tell which model Lost.state belongs to.');
        const after = await drawnAfter(() => editor.fire('change', { document }));
        expect(after.view.groups).toEqual(before.view.groups);
        expect(after.positions).toEqual(before.positions);
    });

    test('leaves no empty panel behind when it cannot tell the model', async () => {
        editor.fire('dispose', undefined);
        const lost = { uri: URI.from({ scheme: 'elsewhere', path: '/Lost.state' }), languageId: 'tonto-state', getText: () => text };
        await expect(StatePanel.open(URI.file(resolve(import.meta.dirname, '..')) as never, lost as never))
            .rejects.toThrow('Cannot tell which model Lost.state belongs to.');
        expect(StatePanel.current).toBeUndefined();
    });

    test('follows the editor past a document that does not say where its model is', async () => {
        const rejected = vi.fn();
        process.on('unhandledRejection', rejected);
        try {
            const count = models().length;
            // An example made from an ontology imported by URL has no file to be beside.
            for (const uri of [
                URI.from({ scheme: 'elsewhere', path: '/Lost.state' }),
                URI.from({ scheme: 'tonto-example-state', path: '/Lost.state', query: 'witness tonto-cache:/source.tonto' })
            ]) {
                editor.fire('active', { document: { uri, languageId: 'tonto-state', getText: () => text } });
            }
            await new Promise(done => setTimeout(done, 20));
            expect(rejected).not.toHaveBeenCalled();
            expect(models()).toHaveLength(count);
            await drawnAfter(() => editor.fire('change', { document }));
        } finally {
            process.off('unhandledRejection', rejected);
        }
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

describe('the shared state exploration', () => {
    const extensionUri = URI.file(resolve(import.meta.dirname, '..')) as never;
    const searches = () => editor.executeCommand.mock.calls.filter(([command]) => command === 'tonto.exploreStates').length;

    async function openExploration() {
        const uri = URI.from({ scheme: 'tonto-exploration', path: '/Explored State.state', query: '1' });
        const session = new ViewSession({ workspace: [folder] });
        await session.models();
        const [first, , , empty] = await session.states(document.uri.toString(), text);
        const instance = (number: number, contents: NonNullable<typeof first>) => ({
            number, text: '', contents: {
                ...contents, name: `Instance${number}`, at: { source: uri.toString(), line: 4, column: 1 }
            }
        });
        const initial: StateExplorationSnapshot = {
            previewUri: uri.toString(), sourceUri: URI.file(join(folder, 'draft.axioms')).toString(),
            ontologyUri: URI.file(join(folder, 'shop.tonto')).toString(), engine: 'z3',
            where: '', vary: [], bounds: [], notes: [], maximum: 8, status: 'ready',
            instance: instance(1, first!), canGoBack: false, canGoNext: true, canSave: false
        };
        const preview = { uri, languageId: 'tonto-state', getText: () => { throw new Error('Preview text was evaluated'); } };
        editor.documents.push(preview);
        exploration = initial;
        await StatePanel.openExploration(extensionUri);
        return { initial, second: instance(2, empty!), uri: uri.toString() };
    }

    function publish(snapshot: StateExplorationSnapshot) {
        exploration = snapshot;
        editor.fire('exploration', snapshot);
    }

    test('starts an exploration when none is open, and draws what it finds', async () => {
        const { initial } = await openExploration();
        expect(searches()).toBe(0);
        await StatePanel.open(extensionUri, document as never);
        expect(last().states.exploration).toBeUndefined();

        exploration = undefined;
        await StatePanel.openExploration(extensionUri);
        expect(searches()).toBe(1);
        expect(last().states.exploration).toBeUndefined();

        // One that found nothing is not open either.
        exploration = { ...initial, instance: undefined, status: 'exhausted' };
        editor.executeCommand.mockImplementationOnce(async () => { exploration = initial; });
        await StatePanel.openExploration(extensionUri);
        expect(searches()).toBe(2);
        expect(last().states.exploration).toMatchObject({ number: 1 });
    });

    test('refuses an ontology whose model it cannot tell, before opening a panel', async () => {
        const { initial } = await openExploration();
        editor.fire('dispose', undefined);
        exploration = { ...initial, ontologyUri: 'file:///shop.tonto' };
        await expect(StatePanel.openExploration(extensionUri)).rejects.toThrow('Cannot tell which model shop.tonto belongs to.');
        expect(StatePanel.current).toBeUndefined();
    });

    test('uses evaluated contents and ontology declarations, and restores a cached instance layout', async () => {
        const { initial, second, uri } = await openExploration();
        expect(last().states.exploration).toMatchObject({ number: 1, canGoNext: true, canSave: false });
        expect(last().view.groups[0]?.source).toMatchObject({ uri, line: 3 });
        expect(last().view.edges).toContainEqual(expect.objectContaining({ whole: 'source' }));
        expect(last().view.edges).not.toContainEqual(expect.objectContaining({ name: 'borrows' }));
        await drawnAfter(() => send({ type: 'states', states: { showComputed: true } }));
        expect(last().view.edges).toContainEqual(expect.objectContaining({ name: 'borrows', isDefined: true }));

        const at = last().positions['Instance1/Ana']!;
        const moved = { x: at.x + 12, y: at.y + 12 };
        send({ type: 'moved', positions: { 'Instance1/Ana': moved }, rerouted: [] });
        await drawnAfter(() => send({ type: 'display', display: { showColors: false } }));
        api.next.mockImplementationOnce(async () => publish({ ...initial, instance: second, canGoBack: true }));
        await drawnAfter(() => send({ type: 'explorationAction', action: 'next' }));
        expect(api.next).toHaveBeenCalledWith(uri);
        expect(last().view.groups[0]?.name).toBe('Instance2');

        api.previous.mockImplementationOnce(() => publish(initial));
        await drawnAfter(() => send({ type: 'explorationAction', action: 'previous' }));
        expect(api.previous).toHaveBeenCalledWith(uri);
        expect(last().positions['Instance1/Ana']).toMatchObject(moved);
        expect(api.next).toHaveBeenCalledTimes(1);
    });

    test('updates search status without redrawing, filters other sessions, and respects the available actions', async () => {
        const { initial, uri } = await openExploration();
        const count = models().length;
        const status = () => editor.posted.findLast(one => one.type === 'explorationStatus')?.exploration as ExplorationControls | undefined;
        editor.fire('exploration', { ...initial, previewUri: uri + '0', status: 'stale' });
        expect(status()).toBeUndefined();
        send({ type: 'explorationAction', action: 'saveAsTest' });
        expect(api.saveAsTest).not.toHaveBeenCalled();

        publish({ ...initial, status: 'searching', canGoNext: false });
        expect(status()).toMatchObject({ status: 'searching', number: 1 });
        const target = { name: 'Loan', kind: 'type', where: 'some Loan' } as const;
        const coverage = { total: 12, attempted: 3, skipped: 1 };
        publish({ ...initial, engine: 'tonto', maximum: undefined, coverage, instance: { ...initial.instance!, target } });
        expect(status()).toMatchObject({ engine: 'tonto', coverage, example: 'Loan', number: 1 });
        publish({ ...initial, status: 'searching', canGoNext: false });
        send({ type: 'explorationAction', action: 'cancel' });
        expect(api.cancel).toHaveBeenCalledWith(uri);
        publish({ ...initial, status: 'exhausted', message: 'No more instances within scope 8.', canGoNext: false, canSave: true });
        expect(status()).toMatchObject({ status: 'exhausted', message: 'No more instances within scope 8.' });
        send({ type: 'explorationAction', action: 'saveAsTest' });
        expect(api.saveAsTest).toHaveBeenCalledWith(uri);
        send({ type: 'explorationAction', action: 'next' });
        expect(api.next).not.toHaveBeenCalled();
        expect(models()).toHaveLength(count);
    });
});
