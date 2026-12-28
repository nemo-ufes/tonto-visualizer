/**
 * The states of a `.state` file, beside the text.
 *
 * A panel of its own and not a mode of the class diagram's, so that a state
 * can be read next to the classes it is an instance of. It draws with the same
 * canvas. What it has not got is a file: a state is written to be checked and
 * is edited all the time, and where its individuals were dragged is kept only
 * for as long as the panel is open.
 */

import * as vscode from 'vscode';
import type { DisplayOptions, EdgeRoute, LayoutOptions, Placement, ViewModel } from 'tonto-view';
import {
    defaultContentOptions, defaultLayoutOptions, defaultStateDisplayOptions, deriveStates, idsAtSource,
    keepingReadable, stateAlone
} from 'tonto-view';
import { isStateDocument, ViewSession } from 'tonto-view/session';
import { autoLayout, placeStates } from 'tonto-canvas';
import { boundsOf, darkTheme, drawnSizes, fontMetrics, lightTheme, movedTo, render, sizeOf } from 'tonto-canvas/draw';
import { followsEditor, isAxioms, isDark, modelRootOf, nameOf, stateFileUri, updateMode } from './editor.js';
import { lockDiagramGroup } from './group-lock.js';
import { panelPage } from './panel-page.js';
import { isWithinFolder } from './paths.js';
import type { FromPanel, Rect, ToPanel } from './protocol.js';
import { Rasters } from './rasters.js';
import { routesAffectedBy, safeRestoredPlacements } from './restoration.js';

const DEBOUNCE = 300;
/**
 * How long the states of one file may take to evaluate. The language itself
 * allows a tenth of a second on each keystroke; this runs once typing pauses,
 * for somebody waiting to see the result.
 */
const EVALUATION_BUDGET = 2500;
const ASSET_VERSION = Date.now();
const EMPTY: ViewModel = { kind: 'states', groups: [], nodes: [], edges: [], gensets: [] };

/** Where things are, which is all that undo takes back here. */
interface Arrangement {
    placements: Record<string, Placement>;
    routes: Record<string, EdgeRoute>;
}

export class StatePanel {
    static current: StatePanel | undefined;

    private readonly disposables: vscode.Disposable[] = [];
    private document: vscode.TextDocument | undefined;
    private root = '';
    private session: ViewSession | undefined;
    /** Every state of the file, of which `shown` may be one. */
    private view: ViewModel = EMPTY;
    private arrangement: Arrangement = { placements: {}, routes: {} };
    private positions: Record<string, Rect> = {};
    private past: Arrangement[] = [];
    private future: Arrangement[] = [];
    private display: DisplayOptions = defaultStateDisplayOptions;
    private layout: LayoutOptions = defaultLayoutOptions;
    private options = { showComputed: false, showDifferences: true };
    /** The state each file was last narrowed to, by group id. */
    private readonly only = new Map<string, string>();
    /** Something was dragged since everything was last arranged, so nothing may be arranged unasked. */
    private isByHand = false;
    /** The next reading draws other links, and may set the page out again for them. */
    private isRearranging = false;
    private selected = new Set<string>();
    private readonly closedBuffers = new Set<string>();
    private pending: NodeJS.Timeout | undefined;
    /** Counts the readings asked for, so that one overtaken by the next is dropped. */
    private generation = 0;
    /**
     * Everything that changes the arrangement, one after the other. A layout
     * is not done at once, and a card dropped while one ran would be put back
     * where the layout had started from.
     */
    private work: Promise<void> = Promise.resolve();
    private ready = false;
    private isFitDue = true;
    private last: ToPanel | undefined;
    private readonly rasters = new Rasters(message => this.post(message));

