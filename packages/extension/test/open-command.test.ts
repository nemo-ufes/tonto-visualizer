import { expect, test, vi } from 'vitest';
import { activate } from '../src/extension.js';

const { Uri, commands, workspace, window, openPanel } = vi.hoisted(() => {
    class Uri {
        constructor(public readonly path: string, public readonly scheme = 'file') {}
        static joinPath(base: Uri, ...parts: string[]): Uri {
            return new Uri([base.path.replace(/\/$/, ''), ...parts].join('/'), base.scheme);
        }
    }
    return {
        Uri,
        commands: { registerCommand: vi.fn() },
        workspace: {
            onWillRenameFiles: vi.fn(),
            onDidRenameFiles: vi.fn(),
            openTextDocument: vi.fn()
        },
        window: {
            activeTextEditor: undefined,
            showErrorMessage: vi.fn(),
            showWarningMessage: vi.fn()
        },
        openPanel: vi.fn()
    };
});

vi.mock('vscode', () => ({ Uri, commands, workspace, window }));
vi.mock('../src/diagram-panel.js', () => ({
    DiagramPanel: { open: openPanel, current: undefined, readings: undefined }
}));
vi.mock('../src/state-panel.js', () => ({
    StatePanel: { current: undefined },
    isStates: () => false
}));
vi.mock('../src/view-commands.js', () => ({
    registerViewOperation: () => ({ dispose() {} })
}));

test('tonto.viz.open ignores non-Uri menu arguments and keeps explicit view URIs', async () => {
    const extensionUri = new Uri('/ext');
    activate({
        extensionUri,
        globalStorageUri: new Uri('/storage'),
        subscriptions: []
    } as never);

    const open = commands.registerCommand.mock.calls.find(([id]) => id === 'tonto.viz.open')?.[1];
    expect(open).toBeTypeOf('function');

    const resource = new Uri('/model/Person.tonto');
    const document = { languageId: 'tonto', uri: resource };
    workspace.openTextDocument.mockResolvedValue(document);

    await open!(resource, { groupId: 1 });
    expect(openPanel).toHaveBeenLastCalledWith(extensionUri, document, undefined);

    await open!(resource, [resource]);
    expect(openPanel).toHaveBeenLastCalledWith(extensionUri, document, undefined);

    const viewUri = new Uri('/model/views/Person.roles.tontoview');
    await open!(resource, viewUri);
    expect(openPanel).toHaveBeenLastCalledWith(extensionUri, document, viewUri);
});
