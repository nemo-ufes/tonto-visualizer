/** What both panels ask of the editor and its settings. */

import * as vscode from 'vscode';
import { isAxiomDocument } from 'tonto-view/session';

export function updateMode(): string {
    return vscode.workspace.getConfiguration('tonto.viz').get<string>('update') ?? 'onType';
}

export function followsEditor(): boolean {
    return vscode.workspace.getConfiguration('tonto.viz').get<boolean>('followActiveEditor') ?? true;
}

export function isDark(theme: vscode.ColorTheme): boolean {
    return theme.kind === vscode.ColorThemeKind.Dark || theme.kind === vscode.ColorThemeKind.HighContrast;
}

export function nameOf(uri: vscode.Uri): string {
    return uri.path.slice(uri.path.lastIndexOf('/') + 1);
}

/**
 * The model is every `.tonto` file under its root, so the session is opened on
 * the folder rather than on the file: a relator two directories up is part of
 * what the diagram draws.
 */
export function modelRootOf(uri: vscode.Uri): string {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) {
        return folder.uri.fsPath;
    }
    const path = uri.fsPath;
    return path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')));
}

/** By name, since the language id comes from whichever tonto extension is installed. */
export function isAxioms(document: vscode.TextDocument): boolean {
    return document.uri.scheme === 'file' && isAxiomDocument(document.uri.path);
}

/** Virtual examples carry the originating axioms URI after their side in the query. */
export function stateFileUri(uri: vscode.Uri): vscode.Uri {
    if (uri.scheme === 'tonto-example') {
        const origin = vscode.Uri.parse(uri.query.slice(uri.query.indexOf(' ') + 1));
        if (origin.scheme !== 'file') {
            throw new Error('The state example has no originating axioms file.');
        }
        return vscode.Uri.joinPath(origin, '..', nameOf(uri));
    }
    return uri.scheme === 'untitled' ? uri.with({ scheme: 'file' }) : uri;
}
