import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import { registerViewOperation } from '../src/view-commands.js';

const { commands, workspace } = vi.hoisted(() => ({
    commands: { registerCommand: vi.fn() },
    workspace: { textDocuments: [] as unknown[] }
}));
vi.mock('vscode', () => ({ commands, workspace }));
vi.mock('../src/diagram-panel.js', () => ({ DiagramPanel: { current: undefined } }));

test('the registered operation uses saved models and their unsaved editor buffers', async () => {
    const root = join(import.meta.dirname, '../../canvas/test/fixtures/university');
    const target = join(root, 'Person.tonto');
    workspace.textDocuments = [{
        isDirty: true,
        languageId: 'tonto',
        uri: { scheme: 'file', toString: () => pathToFileURL(target).toString() },
        getText: () => readFileSync(target, 'utf8') + '\nrole Researcher specializes Person\n'
    }];
    registerViewOperation();
    expect(commands.registerCommand).toHaveBeenCalledWith('tonto.viz.runViewOperation', expect.any(Function));
    const operation = commands.registerCommand.mock.calls[0]![1];
    expect(() => operation({ target: 'Person.tonto' })).toThrow('absolute filesystem paths');
    const result = await operation({ target, format: 'json' });
    expect(result.nodes).toContainEqual(expect.objectContaining({ id: 'person::Researcher' }));
});