    private constructor(private readonly panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
        panel.webview.html = panelPage(panel.webview, extensionUri, ASSET_VERSION, 'Tonto states');
        panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
        panel.webview.onDidReceiveMessage((message: FromPanel) => void this.receive(message), undefined, this.disposables);
        this.disposables.push(
            vscode.workspace.onDidChangeTextDocument(event => {
                if (this.isDrawnFrom(event.document) && updateMode() === 'onType') {
                    this.schedule();
                }
            }),
            vscode.workspace.onDidSaveTextDocument(document => {
                if (this.isDrawnFrom(document) && updateMode() === 'onSave') {
                    this.schedule();
                }
            }),
            vscode.workspace.onDidCloseTextDocument(document => {
                // Closed without saving, its text is gone, and the session
                // still has it.
                if (document !== this.document && this.isDrawnFrom(document)) {
                    this.closedBuffers.add(document.uri.toString());
                    this.schedule();
                }
            }),
            vscode.window.onDidChangeActiveTextEditor(editor => {
                if (editor && isStates(editor.document) && followsEditor()) {
                    void this.show(editor.document);
                }
            }),
            vscode.window.onDidChangeTextEditorSelection(event => {
                const position = event.selections[0]?.active;
                if (position && this.document && event.textEditor.document === this.document) {
                    const ids = idsAtSource(this.shown(), this.document.uri.toString(), position.line);
                    this.selected = new Set(ids);
                    this.post({ type: 'select', ids });
                }
            }),
            vscode.window.onDidChangeActiveColorTheme(theme => this.post({ type: 'theme', dark: isDark(theme) }))
        );
    }

