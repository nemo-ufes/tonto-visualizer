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
import type { StateExplorationSnapshot, TontoExtensionApi } from 'tonto-language';
import type { DeriveStatesInput, DisplayOptions, EdgeRoute, LayoutOptions, Placement, ViewModel } from 'tonto-view';
import {
    defaultContentOptions, defaultLayoutOptions, defaultStateDisplayOptions, deriveStates, idsAtSource,
    keepingReadable, stateAlone
} from 'tonto-view';
import { isStateDocument, ViewSession } from 'tonto-view/session';
import { autoLayout, placeStates } from 'tonto-canvas';
import { boundsOf, darkTheme, drawnSizes, fontMetrics, lightTheme, movedTo, render, sizeOf } from 'tonto-canvas/draw';
import { followsEditor, hasModelRoot, isAxioms, isDark, modelRootOf, nameOf, stateFileUri, updateMode } from './editor.js';
import { lockDiagramGroup } from './group-lock.js';
import { panelPage } from './panel-page.js';
import { isWithinFolder } from './paths.js';
import type { ExplorationAction, ExplorationControls, FromPanel, Rect, ToPanel } from './protocol.js';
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

interface InstanceLayout {
    arrangement: Arrangement;
    positions: Record<string, Rect>;
    past: Arrangement[];
    future: Arrangement[];
    isByHand: boolean;
}

const EXPLORATION_SCHEME = 'tonto-exploration';

function explorationApi() {
    // VS Code activates the declared extension dependency before the visualizer.
    const api = vscode.extensions.getExtension<Partial<TontoExtensionApi>>('nemo-ufes.tonto-vscode')?.exports
        ?.stateExploration;
    return api?.version === 1 ? api : undefined;
}

/** The file a document's states are about, and where its model starts. Throws if that cannot be told. */
function originOf(
    document: vscode.TextDocument, exploration: StateExplorationSnapshot | undefined
): { source: vscode.Uri; root: string } {
    const source = exploration ? vscode.Uri.parse(exploration.ontologyUri ?? exploration.sourceUri)
        : stateFileUri(document.uri);
    return { source, root: modelRootOf(source) };
}

export class StatePanel {
    static current: StatePanel | undefined;

    private readonly disposables: vscode.Disposable[] = [];
    private document: vscode.TextDocument | undefined;
    private root = '';
    private session: ViewSession | undefined;
    private readonly explorationApi = explorationApi();
    private exploration: StateExplorationSnapshot | undefined;
    private declarations: Pick<DeriveStatesInput, 'relationAt' | 'documentation'> | undefined;
    private drawnInstance: number | undefined;
    private readonly instanceLayouts = new Map<number, InstanceLayout>();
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
    private last: Extract<ToPanel, { type: 'model' }> | undefined;
    private readonly rasters = new Rasters(message => this.post(message));

