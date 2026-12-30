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
    const root = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')));
    if (!root) {
        // A virtual document has a name and no folder. An empty root is read
        // as `/`, and the session then loads every model on the disk.
        throw new Error(`Cannot tell which model ${nameOf(uri)} belongs to.`);
    }
    return root;
}

/**
 * Whether the root can be told, for a panel following the editor: nobody asked
 * for that document to be drawn, so it is passed over and not an error.
 */
export function hasModelRoot(root: () => string): boolean {
    try {
        root();
        return true;
    } catch {
        return false;
    }
}

/** By name, since the language id comes from whichever tonto extension is installed. */
export function isAxioms(document: vscode.TextDocument): boolean {
    return document.uri.scheme === 'file' && isAxiomDocument(document.uri.path);
}

/** Examples of what an axiom allows and forbids, and states constructed for an ontology. */
const EXAMPLE_SCHEMES = ['tonto-example', 'tonto-example-state'];

/**
 * Virtual examples have a name for a path. The file they were made from, of
 * axioms or the ontology itself, comes after their side in the query.
 */
export function stateFileUri(uri: vscode.Uri): vscode.Uri {
    if (EXAMPLE_SCHEMES.includes(uri.scheme)) {
        const origin = vscode.Uri.parse(uri.query.slice(uri.query.indexOf(' ') + 1));
        if (origin.scheme !== 'file') {
            throw new Error('The state example does not say which file it was made from.');
        }
        return vscode.Uri.joinPath(origin, '..', nameOf(uri));
    }
    return uri.scheme === 'untitled' ? uri.with({ scheme: 'file' }) : uri;
}
