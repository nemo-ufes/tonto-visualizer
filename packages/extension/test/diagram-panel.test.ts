import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ToPanel } from '../src/protocol.js';

/** The editor as far as opening and following documents goes. Nothing is saved, so its file system is empty. */
const editor = vi.hoisted(() => {
    const listeners = new Map<string, Array<(event: unknown) => unknown>>();
    return {
        listeners,
        posted: [] as Array<Record<string, unknown>>,
        createPanel: vi.fn(),
        fire: (name: string, event: unknown) => (listeners.get(name) ?? []).forEach(one => one(event)),
        on: (name: string) => (listener: (event: unknown) => unknown) => {
            listeners.set(name, [...listeners.get(name) ?? [], listener]);
            return { dispose: () => listeners.set(name, (listeners.get(name) ?? []).filter(one => one !== listener)) };
        }
    };
});

vi.mock('vscode', async () => {
    const { URI, Utils } = await import('vscode-uri');
    const missing = () => Promise.reject(new Error('not found'));
    return {
        Uri: { parse: URI.parse, file: URI.file, joinPath: Utils.joinPath },
        ViewColumn: { One: 1, Beside: -2 },
        ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3 },
        FileType: { File: 1, Directory: 2 },
        TabInputWebview: class {},
        workspace: {
            textDocuments: [],
            fs: { readFile: missing, stat: missing, readDirectory: missing, writeFile: missing, createDirectory: missing },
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
            createWebviewPanel: editor.createPanel
        },
        commands: { executeCommand: () => Promise.resolve() }
    };
});

const { DiagramPanel } = await import('../src/diagram-panel.js');
const { URI } = await import('vscode-uri');

const extensionUri = URI.file(resolve(import.meta.dirname, '..')) as never;
/** How Tonto shows an ontology imported by URL: the address is in the query, and the path says nothing. */
const imported = {
    uri: URI.from({ scheme: 'tonto-cache', path: '/source.tonto', query: 'https://example.org/shop.tonto' }),
    languageId: 'tonto', getText: () => 'ontology shop'
} as never;
const refusal = 'Cannot tell which model source.tonto belongs to.';

let folder: string;
const models = () => editor.posted.filter(one => one.type === 'model') as unknown as Array<Extract<ToPanel, { type: 'model' }>>;

/** Until an edit to the ontology has been drawn. */
async function drawnAfterEdit() {
    const count = models().length;
    const uri = URI.file(join(folder, 'shop.tonto'));
    editor.fire('change', { document: { uri, languageId: 'tonto', getText: () => readFileSync(uri.fsPath, 'utf8') } });
    await vi.waitFor(() => expect(models().length).toBeGreaterThan(count), { timeout: 4000 });
}

beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'tonto-diagram-'));
    cpSync(resolve(import.meta.dirname, '../../view/test/fixtures/shop'), folder, { recursive: true });
    editor.posted.length = 0;
    editor.createPanel.mockReset().mockImplementation((viewType: string) => ({
        viewType, active: false, viewColumn: 2, title: '', reveal: () => undefined,
        onDidDispose: editor.on('dispose'),
        webview: {
            html: '', cspSource: 'x', asWebviewUri: (uri: unknown) => uri,
            onDidReceiveMessage: editor.on('message'),
            postMessage: (message: Record<string, unknown>) => { editor.posted.push(message); return Promise.resolve(true); }
        }
    }));
});

afterEach(async () => {
    await DiagramPanel.current?.dispose();
    editor.listeners.clear();
    rmSync(folder, { recursive: true });
});

test('leaves no empty panel behind when it cannot tell the model', async () => {
    await expect(DiagramPanel.open(extensionUri, imported)).rejects.toThrow(refusal);
    expect(editor.createPanel).not.toHaveBeenCalled();
    expect(DiagramPanel.current).toBeUndefined();
});

test('goes on drawing the workspace after a document it cannot tell the model of', async () => {
    const opened = DiagramPanel.openWorkspace(extensionUri, [{ uri: URI.file(folder), name: 'shop', index: 0 }] as never);
    editor.fire('message', { type: 'ready' });
    await opened;
    await expect(DiagramPanel.open(extensionUri, imported)).rejects.toThrow(refusal);
    await drawnAfterEdit();
});

test('follows the editor past a document it cannot tell the model of', async () => {
    const uri = URI.file(join(folder, 'shop.tonto'));
    const document = { uri, languageId: 'tonto', getText: () => readFileSync(uri.fsPath, 'utf8') };
    const opened = DiagramPanel.open(extensionUri, document as never);
    editor.fire('message', { type: 'ready' });
    await opened;
    const show = vi.spyOn(DiagramPanel.current!, 'show');
    editor.fire('active', { document: imported });
    expect(show).not.toHaveBeenCalled();
    editor.fire('active', { document });
    expect(show).toHaveBeenCalledOnce();
    await show.mock.results[0]!.value;
    await drawnAfterEdit();
});
