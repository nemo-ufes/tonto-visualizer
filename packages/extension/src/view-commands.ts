import * as vscode from 'vscode';
import { isAbsolute } from 'node:path';
import type { ViewOperation } from 'tonto-canvas/operations';
import { runViewOperation } from 'tonto-canvas/operations';
import { DiagramPanel } from './diagram-panel.js';

export function registerViewOperation(): vscode.Disposable {
    return vscode.commands.registerCommand('tonto.viz.runViewOperation', (request: ViewOperation) => {
        if (!request || [request.target, request.view, request.writeView, request.output].some(path =>
            path !== undefined && (typeof path !== 'string' || !isAbsolute(path)))) {
            throw new Error('Diagram operations require absolute filesystem paths');
        }
        const buffers = vscode.workspace.textDocuments
            .filter(document => document.isDirty && document.languageId === 'tonto' && document.uri.scheme === 'file')
            .map(document => ({ uri: document.uri.toString(), text: document.getText() }));
        return runViewOperation(request, { buffers, activeView: DiagramPanel.current?.operationView() });
    });
}
