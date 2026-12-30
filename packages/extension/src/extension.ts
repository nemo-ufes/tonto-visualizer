import * as vscode from 'vscode';
import { DiagramPanel } from './diagram-panel.js';
import type { ViewMove } from './rename.js';
import { viewRenamesFor } from './rename.js';
import { Readings } from './readings.js';
import { isStates, StatePanel } from './state-panel.js';
import { registerViewOperation } from './view-commands.js';

export function activate(context: vscode.ExtensionContext): void {
    // A window with no folder has no workspace storage; its models' readings
    // are kept with the extension's own, under the root each one names.
    DiagramPanel.readings = new Readings(
        vscode.Uri.joinPath(context.storageUri ?? context.globalStorageUri, 'readings'));
    // What the last rename moved, from the edit that moved it to the panel
    // that has to follow; the two events of one rename arrive in order.
    let moved: ViewMove[] = [];
    context.subscriptions.push(
        registerViewOperation(),
        // Part of the rename's own edit, not a second operation after it: the
        // views move with the model in one step, and one undo puts both back.
        vscode.workspace.onWillRenameFiles(event => {
            event.waitUntil((async () => {
                await DiagramPanel.current?.flushView();
                const edit = new vscode.WorkspaceEdit();
                const plans = await Promise.all(event.files.map(file => viewRenamesFor(file.oldUri, file.newUri)));
                moved = plans.flatMap(plan => plan.moves);
                for (const move of moved) {
                    edit.renameFile(move.from, move.to, { overwrite: false, ignoreIfExists: true });
                }
                const blocked = plans.flatMap(plan => plan.blocked);
                if (blocked.length > 0) {
                    void vscode.window.showWarningMessage(
                        `Left ${blocked.map(uri => uri.path.slice(uri.path.lastIndexOf('/') + 1)).join(', ')} `
                        + 'where it is: a view of that name already exists for the new model name.');
                }
                return edit;
            })());
        }),
        vscode.workspace.onDidRenameFiles(event => {
            const followed = moved;
            moved = [];
            void DiagramPanel.current?.followRename(event.files, followed);
        }),
        vscode.commands.registerCommand('tonto.viz.open', async (resource?: vscode.Uri, view?: unknown) => {
            const document = resource
                ? await vscode.workspace.openTextDocument(resource)
                : vscode.window.activeTextEditor?.document;
            if (!document || document.languageId !== 'tonto') {
                vscode.window.showErrorMessage('Open a .tonto file to draw it.');
                return;
            }
            // Menu invocations pass an editor-group object or selected-URI array
            // as the second argument, not a view URI.
            await DiagramPanel.open(context.extensionUri, document, view instanceof vscode.Uri ? view : undefined);
        }),
        vscode.commands.registerCommand('tonto.viz.openStates', async (resource?: vscode.Uri) => {
            const document = resource
                ? await vscode.workspace.openTextDocument(resource)
                : vscode.window.activeTextEditor?.document;
            if (!document || !isStates(document)) {
                vscode.window.showErrorMessage('Open a .state file to draw its states.');
                return;
            }
            await StatePanel.open(context.extensionUri, document);
        }),
        vscode.commands.registerCommand('tonto.viz.openExploration', () => StatePanel.openExploration(context.extensionUri)),
        vscode.commands.registerCommand('tonto.viz.openWorkspace', async () => {
            const folders = vscode.workspace.workspaceFolders;
            if (!folders?.length) {
                vscode.window.showErrorMessage('Open a workspace folder to draw its ontologies.');
                return;
            }
            await DiagramPanel.openWorkspace(context.extensionUri, folders);
        }),
        vscode.commands.registerCommand('tonto.viz.autoLayout', async () => {
            const states = statePanelInUse();
            await (states ? states.arrangeSelectedOrAll() : DiagramPanel.current?.autoLayoutSelectedOrAll());
        }),
        vscode.commands.registerCommand('tonto.viz.exportSvg', async () => {
            await (statePanelInUse() ?? DiagramPanel.current)?.exportDiagram('svg');
        }),
        vscode.commands.registerCommand('tonto.viz.exportPng', async () => {
            await (statePanelInUse() ?? DiagramPanel.current)?.exportDiagram('png');
        }),
        vscode.commands.registerCommand('tonto.viz.openView', async () => {
            if (!DiagramPanel.current) {
                vscode.window.showErrorMessage('Open a Tonto diagram before choosing a view.');
                return;
            }
            await DiagramPanel.current.chooseView();
        }),
        vscode.commands.registerCommand('tonto.viz.newView', async () => {
            if (!DiagramPanel.current) {
                vscode.window.showErrorMessage('Open a Tonto diagram before making a view.');
                return;
            }
            await DiagramPanel.current.newView();
        }),
        vscode.commands.registerCommand('tonto.viz.saveNamedView', async () => {
            if (!DiagramPanel.current) {
                vscode.window.showErrorMessage('Open a Tonto diagram before saving a named view.');
                return;
            }
            await DiagramPanel.current.saveAsNamedView();
        }),
        // The panel binds these to its own keys as well: a webview only sees a
        // keystroke while it has focus, and the palette is where a modeller
        // looks when it does not.
        vscode.commands.registerCommand('tonto.viz.undo', async () => {
            await (statePanelInUse() ?? DiagramPanel.current)?.stepBack(true);
        }),
        vscode.commands.registerCommand('tonto.viz.redo', async () => {
            await (statePanelInUse() ?? DiagramPanel.current)?.stepBack(false);
        })
    );
}

/** The state diagram, when the palette's commands mean it: it has the focus, or is the only one open. */
function statePanelInUse(): StatePanel | undefined {
    const states = StatePanel.current;
    return states && (states.isActive || !DiagramPanel.current) ? states : undefined;
}

export async function deactivate(): Promise<void> {
    await DiagramPanel.current?.dispose();
}