    static async open(extensionUri: vscode.Uri, document: vscode.TextDocument): Promise<void> {
        const known = StatePanel.current;
        if (known) {
            known.panel.reveal(undefined, true);
        } else {
            const panel = vscode.window.createWebviewPanel(
                'tontoStates',
                'Tonto states',
                { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
                {
                    enableScripts: true,
                    retainContextWhenHidden: true,
                    localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out'), vscode.Uri.joinPath(extensionUri, 'media')]
                }
            );
            StatePanel.current = new StatePanel(panel, extensionUri);
            void vscode.commands.executeCommand('setContext', 'tontoVizStatesOpen', true);
            void lockDiagramGroup(panel);
        }
        await StatePanel.current!.show(document);
    }

    /** Whether the palette's commands are about this panel and not the class diagram's. */
    get isActive(): boolean {
        return this.panel.active;
    }

    private async show(document: vscode.TextDocument): Promise<void> {
        if (document.uri.toString() !== this.document?.uri.toString()) {
            const root = modelRootOf(stateFileUri(document.uri));
            if (root !== this.root || !this.session) {
                this.root = root;
                this.session = new ViewSession({ workspace: [root] });
                this.closedBuffers.clear();
            }
            this.view = EMPTY;
            this.arrangement = { placements: {}, routes: {} };
            this.positions = {};
            this.past = [];
            this.future = [];
            this.selected = new Set();
            this.isByHand = false;
            this.isRearranging = false;
            this.isFitDue = true;
            this.panel.title = `States: ${nameOf(document.uri)}`;
        }
        this.document = document;
        await this.refresh();
    }

    private schedule(): void {
        clearTimeout(this.pending);
        this.pending = setTimeout(() => void this.refresh(), DEBOUNCE);
    }

    /** After what is already under way, unless another file is shown by then. */
    private enqueue(task: () => Promise<void> | void): Promise<void> {
        const document = this.document;
        this.work = this.work.then(() => document === this.document ? task() : undefined).catch(error => {
            console.error('Tonto states:', error);
        });
        return this.work;
    }

    private refresh(): Promise<void> {
        clearTimeout(this.pending);
        const generation = ++this.generation;
        return this.enqueue(() => this.refreshNow(generation));
    }

    private async refreshNow(generation: number): Promise<void> {
        const { document, session } = this;
        const isOver = () => generation !== this.generation;
        if (!document || !session || isOver()) {
            return;
        }
        const closed = [...this.closedBuffers];
        this.closedBuffers.clear();
        for (const uri of closed) {
            try {
                await session.revert(uri);
            } catch {
                // Deleted along with its editor: nothing on disk to read back.
            }
        }
        for (const open of vscode.workspace.textDocuments) {
            if (open !== document && this.isDrawnFrom(open)) {
                await session.update(open.uri.toString(), open.getText());
            }
        }
        await session.models();
        if (isOver()) {
            return;
        }
        const source = stateFileUri(document.uri).toString();
        const states = await session.states(source, document.getText(), {
            milliseconds: EVALUATION_BUDGET, canceled: isOver
        });
        if (isOver()) {
            return;
        }
        const derived = deriveStates({
            states, relationAt: session.relations(), documentation: session.documentation(), options: this.options
        });
        // Evaluation needs a file identity to select the ontology's axioms;
        // navigation and selection still belong to the unsaved editor.
        for (const item of [...derived.nodes, ...derived.groups]) {
            if (item.source?.uri === source) {
                item.source = { ...item.source, uri: document.uri.toString() };
            }
        }
        for (const edge of derived.edges) {
            if ('source_' in edge && edge.source_?.uri === source) {
                edge.source_ = { ...edge.source_, uri: document.uri.toString() };
            }
        }
        await this.install(keepingReadable(this.view, derived));
    }

    /** Places what is new in the view and shows it. */
    private async install(view: ViewModel): Promise<void> {
        if (this.isRearranging) {
            this.isRearranging = false;
            if (!this.isByHand) {
                this.remember(this.arrangement);
                this.isFitDue = true;
                await this.place(view, {});
                this.send();
                return;
            }
        }
        const visible = new Set(this.view.nodes.map(node => node.id));
        // Back from being unreadable or undone, an individual takes its old
        // place if nothing has been put there since.
        const returning = new Set(view.nodes.map(node => node.id)
            .filter(id => !visible.has(id) && this.arrangement.placements[id]));
        const { placed } = safeRestoredPlacements(
            view.nodes.map(node => node.id), returning, this.sizes(view), this.arrangement.placements);
        await this.place(view, placed);
        this.send();
    }

    private async place(view: ViewModel, placements: Record<string, Placement>): Promise<void> {
        const document = this.document;
        const sizes = drawnSizes(view, this.sizes(view), placements);
        const saved = Object.fromEntries(view.nodes.flatMap(node => {
            const at = placements[node.id];
            return at ? [[node.id, { x: at.x, y: at.y, ...sizes[node.id]! }] as const] : [];
        }));
        const positions = await placeStates(view, sizes, saved, this.layoutRequest(), this.onlyShown() !== undefined);
        if (document === this.document) {
            this.view = view;
            this.setPositions(positions, placements);
        }
    }

    /** Takes over new positions, and drops the bends of every line whose surroundings moved. */
    private setPositions(positions: Record<string, Rect>, placements: Record<string, Placement>): void {
        const before = this.positions;
        const changed = new Set(Object.entries(positions).filter(([id, now]) => {
            const was = before[id];
            return !was || was.x !== now.x || was.y !== now.y || was.width !== now.width || was.height !== now.height;
        }).map(([id]) => id));
        this.positions = positions;
        this.arrangement = {
            placements: { ...placements, ...movedTo(positions, placements) },
            routes: this.routesWithout(changed)
        };
    }

    private routesWithout(changed: ReadonlySet<string>): Record<string, EdgeRoute> {
        const affected = new Set(routesAffectedBy(this.view, this.positions, this.arrangement.routes, changed));
        return Object.fromEntries(Object.entries(this.arrangement.routes).filter(([id]) => !affected.has(id)));
    }

    private sizes(view: ViewModel): Record<string, { width: number; height: number }> {
        return Object.fromEntries(view.nodes.map(node => [node.id, sizeOf(node, this.display)]));
    }

    private layoutRequest() {
        return { ...this.layout, routing: this.display.routing, font: fontMetrics(this.display) };
    }

    /** Arranges what is shown, or the selection, as one step that undo takes back. */
    arrange(only: readonly string[] = []): Promise<void> {
        return this.enqueue(async () => {
            const { arrangement, document } = this;
            const shown = this.shown();
            const chosen = only.filter(id => this.positions[id]);
            const sizes = drawnSizes(shown, this.sizes(shown), arrangement.placements);
            const current = Object.fromEntries(shown.nodes.map(node => [node.id, this.positions[node.id]!]));
            try {
                const { positions } = await autoLayout(shown, sizes, current, {
                    ...this.layoutRequest(), ...(chosen.length > 0 ? { only: chosen } : {})
                });
                if (document !== this.document || shown.nodes.length === 0) {
                    return;
                }
                // One state arranged alone starts from the origin, and stays
                // on the page where it is.
                const [from, to] = [boundsOf(Object.values(positions)), boundsOf(Object.values(current))];
                const [dx, dy] = this.onlyShown() && chosen.length === 0 ? [to.x - from.x, to.y - from.y] : [0, 0];
                const moved = Object.fromEntries(Object.entries(positions)
                    .map(([id, rect]) => [id, { ...rect, x: rect.x + dx, y: rect.y + dy }]));
                this.remember(arrangement);
                this.isByHand &&= chosen.length > 0 || this.onlyShown() !== undefined;
                await this.place(this.view, { ...arrangement.placements, ...movedTo(moved, arrangement.placements) });
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Could not arrange these states: ${message}`);
            }
            this.send();
        });
    }

    async arrangeSelectedOrAll(): Promise<void> {
        await this.arrange([...this.selected]);
    }

    private remember(before: Arrangement): void {
        this.past.push(before);
        this.future = [];
    }

    stepBack(backwards: boolean): Promise<void> {
        return this.enqueue(async () => {
            const [from, to] = backwards ? [this.past, this.future] : [this.future, this.past];
            // What comes back was perhaps set by hand, and was asked for either way.
            this.isByHand = true;
            const next = from.pop();
            if (!next) {
                void vscode.window.setStatusBarMessage(`Nothing to ${backwards ? 'undo' : 'redo'}`, 2000);
                return;
            }
            to.push(this.arrangement);
            await this.place(this.view, next.placements);
            this.arrangement = { ...this.arrangement, routes: next.routes };
            this.send();
        });
    }

    /** The one state to look at, if one was chosen and is still there. */
    private onlyShown(): string | undefined {
        const only = this.document && this.only.get(this.document.uri.toString());
        return this.view.groups.some(group => group.id === only) ? only : undefined;
    }

    private shown(): ViewModel {
        return stateAlone(this.view, this.onlyShown());
    }

    private send(): void {
        const shown = this.shown();
        const only = this.onlyShown();
        const message: ToPanel = {
            type: 'model',
            view: shown,
            positions: Object.fromEntries(shown.nodes.map(node => [node.id, this.positions[node.id]!])),
            routes: this.arrangement.routes,
            display: this.display,
            content: defaultContentOptions,
            layout: this.layout,
            packages: [],
            hasMultipleViews: false,
            filters: [],
            states: {
                all: this.view.groups.map(({ id, name, verdict }) => ({ id, name, verdict: verdict ?? 'unchecked' })),
                ...(only ? { only } : {}),
                ...this.options
            },
            ...(this.isFitDue ? { fit: true } : {})
        };
        this.last = message;
        this.post(message);
        if (this.ready) {
            this.isFitDue = false;
        }
    }

    private post(message: ToPanel): void {
        if (this.ready) {
            void this.panel.webview.postMessage(message);
        }
    }

    /** What the pointer did. The panel has drawn it already, unless frames had to give way. */
    private async move(moved: Record<string, Placement>, isResized: boolean): Promise<void> {
        this.remember(this.arrangement);
        this.isByHand = true;
        const placements = { ...this.arrangement.placements };
        for (const [id, at] of Object.entries(moved)) {
            const { width, height } = isResized ? at : placements[id] ?? {};
            placements[id] = {
                x: at.x, y: at.y, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height })
            };
        }
        const before = this.positions;
        await this.place(this.view, placements);
        if (Object.entries(this.positions).some(([id, { x, y }]) => {
            const was = moved[id] ?? before[id];
            return was?.x !== x || was.y !== y;
        })) {
            this.send();
        }
    }

    private async receive(message: FromPanel): Promise<void> {
        switch (message.type) {
            case 'ready':
                this.ready = true;
                this.post({ type: 'theme', dark: isDark(vscode.window.activeColorTheme) });
                if (this.last) {
                    this.post(this.last);
                    this.isFitDue = false;
                }
                return;
            case 'moved':
                await this.enqueue(() => this.move(message.positions, message.resized === true));
                return;
            case 'rerouted':
                await this.enqueue(() => {
                    this.remember(this.arrangement);
                    const { [message.edge]: _before, ...others } = this.arrangement.routes;
                    this.arrangement = {
                        ...this.arrangement,
                        routes: message.route ? { ...others, [message.edge]: message.route } : others
                    };
                });
                return;
            case 'states': {
                const { only, ...options } = message.states;
                if (only !== undefined && this.document) {
                    const key = this.document.uri.toString();
                    if (only === null) {
                        this.only.delete(key);
                    } else {
                        this.only.set(key, only);
                    }
                    this.isFitDue = true;
                    await this.enqueue(async () => {
                        await this.place(this.view, this.arrangement.placements);
                        this.send();
                    });
                }
                if (Object.keys(options).length > 0) {
                    // Links that follow run past the relators they follow
                    // from, which have to make way for them.
                    this.isRearranging ||= options.showComputed !== undefined
                        && options.showComputed !== this.options.showComputed;
                    this.options = { ...this.options, ...options };
                    await this.refresh();
                }
                return;
            }
            case 'display':
                await this.enqueue(async () => {
                    if (message.display.routing && message.display.routing !== this.display.routing) {
                        // The bends belong to the style that made them.
                        this.arrangement = { ...this.arrangement, routes: {} };
                    }
                    this.display = { ...this.display, ...message.display };
                    await this.place(this.view, this.arrangement.placements);
                    this.send();
                });
                return;
            case 'layout':
                this.layout = { ...this.layout, ...message.layout };
                await this.arrange();
                return;
            case 'autoLayout':
                await this.arrange(message.only);
                return;
            case 'undo':
            case 'redo':
                await this.stepBack(message.type === 'undo');
                return;
            case 'reveal':
                await this.reveal(message.id);
                return;
            case 'selected':
                this.selected = new Set(message.ids);
                return;
            case 'moveToNewWindow':
                this.panel.reveal(this.panel.viewColumn, false);
                await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
                return;
            case 'export':
                await this.exportDiagram(message.format);
                return;
            case 'raster':
                this.rasters.answer(message);
                return;
            default:
                // The rest is about classes, packages and saved views.
                return;
        }
    }

    private async reveal(id: string): Promise<void> {
        const edge = this.view.edges.find(one => one.id === id);
        const location = (this.view.nodes.find(one => one.id === id) ?? this.view.groups.find(one => one.id === id))?.source
            ?? (edge && 'source_' in edge ? edge.source_ : undefined);
        if (!location) {
            return;
        }
        const uri = vscode.Uri.parse(location.uri);
        const open = vscode.window.visibleTextEditors.find(one => one.document.uri.toString() === uri.toString());
        const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), {
            viewColumn: open?.viewColumn ?? vscode.ViewColumn.One, preserveFocus: false
        });
        const at = new vscode.Position(location.line, location.character);
        editor.selection = new vscode.Selection(at, at);
        editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }

    async exportDiagram(format?: 'svg' | 'png'): Promise<void> {
        const document = this.document;
        if (!document) {
            return;
        }
        const shown = this.shown();
        const one = this.onlyShown() ? `-${shown.groups[0]!.name}` : '';
        const target = await vscode.window.showSaveDialog({
            defaultUri: document.uri.with({ path: document.uri.path.replace(/\.state$/, `${one}.${format ?? 'svg'}`) }),
            filters: { ...(format === 'png' ? {} : { SVG: ['svg'] }), ...(format === 'svg' ? {} : { PNG: ['png'] }) }
        });
        if (!target) {
            return;
        }
        try {
            const { svg } = render({
                view: shown, positions: this.positions, routes: this.arrangement.routes, display: this.display,
                direction: this.layout.direction, theme: isDark(vscode.window.activeColorTheme) ? darkTheme : lightTheme
            });
            const wanted = format ?? (target.path.toLowerCase().endsWith('.png') ? 'png' : 'svg');
            await vscode.workspace.fs.writeFile(target,
                wanted === 'png' ? await this.rasters.request(svg) : Buffer.from(svg, 'utf8'));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Could not write the diagram: ${message}`);
            return;
        }
        vscode.window.showInformationMessage(`Diagram written to ${target.fsPath}`);
    }

    /** The file itself, and every model and file of axioms it can be about. */
    private isDrawnFrom(document: vscode.TextDocument): boolean {
        return document === this.document || isAxioms(document)
            || (document.languageId === 'tonto' && document.uri.scheme === 'file'
                && isWithinFolder(document.uri.fsPath, this.root));
    }

    private dispose(): void {
        StatePanel.current = undefined;
        this.generation += 1;
        clearTimeout(this.pending);
        void vscode.commands.executeCommand('setContext', 'tontoVizStatesOpen', false);
        this.disposables.forEach(one => one.dispose());
    }
}

/** By name, since the language id comes from whichever tonto extension is installed. */
export function isStates(document: vscode.TextDocument): boolean {
    return isStateDocument(document.uri.path);
}
