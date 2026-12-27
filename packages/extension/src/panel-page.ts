/** The document both panels are: the same toolbar, viewport and script, under one security policy. */

import * as vscode from 'vscode';
import { PANEL_BODY } from './webview/skeleton.js';

export function panelPage(webview: vscode.Webview, extensionUri: vscode.Uri, assetVersion: number, title: string): string {
    const script = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview.js'))
        .with({ query: `v=${assetVersion}` });
    const style = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'canvas.css'))
        .with({ query: `v=${assetVersion}` });
    const nonce = nonceOf();
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; worker-src blob:;">
<link href="${style}" rel="stylesheet">
<title>${title}</title>
</head>
<body>
${PANEL_BODY}
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}

function nonceOf(): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    return Array.from({ length: 32 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}