    private constructor(private readonly panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
        panel.webview.html = panelPage(panel.webview, extensionUri, ASSET_VERSION, 'Tonto states');
        panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
        panel.webview.onDidReceiveMessage((message: FromPanel) => void this.receive(message), undefined, this.disposables);
        this.disposables.push(
            vscode.workspace.onDidChangeTextDocument(event => {
                if (!this.exploration && this.isDrawnFrom(event.document) && updateMode() === 'onType') {
                    this.schedule();
                }
            }),
            vscode.workspace.onDidSaveTextDocument(document => {
                if (!this.exploration && this.isDrawnFrom(document) && updateMode() === 'onSave') {
                    this.schedule();
                }
            }),
            vscode.workspace.onDidCloseTextDocument(document => {
                // Closed without saving, its text is gone, and the session
                // still has it.
                if (!this.exploration && document !== this.document && this.isDrawnFrom(document)) {
                    this.closedBuffers.add(document.uri.toString());
                    this.schedule();
                }
            }),
            vscode.window.onDidChangeActiveTextEditor(editor => {
                if (editor && isStates(editor.document) && followsEditor()
                    && hasModelRoot(() => originOf(editor.document, this.explorationOf(editor.document)).root)) {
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
        if (this.explorationApi) {
            this.disposables.push(this.explorationApi.onDidChange(snapshot => this.explorationChanged(snapshot)));
        }
    }

    static async openExploration(extensionUri: vscode.Uri): Promise<void> {
        const api = explorationApi();
        if (!api) {
            void vscode.window.showInformationMessage('Update the Tonto extension to open state explorations as diagrams.');
            return;
        }
        let search = api.get();
        // A search that ended without a state is still the last one, and has nothing to draw.
        if (!search?.instance && search?.status !== 'searching') {
            // Done once a first state is found. Tonto says itself why there is
            // none, and nobody has to be told that they canceled.
            await vscode.commands.executeCommand('tonto.exploreStates');
            search = api.get();
            if (!search?.instance) {
                return;
            }
        }
        await StatePanel.open(extensionUri, await vscode.workspace.openTextDocument(vscode.Uri.parse(search.previewUri)));
    }

    static async open(extensionUri: vscode.Uri, document: vscode.TextDocument): Promise<void> {
        const known = StatePanel.current;
        if (document.uri.scheme === EXPLORATION_SCHEME) {
            const api = explorationApi();
            if (!api?.get(document.uri.toString()) && known?.exploration?.previewUri !== document.uri.toString()) {
                void vscode.window.showInformationMessage(api
                    ? 'This state exploration has ended. Run Tonto: Explore States... to start another.'
                    : 'Update the Tonto extension to open state explorations as diagrams.');
                return;
            }
        }
        if (known) {
            known.panel.reveal(undefined, true);
        } else {
            // Asked before there is a panel, which a refusal would leave empty.
            originOf(document, explorationApi()?.get(document.uri.toString()));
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

    private explorationOf(document: vscode.TextDocument): StateExplorationSnapshot | undefined {
        return document.uri.scheme === EXPLORATION_SCHEME ? this.explorationApi?.get(document.uri.toString()) : undefined;
    }

    private async show(document: vscode.TextDocument): Promise<void> {
        if (document.uri.toString() !== this.document?.uri.toString()) {
            const exploration = this.explorationOf(document);
            if (document.uri.scheme === EXPLORATION_SCHEME && !exploration) {
                return;
            }
            // Before anything of the last document is let go: a document whose
            // model cannot be told leaves the panel as it was.
            const { source, root } = originOf(document, exploration);
            this.exploration = exploration;
            this.drawnInstance = undefined;
            this.instanceLayouts.clear();
            this.declarations = undefined;
            this.last = undefined;
            if (exploration) {
                this.session = undefined;
            } else {
                if (root !== this.root || !this.session) {
                    this.root = root;
                    this.session = new ViewSession({ workspace: [root] });
                    this.closedBuffers.clear();
                }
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
            this.panel.title = exploration ? `State exploration: ${nameOf(source)}` : `States: ${nameOf(document.uri)}`;
        } else if (this.exploration) {
            return;
        }
        this.document = document;
        await this.refresh();
    }

    private explorationChanged(snapshot: StateExplorationSnapshot): void {
        const previous = this.exploration;
        if (previous?.previewUri !== snapshot.previewUri) {
            return;
        }
        this.exploration = snapshot;
        if (snapshot.instance?.number !== previous.instance?.number) {
            void this.refresh();
        } else if (this.last?.states) {
            const controls = this.explorationControls(snapshot);
            this.last = { ...this.last, states: { ...this.last.states, exploration: controls } };
            this.post({ type: 'explorationStatus', exploration: controls });
        }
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
        if (this.exploration) {
            if (!isOver()) {
                await this.refreshExploration(this.exploration, isOver);
            }
            return;
        }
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

    private async refreshExploration(snapshot: StateExplorationSnapshot, isOver: () => boolean): Promise<void> {
        const { instance, ontologyUri, sourceUri } = snapshot;
        if (!instance) {
            this.send();
            return;
        }
        if (!this.declarations) {
            // Tonto already evaluated the candidate, possibly against a draft. Read the
            // structural declarations here only to draw the ends and kinds of its links.
            const ontology = vscode.Uri.parse(ontologyUri ?? sourceUri);
            const root = modelRootOf(ontology);
            const session = new ViewSession({ workspace: [root] });
            for (const open of vscode.workspace.textDocuments) {
                if (open.languageId === 'tonto' && open.uri.scheme === 'file'
                    && (open.isDirty || isWithinFolder(open.uri.fsPath, root))) {
                    await session.update(open.uri.toString(), open.getText());
                }
            }
            await session.models();
            if (isOver()) {
                return;
            }
            this.declarations = { relationAt: session.relations(), documentation: session.documentation() };
            this.panel.title = `State exploration: ${nameOf(ontology)}`;
        }
        const view = deriveStates({ states: [instance.contents], ...this.declarations, options: this.options });
        if (instance.number === this.drawnInstance) {
            await this.install(view);
        } else {
            await this.installInstance(instance.number, view, isOver);
        }
    }

    private async installInstance(number: number, view: ViewModel, isOver: () => boolean): Promise<void> {
        const previous = this.instanceLayouts.get(number);
        const arrangement = previous?.arrangement ?? { placements: {}, routes: {} };
        const positions = await this.positionsFor(view, arrangement.placements);
        if (isOver()) {
            return;
        }
        if (this.drawnInstance !== undefined) {
            const { arrangement, positions, past, future, isByHand } = this;
            this.instanceLayouts.set(this.drawnInstance, { arrangement, positions, past, future, isByHand });
        }
        this.drawnInstance = number;
        this.view = view;
        this.arrangement = arrangement;
        this.positions = previous?.positions ?? {};
        this.past = previous?.past ?? [];
        this.future = previous?.future ?? [];
        this.isByHand = previous?.isByHand ?? false;
        this.isRearranging = false;
        this.selected.clear();
        this.isFitDue = true;
        this.setPositions(positions, arrangement.placements);
        this.send();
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
        const positions = await this.positionsFor(view, placements);
        if (document === this.document) {
            this.view = view;
            this.setPositions(positions, placements);
        }
    }

    private positionsFor(view: ViewModel, placements: Record<string, Placement>): Promise<Record<string, Rect>> {
        const sizes = drawnSizes(view, this.sizes(view), placements);
        const saved = Object.fromEntries(view.nodes.flatMap(node => {
            const at = placements[node.id];
            return at ? [[node.id, { x: at.x, y: at.y, ...sizes[node.id]! }] as const] : [];
        }));
        return placeStates(view, sizes, saved, this.layoutRequest(), this.onlyShown() !== undefined);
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

    private explorationControls(snapshot: StateExplorationSnapshot): ExplorationControls {
        const { engine, where, vary, maximum, bounds, coverage, notes, status, message, instance } = snapshot;
        const settled = this.drawnInstance === snapshot.instance?.number;
        return { engine, where, vary, maximum, bounds, notes, status, message, number: this.drawnInstance,
            ...(coverage ? { coverage } : {}),
            ...(settled && instance?.target ? { example: instance.target.name } : {}),
            canGoBack: settled && snapshot.canGoBack, canGoNext: settled && snapshot.canGoNext,
            canSave: settled && snapshot.canSave };
    }

    private send(): void {
        const shown = this.shown();
        const only = this.onlyShown();
        const message: Extract<ToPanel, { type: 'model' }> = {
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
                ...(this.exploration ? { exploration: this.explorationControls(this.exploration) } : {}),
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
            case 'explorationAction':
                await this.explore(message.action);
                return;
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

    private async explore(action: ExplorationAction): Promise<void> {
        const { exploration: snapshot, explorationApi: api } = this;
        if (!api || !snapshot) {
            return;
        }
        const { canGoBack, canGoNext, canSave, status } = this.explorationControls(snapshot);
        const enabled = { previous: canGoBack, next: canGoNext, saveAsTest: canSave, cancel: status === 'searching' };
        if (enabled[action] === true) {
            try {
                await api[action](snapshot.previewUri);
            } catch (error) {
                void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        }
    }

    private async reveal(id: string): Promise<void> {
        const edge = this.view.edges.find(one => one.id === id);
        const location = (this.view.nodes.find(one => one.id === id) ?? this.view.groups.find(one => one.id === id))?.source
            ?? (edge && 'source_' in edge ? edge.source_ : undefined);
        const search = this.exploration;
        if (!location || (search && location.uri === search.previewUri
            && (search.status === 'closed' || search.instance?.number !== this.drawnInstance))) {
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
        const { positions, display, layout: { direction }, arrangement: { routes } } = this;
        const one = this.onlyShown() ? `-${shown.groups[0]!.name}` : '';
        const suffix = format ?? 'svg';
        let defaultUri = document.uri.with({ path: document.uri.path.replace(/\.state$/, `${one}.${suffix}`) });
        if (this.exploration) {
            if (this.drawnInstance === undefined) {
                return;
            }
            const source = vscode.Uri.parse(this.exploration.ontologyUri ?? this.exploration.sourceUri);
            defaultUri = vscode.Uri.joinPath(source, '..', `Instance${this.drawnInstance}.${suffix}`);
        }
        const target = await vscode.window.showSaveDialog({
            defaultUri,
            filters: { ...(format === 'png' ? {} : { SVG: ['svg'] }), ...(format === 'svg' ? {} : { PNG: ['png'] }) }
        });
        if (!target) {
            return;
        }
        try {
            const { svg } = render({
                view: shown, positions, routes, display, direction,
                theme: isDark(vscode.window.activeColorTheme) ? darkTheme : lightTheme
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
        this.document = undefined;
        this.ready = false;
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
