/**
 * The diagram, beside the text.
 *
 * One panel, following the editor. It holds the session that reads the model,
 * the arrangement that says where things are, and the webview that draws them;
 * everything else here is keeping those three in step as the model is typed.
 */

import * as vscode from 'vscode';
import type { ContentOptions, DisplayOptions, ViewDiagram, ViewFile, ViewModel, ViewRelation } from 'tonto-view';
import {
    contentAfter, derive, derivePackages, deriveWorkspacePackages, emptyViewFile, expandInverseIds, filterDerivedMaterial,
    idsAtSource, nodesInSelection, PackageNames, packagesInScope, reconcile, renamedId, renamesBetween
} from 'tonto-view';
import { isAxiomDocument, ViewSession } from 'tonto-view/session';
import type { ViewMove } from './rename.js';
import { autoLayout } from 'tonto-canvas';
import { darkTheme, drawnSizes, lightTheme, movedTo, placeNewNodes, render, sizeOf } from 'tonto-canvas/draw';
import { filterItemsOf, filterView } from './filters.js';
import { lockDiagramGroup } from './group-lock.js';
import { isWithinFolder } from './paths.js';
import type { FilterItem, FromPanel, Rect, ToPanel } from './protocol.js';
import { routesAffectedBy, safeRestoredPlacements } from './restoration.js';
import {
    createViewFile, diagramOfView, labelOfView, modelClaimingView, ViewStore, viewChoicesFor, viewFileExists,
    viewNameFor, viewNameOf, viewToShow, viewUriFor
} from './view-store.js';
import { PANEL_BODY } from './webview/skeleton.js';
import { ViewRenames } from './view-renames.js';
import type { Readings } from './readings.js';

type Model = Awaited<ReturnType<ViewSession['models']>>[number];

const DEBOUNCE = 300;
const WORKSPACE_CONFIRMATION_CLASS_LIMIT = 100;

/**
 * A relator reifies the material relation between its mediated classes. Make
 * that path part of the graph ELK arranges: an edge into the relator followed
 * by an edge out gives it an intermediate rank and makes neighbouring nodes
 * leave room for it.
 */
function prioritizeRelatorPaths(view: ViewModel, materials: readonly ViewRelation[]): ViewModel {
    const relators = new Set(view.nodes
        .filter(node => node.stereotype === 'relator').map(node => node.id));
    const materialFor = new Map<string, ViewRelation>();
    for (const material of materials) {
        for (const id of material.derivedFrom ?? []) {
            if (relators.has(id) && !materialFor.has(id)) {
                materialFor.set(id, material);
            }
        }
    }

    const mediationEdges = view.edges.filter((edge): edge is ViewRelation =>
        edge.kind === 'relation' && edge.stereotype === 'mediation');
    const mediationsFor = new Map<string, ViewRelation[]>();
    for (const edge of mediationEdges) {
        const relator = relators.has(edge.source) ? edge.source
            : relators.has(edge.target) ? edge.target : undefined;
        if (relator) {
            const edges = mediationsFor.get(relator) ?? [];
            edges.push(edge);
            mediationsFor.set(relator, edges);
        }
    }
    const directions = new Map<string, Pick<ViewRelation, 'source' | 'target'>>();
    for (const relator of relators) {
        const mediations = mediationsFor.get(relator) ?? [];
        const classAt = (edge: ViewRelation) => edge.source === relator ? edge.target : edge.source;
        const material = materialFor.get(relator);
        const sourceMediation = material
            ? mediations.find(edge => classAt(edge) === material.source)
            : mediations[0];
        const targetMediation = material
            ? mediations.find(edge => classAt(edge) === material.target)
            : mediations.find(edge => edge.id !== sourceMediation?.id);
        if (!sourceMediation || !targetMediation || sourceMediation.id === targetMediation.id) {
            continue;
        }
        const sourceClass = classAt(sourceMediation);
        const targetClass = classAt(targetMediation);
        // Use a derived material relation's reading when it names this
        // relator. Otherwise, the declaration order of its two mediations is
        // the stable direction. In both cases the layout path runs through
        // the relator, while the displayed edges keep their model direction.
        directions.set(sourceMediation.id, { source: sourceClass, target: relator });
        directions.set(targetMediation.id, { source: relator, target: targetClass });
    }

    if (directions.size === 0) {
        return view;
    }
    const edges = view.edges.map(edge => {
        const direction = directions.get(edge.id);
        return direction ? { ...edge, ...direction } : edge;
    });
    return { ...view, edges };
}

/**
 * Busts the webview's cache of its own script and stylesheet.
 *
 * `webview.js` and `canvas.css` are asked for by the same URL every time --
 * the version in `package.json` does not move between builds -- and Chromium
 * is entitled to keep answering from cache across a `Reload Window`, which
 * restarts the extension host but not necessarily the webview's cache
 * partition. One value per activation of this extension, so every panel this
 * process ever opens agrees on it, and a stale one cannot survive past the
 * reload that would have fixed it anyway.
 */
const ASSET_VERSION = Date.now();

/** How long after the model last changed its reading is kept. */
const READING_SETTLE = 5000;

export class DiagramPanel {
    static current: DiagramPanel | undefined;
    /** Where the last reading of each model is kept; set when the extension starts. */
    static readings: Readings | undefined;

    private readonly disposables: vscode.Disposable[] = [];
    private session: ViewSession | undefined;
    private store: ViewStore | undefined;
    private document: vscode.TextDocument | undefined;
    private workspaceFolders: string[] | undefined;
    private workspaceFolderItems: readonly vscode.WorkspaceFolder[] | undefined;
    private workspaceDiagram: 'packages' | 'classes' = 'packages';
    private readonly expandedOntologies = new Set<string>();
    private hasMultipleViews = false;
    private view: ViewModel = { groups: [], nodes: [], edges: [], gensets: [] };
    /** The last successfully derived model, before modeller-owned filters. */
    private catalog: ViewModel = { groups: [], nodes: [], edges: [], gensets: [] };
    /** The complete model, retained so Arrange can use hidden derived relations. */
    private completeCatalog: ViewModel = { groups: [], nodes: [], edges: [], gensets: [] };
    private positions: Record<string, Rect> = {};
    private pending: NodeJS.Timeout | undefined;
    private ready = false;
    /** Invalidates asynchronous work started for an editor that is no longer current. */
    private generation = 0;
    /** Only the newest arrangement request may replace positions or routes. */
    private layoutRequest = 0;
    private refreshes: Promise<void> = Promise.resolve();
    /**
     * The view each document was last shown in.
     *
     * The panel follows the editor, so without this a named view lasted only
     * as long as the modeller stayed in one file: a glance at another model and
     * back reopened the default arrangement, and nothing said it had.
     */
    private readonly viewOfDocument = new Map<string, vscode.Uri>();
    private availablePackages: string[] = [];
    private availableClassCount = 0;
    private focusPackages: string[] = [];
    private ontologyName: string | undefined;
    private ontologyPackages: string[] | undefined;
    private ontologyDiagram: 'packages' | 'classes' = 'packages';
    private filters: FilterItem[] = [];
    private visibleNodeIds = new Set<string>();
    private hasPresentedView = false;
    /** The first drawing of an opened view should fill its viewport, exactly once. */
    private fitNextView = true;
    private selected = new Set<string>();
    /**
     * Documents closed since the last refresh, whose editor text the session
     * may still hold. Closing without saving discards that text, and a diagram
     * that kept drawing it showed edits that exist nowhere any more.
     */
    private readonly closedBuffers = new Set<string>();
    /** Renames on their way to the views that are not open. */
    private readonly viewRenames = new ViewRenames();
    /** What the session reads, by which its last reading is kept. */
    private readingRoot: string | undefined;
    /** Whether this view has been compared with the reading kept from before it opened. */
    private readingCompared = false;
    private lastModels: Model[] | undefined;
    /** The whole model, derived from `lastModels` only when asked for. */
    private whole: { models: Model[]; view: ViewModel } | undefined;
    private readingTimer: NodeJS.Timeout | undefined;
    /** Saved positions of the open view that name nothing the model has. */
    private orphans: string[] = [];
    private disposal: Promise<void> | undefined;
    /** The last message built, so a panel that becomes ready late still gets it. */
    private last: ToPanel | undefined;
    /** Rasterising is a round trip to the panel, so each one is answered by id. */
    private rasterRequest = 0;
    private readonly rasters = new Map<number, {
        resolve: (bytes: Uint8Array) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
    }>();

    private constructor(private readonly panel: vscode.WebviewPanel, private readonly extensionUri: vscode.Uri) {
        panel.webview.html = this.html();
        panel.onDidDispose(() => void this.dispose(), undefined, this.disposables);
        panel.webview.onDidReceiveMessage(
            (message: FromPanel) => void this.receive(message), undefined, this.disposables);

        this.disposables.push(vscode.workspace.onDidChangeTextDocument(event => {
            if (this.isDrawnFrom(event.document) && updateMode() === 'onType') {
                this.schedule();
            }
        }));
        this.disposables.push(vscode.workspace.onDidSaveTextDocument(document => {
            if (this.isDrawnFrom(document) && updateMode() === 'onSave') {
                this.schedule();
            }
        }));
        this.disposables.push(vscode.workspace.onDidCloseTextDocument(document => {
            if ((document.languageId === 'tonto' || isAxioms(document)) && this.isDrawnFrom(document)) {
                this.closedBuffers.add(document.uri.toString());
                this.schedule();
            }
        }));
        this.disposables.push(vscode.window.onDidChangeActiveTextEditor(editor => {
            if (!this.workspaceFolders && editor?.document.languageId === 'tonto' && followsEditor()) {
                void this.show(editor.document);
            }
        }));
        // The cursor sitting in a declaration selects it in the diagram, which is
        // the cheap half of side-by-side: the reader never has to hunt for the box
        // that goes with the line they are on.
        this.disposables.push(vscode.window.onDidChangeTextEditorSelection(event => {
            if (!this.workspaceFolders && event.textEditor.document === this.document) {
                this.selectAt(event.selections[0]?.active);
            }
        }));
        this.disposables.push(vscode.window.onDidChangeActiveColorTheme(theme => {
            this.post({ type: 'theme', dark: isDark(theme) });
        }));
    }

    static async open(
        extensionUri: vscode.Uri, document: vscode.TextDocument, viewUri?: vscode.Uri
    ): Promise<void> {
        if (DiagramPanel.current) {
            DiagramPanel.current.panel.reveal(vscode.ViewColumn.Beside, true);
            await DiagramPanel.current.show(document, viewUri);
            return;
        }
        const panel = vscode.window.createWebviewPanel(
            'tontoDiagram',
            'Tonto diagram',
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out'), vscode.Uri.joinPath(extensionUri, 'media')]
            }
        );
        DiagramPanel.current = new DiagramPanel(panel, extensionUri);
        vscode.commands.executeCommand('setContext', 'tontoVizOpen', true);
        void lockDiagramGroup(panel);
        await DiagramPanel.current.show(document, viewUri);
    }

    /** Opens a workspace-scoped diagram, independent of the active editor. */
    static async openWorkspace(extensionUri: vscode.Uri, folders: readonly vscode.WorkspaceFolder[]): Promise<void> {
        if (DiagramPanel.current) {
            DiagramPanel.current.panel.reveal(vscode.ViewColumn.Beside, true);
            await DiagramPanel.current.showWorkspace(folders);
            return;
        }
        const panel = vscode.window.createWebviewPanel(
            'tontoDiagram', 'Tonto workspace diagram', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out'), vscode.Uri.joinPath(extensionUri, 'media')]
            }
        );
        DiagramPanel.current = new DiagramPanel(panel, extensionUri);
        vscode.commands.executeCommand('setContext', 'tontoVizOpen', true);
        void lockDiagramGroup(panel);
        await DiagramPanel.current.showWorkspace(folders);
    }

    private async showWorkspace(
        folders: readonly vscode.WorkspaceFolder[], diagram: 'packages' | 'classes' = 'packages'
    ): Promise<void> {
        const paths = folders.map(folder => folder.uri.fsPath);
        const base = workspaceViewBase(folders);
        const modelUri = vscode.Uri.joinPath(base, '.workspace.tonto');
        const uri = workspaceViewUri(base, diagram);
        const generation = ++this.generation;
        this.layoutRequest += 1;
        clearTimeout(this.pending);
        this.pending = undefined;
        this.fitNextView = true;
        const session = new ViewSession({ workspace: paths });
        // A view read before a queued rename reached it would write the old
        // names back over it.
        await this.viewRenames.flush();
        await this.keepReading();
        const store = await ViewStore.open(modelUri, undefined, saveArrangement(), uri);
        if (generation !== this.generation) {
            await store.dispose();
            return;
        }
        await this.store?.dispose();
        if (generation !== this.generation) {
            await store.dispose();
            return;
        }
        this.document = undefined;
        this.hasMultipleViews = false;
        this.workspaceFolders = paths;
        this.workspaceFolderItems = [...folders];
        this.workspaceDiagram = diagram;
        this.ontologyDiagram = diagram;
        this.ontologyName = undefined;
        this.ontologyPackages = undefined;
        this.panel.title = `Tonto workspace diagram — ${diagram}`;
        this.session = session;
        this.store = store;
        this.startReading([...paths].sort().join('\n'));
        this.view = { groups: [], nodes: [], edges: [], gensets: [] };
        this.catalog = { groups: [], nodes: [], edges: [], gensets: [] };
        this.completeCatalog = { groups: [], nodes: [], edges: [], gensets: [] };
        this.positions = {};
        this.filters = [];
        this.visibleNodeIds = new Set();
        this.selected = new Set();
        this.hasPresentedView = false;
        await this.refresh();
    }

    /** Points the diagram at a document, loading its arrangement. */
    async show(document: vscode.TextDocument, requestedView?: vscode.Uri): Promise<void> {
        this.workspaceFolders = undefined;
        this.workspaceFolderItems = undefined;
        const viewUri = viewToShow(
            document.uri,
            requestedView,
            this.document && this.store
                ? { document: this.document.uri, view: this.store.location }
                : undefined,
            this.viewOfDocument
        );
        const generation = ++this.generation;
        this.layoutRequest += 1;
        clearTimeout(this.pending);
        this.pending = undefined;
        if (this.document === document && this.store?.location.toString() === viewUri.toString()) {
            this.schedule();
            return;
        }
        this.fitNextView = true;
        const folder = modelRootOf(document.uri);
        const session = new ViewSession({ workspace: [folder] });
        await this.viewRenames.flush();
        await this.keepReading();
        const store = await ViewStore.open(document.uri, undefined, saveArrangement(), viewUri);
        if (generation !== this.generation) {
            await store.dispose();
            return;
        }
        const hasMultipleViews = (await viewChoicesFor(document.uri)).length > 1;
        if (generation !== this.generation) {
            await store.dispose();
            return;
        }
        await this.store?.dispose();
        if (generation !== this.generation) {
            await store.dispose();
            return;
        }
        this.document = document;
        this.viewOfDocument.set(document.uri.toString(), viewUri);
        this.hasMultipleViews = hasMultipleViews;
        this.panel.title = this.diagramTitle(document.uri, viewUri);
        this.ontologyDiagram = diagramOfView(store.state, viewNameFor(document.uri, viewUri));
        this.session = session;
        this.store = store;
        this.startReading(folder);
        this.view = { groups: [], nodes: [], edges: [], gensets: [] };
        this.catalog = { groups: [], nodes: [], edges: [], gensets: [] };
        // Another document's reading is no evidence of a rename in this one.
        this.completeCatalog = { groups: [], nodes: [], edges: [], gensets: [] };
        this.positions = {};
        this.filters = [];
        this.visibleNodeIds = new Set();
        this.selected = new Set();
        this.hasPresentedView = false;
        await this.refresh();
    }

    /** Writes the arrangement now, so a file about to be moved holds all of it. */
    async flushView(): Promise<void> {
        // A rename still queued for another view would otherwise be written
        // to where that view used to be, and put it back.
        await this.viewRenames.flush();
        await this.store?.write();
    }

    /**
     * Follows a rename of the model on screen to its new name, and its view to
     * where the rename moved it.
     *
     * The editor reopens a renamed file as a new document, and the panel
     * follows that only when the editor is the active one; a panel left on
     * the old document would go on reading a file that no longer exists.
     */
    async followRename(files: ReadonlyArray<{ oldUri: vscode.Uri; newUri: vscode.Uri }>, moved: readonly ViewMove[]): Promise<void> {
        const store = this.store;
        const document = this.document;
        if (!store || !document) {
            return;
        }
        const renamed = files.find(file => file.oldUri.toString() === document.uri.toString());
        const view = moved.find(move => move.from.toString() === store.location.toString())?.to;
        if (view) {
            store.relocate(view);
        }
        if (!renamed) {
            return;
        }
        const next = await vscode.workspace.openTextDocument(renamed.newUri);
        if (this.document === document) {
            await this.show(next, view ?? viewUriFor(renamed.newUri, viewNameFor(renamed.oldUri, store.location)));
        }
    }

    /**
     * The Views menu: another arrangement of the current model, or a new one.
     *
     * Making a view is offered here as well as in the palette, because the
     * panel is where somebody looking at a diagram looks for another one, and
     * the chooser used to appear only once a second view existed -- so the
     * first could not be made from the diagram at all.
     */
    async chooseView(): Promise<void> {
        const document = this.document;
        if (!document) {
            return;
        }
        const open = this.store?.location.toString();
        // Which one is open is said in its own row rather than by moving it to
        // the top: the list is short and in a settled order, and a name a
        // reader is looking for should be where it was last time.
        const choices: Array<vscode.QuickPickItem & { uri?: vscode.Uri; action?: 'new' | 'duplicate' }> = [
            { label: '$(add) New View…', description: 'the same content, arranged afresh', action: 'new' },
            { label: '$(copy) Duplicate View…', description: 'this view and its arrangement, under a new name', action: 'duplicate' },
            { label: 'Views', kind: vscode.QuickPickItemKind.Separator },
            ...(await viewChoicesFor(document.uri)).map(choice =>
                choice.uri.toString() === open
                    ? { ...choice, description: `${choice.description} — open` }
                    : choice)
        ];
        const picked = await vscode.window.showQuickPick(choices, {
            title: 'Diagram Views',
            placeHolder: 'Choose an arrangement of this model, or make another'
        });
        if (picked?.action === 'new') {
            await this.newView();
        } else if (picked?.action === 'duplicate') {
            await this.saveAsNamedView();
        } else if (picked?.uri && document === this.document) {
            await this.show(document, picked.uri);
        }
    }

    /**
     * A new view of what the current one draws: the same packages, filters
     * and display options, with nothing placed, routed or hidden, so it opens
     * arranged automatically -- the same content, drawn again.
     */
    async newView(): Promise<void> {
        const document = this.document;
        const store = this.store;
        if (!document || !store) {
            return;
        }
        const target = await this.askViewName(document, store, 'New Diagram View', 'Roles and relators');
        if (!target || store !== this.store || document !== this.document) {
            return;
        }
        const { hidden: _hidden, ...content } = store.state.content;
        const file: ViewFile = {
            ...emptyViewFile(store.state.focus),
            diagram: this.viewDiagram(),
            content,
            display: { ...store.state.display },
            layout: { ...store.state.layout }
        };
        try {
            await createViewFile(target, file);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Could not create the view: ${message}`);
            return;
        }
        if (store === this.store && document === this.document) {
            await this.show(document, target);
        }
    }

    /** Makes the current content and arrangement a separately named document. */
    async saveAsNamedView(): Promise<void> {
        const document = this.document;
        const store = this.store;
        if (!document || !store) {
            return;
        }
        const target = await this.askViewName(document, store, 'Duplicate Diagram View', 'Core taxonomy');
        if (!target || store !== this.store || document !== this.document) {
            return;
        }
        try {
            // Said outright in the copy: a view read from a file that predates
            // the field is a package or class diagram by its name, and the
            // copy's name no longer says which.
            await store.copyTo(target, { diagram: this.viewDiagram() });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Could not save the named view: ${message}`);
            return;
        }
        if (store === this.store && document === this.document) {
            await this.show(document, target);
            vscode.window.showInformationMessage(`Saved ${nameOf(target)}.`);
        }
    }

    /** Which diagram the open view draws, for a view made from it to draw too. */
    private viewDiagram(): ViewDiagram {
        return this.ontologyName ? this.ontologyDiagram : 'classes';
    }

    /**
     * Asks for a view's name and returns where it is written, or nothing when
     * the modeller cancels or the name cannot be used.
     */
    private async askViewName(
        document: vscode.TextDocument, store: ViewStore, title: string, placeHolder: string
    ): Promise<vscode.Uri | undefined> {
        // On a manifest the name `classes` already means its class diagram,
        // which the Classes button opens; a view of another kind under it
        // would be opened by that button too.
        const reserved = this.ontologyName ? 'classes' : undefined;
        const entered = await vscode.window.showInputBox({
            title,
            prompt: "The view is stored under the model's views folder and can be committed with it.",
            placeHolder,
            validateInput: value => {
                const name = viewNameOf(value);
                if (!name) {
                    return 'Enter a name containing a letter or number.';
                }
                return name === reserved
                    ? 'This ontology\'s class diagram is already called "classes"; choose another name.'
                    : undefined;
            }
        });
        const name = entered === undefined ? undefined : viewNameOf(entered);
        if (!name || name === reserved) {
            return undefined;
        }
        const target = viewUriFor(document.uri, name);
        if (store.location.toString() === target.toString()) {
            vscode.window.showInformationMessage(`This is already the ${labelOfView(name)} view.`);
            return undefined;
        }
        const claimant = await modelClaimingView(document.uri, name);
        if (claimant) {
            vscode.window.showErrorMessage(
                `${nameOf(target)} is where ${claimant} keeps its own diagram. Choose another name.`);
            return undefined;
        }
        if (await viewFileExists(target)) {
            const replace = await vscode.window.showWarningMessage(
                `${nameOf(target)} already exists. Replace it?`,
                { modal: true }, 'Replace');
            if (replace !== 'Replace') {
                return undefined;
            }
        }
        return target;
    }

    /**
     * Arranges the diagram, and leaves the previous picture intact if ELK cannot.
     *
     * `superseded` is not `failed`: a newer request -- the second click of a
     * quick `+ +`, a drag, a keystroke -- owns the arrangement now. Treating
     * the two alike had the layout options undo whatever step came last, which
     * was the newer request's own.
     */
    async autoLayoutNow(only?: string[]): Promise<'arranged' | 'failed' | 'superseded'> {
        const store = this.store;
        if (!store) {
            return 'superseded';
        }
        const request = ++this.layoutRequest;
        const view = this.view;
        const previous = this.positions;
        const arrangeDerivedRelators = store.state.content.derivedMaterialMode !== 'relations'
            && view.kind !== 'packages';
        const hidden = store.state.content.hidden ?? [];
        const layoutView = arrangeDerivedRelators
            ? prioritizeRelatorPaths(
                filterView(filterDerivedMaterial(this.completeCatalog, 'relators'), hidden),
                this.completeCatalog.edges.filter((edge): edge is ViewRelation =>
                    edge.kind === 'relation' && edge.stereotype === 'material'
                    && !hidden.includes(edge.id))
            )
            : view;
        const layoutNodeIds = new Set(layoutView.nodes.map(node => node.id));
        const layoutOnly = only?.filter(id => layoutView.nodes.some(node => node.id === id));
        // The size each card is drawn at, not the size its content needs: a card
        // the modeller widened is arranged around at the width they gave it,
        // and its neighbours are placed clear of that rather than under it.
        const sizes = drawnSizes(layoutView, this.sizes(store.state.display), store.state.nodes);
        const layoutCurrent = arrangeDerivedRelators
            ? Object.fromEntries(Object.entries(this.positions).filter(([id]) => layoutNodeIds.has(id)))
            : this.positions;
        let laid;
        try {
            laid = await autoLayout(layoutView, sizes, layoutCurrent, {
                ...store.state.layout,
                ...(arrangeDerivedRelators ? {
                    associationDistance: Math.min(180, Math.round(store.state.layout.associationDistance * 1.5))
                } : {}),
                routing: store.state.display.routing,
                taxonomyOnly: store.state.display.taxonomyOnly,
                partonomyOnly: store.state.display.partonomyOnly,
                packageContainers: store.state.display.showPackageGroups,
                ...(only ? { only: layoutOnly } : {})
            });
        } catch (error) {
            if (request !== this.layoutRequest || store !== this.store || view !== this.view) {
                return 'superseded';
            }
            const message = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Could not arrange this model: ${message}`);
            // Everything stays where it was, and is drawn: the arrangement that
            // failed is the one nobody sees.
            this.send();
            return 'failed';
        }
        if (request !== this.layoutRequest || store !== this.store || view !== this.view) {
            return 'superseded';
        }
        this.positions = laid.positions;
        store.move(movedTo(laid.positions, store.state.nodes));
        // Only an orthogonal drawing has routes to keep; a straight one is
        // recomputed from the boxes, so what is on screen after an arrange is
        // the same kind of line as after a drag.
        const subject = only ? new Set(only) : undefined;
        const replaced = new Set<string>();
        for (const edge of view.edges) {
            if (!subject || subject.has(edge.source) || subject.has(edge.target)) {
                const route = arrangeDerivedRelators
                    || (subject && (!subject.has(edge.source) || !subject.has(edge.target)))
                    ? undefined
                    : laid.routes[edge.id] ? { points: laid.routes[edge.id]! } : undefined;
                store.reroute(edge.id, route);
                if (route) {
                    replaced.add(edge.id);
                }
            }
        }
        if (subject) {
            const moved = new Set([...subject].filter(id => {
                const before = previous[id];
                const after = laid.positions[id];
                return before !== undefined && after !== undefined
                    && (before.x !== after.x || before.y !== after.y
                        || before.width !== after.width || before.height !== after.height);
            }));
            this.dropRoutesAffectedBy(moved, store, replaced);
        }
        this.send();
        return 'arranged';
    }

    async autoLayoutSelectedOrAll(): Promise<void> {
        // A chosen generalization set is the classes it holds: it has no place
        // of its own to arrange, and a taxonomy is what a shared triangle is.
        const only = nodesInSelection(this.view, this.selected)
            .filter(id => this.positions[id] !== undefined);
        await this.autoLayoutNow(only.length > 0 ? only : undefined);
    }

    /**
     * Writes the diagram out, as the drawing or as a picture of it.
     *
     * Without a format the file decides: the dialog offers both, and a name
     * ending in `.png` is a request for one. Which is how a Save As has always
     * worked, and one button fewer on a toolbar that is already full.
     */
    async exportDiagram(format?: 'svg' | 'png'): Promise<void> {
        const store = this.store;
        if (!store) {
            return;
        }
        const suggested = format ?? 'svg';
        // A workspace diagram has no document to name the file after, and
        // returning for want of one left its Export button doing nothing.
        const defaultUri = this.document
            ? this.document.uri.with({ path: this.document.uri.path.replace(/\.tonto$/, `.${suggested}`) })
            : this.workspaceFolderItems?.length
                ? vscode.Uri.joinPath(workspaceViewBase(this.workspaceFolderItems),
                    `workspace-${this.workspaceDiagram}.${suggested}`)
                : undefined;
        const target = await vscode.window.showSaveDialog({
            ...(defaultUri ? { defaultUri } : {}),
            filters: format === 'png' ? { PNG: ['png'] }
                : format === 'svg' ? { SVG: ['svg'] }
                    : { SVG: ['svg'], PNG: ['png'] }
        });
        if (!target) {
            return;
        }
        const drawn = render({
            view: this.view,
            positions: this.positions,
            routes: store.state.edges,
            display: store.state.display,
            direction: store.state.layout.direction,
            theme: isDark(vscode.window.activeColorTheme) ? darkTheme : lightTheme
        });
        const wanted = format ?? (target.path.toLowerCase().endsWith('.png') ? 'png' : 'svg');
        try {
            const bytes = wanted === 'png'
                ? await this.rasterise(drawn.svg)
                : Buffer.from(drawn.svg, 'utf8');
            await vscode.workspace.fs.writeFile(target, bytes);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Could not write the diagram: ${message}`);
            return;
        }
        vscode.window.showInformationMessage(`Diagram written to ${target.fsPath}`);
    }

    /** Kept for the command id the extension has always contributed. */
    async exportSvg(): Promise<void> {
        await this.exportDiagram('svg');
    }

    /**
     * Asks the panel to draw the SVG as pixels, since only a browser can.
     *
     * Twice the size, because a diagram exported to be looked at is read on a
     * screen that is usually denser than the one it was drawn on, and a class
     * name at one pixel per point is soft on every one of them.
     */
    private rasterise(svg: string): Promise<Uint8Array> {
        if (!this.ready) {
            return Promise.reject(new Error('the diagram panel is not open'));
        }
        const id = ++this.rasterRequest;
        return new Promise<Uint8Array>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.rasters.delete(id);
                reject(new Error('the panel did not answer in time'));
            }, 20000);
            this.rasters.set(id, { resolve, reject, timer });
            this.post({ type: 'rasterise', id, svg, scale: 2 });
        });
    }

    private schedule(): void {
        clearTimeout(this.pending);
        this.pending = setTimeout(() => void this.refresh(), DEBOUNCE);
    }

    /**
     * Re-reads the model and redraws.
     *
     * A model that does not parse leaves the previous picture on screen with a
     * note saying so. Someone typing a class name spends most of their keystrokes
     * in that state, and blanking the diagram for each of them would make the
     * panel useless exactly when it is being watched.
     */
    private refresh(): Promise<void> {
        this.layoutRequest += 1;
        const generation = this.generation;
        const refresh = this.refreshes.then(async () => this.refreshNow(generation));
        this.refreshes = refresh.catch(() => undefined);
        return refresh;
    }

    private async refreshNow(generation: number): Promise<void> {
        if (generation !== this.generation) {
            return;
        }
        const session = this.session;
        const store = this.store;
        const document = this.document;
        const workspaceFolders = this.workspaceFolders;
        if (!session || !store || (!document && !workspaceFolders)) {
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
        if (document) {
            // A closed document's text is what it held when it closed, saved
            // or not; the file on disk is what the model now is.
            if (!document.isClosed) {
                await session.update(document.uri.toString(), document.getText());
            }
        } else {
            for (const open of vscode.workspace.textDocuments) {
                if (open.languageId === 'tonto' && this.inWorkspace(open.uri)) {
                    await session.update(open.uri.toString(), open.getText());
                }
            }
        }
        for (const open of vscode.workspace.textDocuments) {
            if (isAxioms(open)) {
                await session.update(open.uri.toString(), open.getText());
            }
        }
        if (generation !== this.generation
            || session !== this.session || store !== this.store || document !== this.document
            || workspaceFolders !== this.workspaceFolders) {
            return;
        }
        const errors = document
            ? await session.parseErrors(document.uri.toString())
            : workspaceFolders ? (await Promise.all(vscode.workspace.textDocuments
                .filter(open => open.languageId === 'tonto' && this.inWorkspace(open.uri))
                .map(open => session.parseErrors(open.uri.toString())))).flat() : [];
        if (errors.length > 0 && this.catalog.nodes.length > 0) {
            this.installView(filterView(this.catalog, store.state.content.hidden ?? []), store);
            this.send(errors[0]);
            return;
        }

        const models = await session.models();
        const axioms = await session.axioms();
        if (generation !== this.generation
            || session !== this.session || store !== this.store || document !== this.document
            || workspaceFolders !== this.workspaceFolders) {
            return;
        }
        this.availableClassCount = session.classCount(models);
        const focused = document ? await session.modelsOf(document.uri.toString(), models) : models;
        // A manifest declares no classes to draw: it is drawn as the package
        // diagram of the ontology it bundles.
        const outline = document ? await session.outline(document.uri.toString()) : undefined;
        const workspaceOntologies = workspaceFolders ? await session.workspaceOntologies(models) : undefined;
        // Named as `derive` names them, from the same models: two ontologies'
        // `core` are two packages to tick, and a view of one file is a view of
        // its own `core` alone.
        const names = new PackageNames(models);
        const namesOf = (some: Model[]) => [...new Set(some
            .flatMap(model => model.packages.map(one => names.of(one)))
            .filter((name): name is string => name !== undefined))];
        this.availablePackages = namesOf(models).sort();
        this.focusPackages = namesOf(focused);
        // `focusPackages` and `availablePackages` are only good from here on --
        // read before this point (as the scope this file or the whole workspace
        // resolves to) they are last refresh's, which on the very first refresh
        // of a newly opened document is nothing at all: the diagram drew empty
        // until some unrelated change asked for a second one.
        this.ontologyName = outline?.name;
        this.ontologyPackages = outline?.packages.filter(one => one.available)
            .map(one => names.inOntology(outline.name, one.name));
        if (workspaceFolders) {
            this.ontologyName = undefined;
            this.ontologyPackages = undefined;
        }
        if (this.ontologyPackages) {
            this.availablePackages = this.ontologyPackages;
        }
        const content = this.effectiveContent(store.state.content);
        const ontologyPackages = this.ontologyPackages;
        const deriveWith = (options: ContentOptions) => workspaceFolders && this.workspaceDiagram === 'packages'
            ? deriveWorkspacePackages(workspaceOntologies ?? [], this.expandedOntologies)
            : outline && this.ontologyDiagram === 'packages' ? derivePackages(outline) : derive({
            models,
            ...(this.focusPackages[0] ? { focus: this.focusPackages[0] } : {}),
            documentation: session.documentation(),
            axioms,
            options: outline && ontologyPackages
                ? { ...options, includedPackages: options.includedPackages ?? ontologyPackages }
                : options
        });
        const { hidden: _hidden, ...unfiltered } = content;
        const completeCatalog = deriveWith({ ...unfiltered, derivedMaterialMode: 'both' });
        // A model half-parsed is missing whatever the error swallowed: no
        // reading to keep, nor to compare a kept one with.
        if (errors.length === 0) {
            this.lastModels = models;
            if (!this.readingCompared) {
                // Before anything is placed: a class renamed since the view
                // was last open is placed where it was, not laid out as new.
                this.readingCompared = true;
                await this.carryKeptRenames(models, store);
                if (generation !== this.generation || store !== this.store) {
                    return;
                }
            }
            this.scheduleReading();
        }
        this.carryRenames(completeCatalog, store, models);
        const catalog = filterDerivedMaterial(completeCatalog, unfiltered.derivedMaterialMode);
        this.completeCatalog = completeCatalog;
        this.catalog = catalog;
        this.filters = filterItemsOf(catalog);
        const isFirstDraw = this.installView(filterView(catalog, store.state.content.hidden ?? []), store);
        this.orphans = this.orphansOf(store, completeCatalog, models);
        if (isFirstDraw) {
            // Nothing has been arranged yet, so this is the one time the diagram
            // may lay itself out completely.
            await this.autoLayoutNow();
            return;
        }
        this.send(errors[0]);
    }

    private startReading(root: string): void {
        this.readingRoot = root;
        this.readingCompared = false;
        this.lastModels = undefined;
        this.whole = undefined;
        this.orphans = [];
    }

    /**
     * The whole model the session reads, whatever this view shows of it.
     *
     * A view of one file draws its packages and what they point at; a rename
     * is found in any file, and a saved position is an orphan only when the
     * model has nothing of that name anywhere.
     */
    private wholeModel(models: Model[]): ViewModel {
        if (this.whole?.models !== models) {
            this.whole = { models, view: derive({ models }) };
        }
        return this.whole.view;
    }

    /** Compares the model with the reading kept from when it was last open. */
    private async carryKeptRenames(models: Model[], store: ViewStore): Promise<void> {
        const readings = DiagramPanel.readings;
        const root = this.readingRoot;
        if (!readings || !root) {
            return;
        }
        const kept = await readings.read(root);
        const whole = this.wholeModel(models);
        const renames = kept ? renamesBetween(kept, whole) : undefined;
        if (renames && store === this.store) {
            store.rename(renames);
            if (saveArrangement()) {
                this.viewRenames.add(renames, viewDirectoriesOf(models), store.location);
            }
        }
        // Found once: the next view of this model to open compares against
        // the model as it is now.
        await readings.write(root, whole);
    }

    /**
     * Keeps the reading a few seconds after the model last changed, as well
     * as when the panel moves on, so a window that is closed or crashes
     * loses only the last moments of it.
     */
    private scheduleReading(): void {
        clearTimeout(this.readingTimer);
        this.readingTimer = setTimeout(() => void this.keepReading(), READING_SETTLE);
    }

    private async keepReading(): Promise<void> {
        clearTimeout(this.readingTimer);
        this.readingTimer = undefined;
        const readings = DiagramPanel.readings;
        const root = this.readingRoot;
        const models = this.lastModels;
        if (readings && root && models) {
            await readings.write(root, this.wholeModel(models));
        }
    }

    /**
     * Saved positions with nothing in the model to place, which the panel
     * says rather than drops: they are where a class renamed with no diagram
     * open, and not recognised, used to sit.
     *
     * Against the whole model, since a view of one file holds positions for
     * classes it drew as external references, and only when the view itself
     * does not already account for them.
     */
    private orphansOf(store: ViewStore, catalog: ViewModel, models: Model[]): string[] {
        const drawn = new Set(catalog.nodes.map(node => node.id));
        const candidates = Object.keys(store.state.nodes).filter(id => !drawn.has(id));
        // A package diagram's cards come and go as ontologies are expanded
        // and collapsed; a card not drawn is not a card renamed.
        if (candidates.length === 0 || catalog.kind === 'packages') {
            return [];
        }
        const known = new Set(this.wholeModel(models).nodes.map(node => node.id));
        return candidates.filter(id => !known.has(id));
    }

    /**
     * Moves what the panel knows about an element to its new name, when the
     * model now reads one where the last reading had another.
     *
     * Before the complete catalog is replaced, since it is the last reading.
     * Without this a renamed class was a new class: placed again in the first
     * free gap, its routes dropped, and a renamed package -- every id in it
     * new at once -- left nothing placed, which reads as a diagram never
     * arranged and was laid out again from scratch.
     */
    private carryRenames(next: ViewModel, store: ViewStore, models: readonly Model[]): void {
        const renames = renamesBetween(this.completeCatalog, next);
        if (!renames) {
            return;
        }
        store.rename(renames);
        if (saveArrangement()) {
            this.viewRenames.add(renames, viewDirectoriesOf(models), store.location);
        }
        const rename = (id: string) => renamedId(id, renames);
        this.positions = Object.fromEntries(Object.entries(this.positions).map(([id, rect]) => [rename(id), rect]));
        this.visibleNodeIds = new Set([...this.visibleNodeIds].map(rename));
        this.selected = new Set([...this.selected].map(rename));
    }

    /**
     * Reconciles a visible model with its saved arrangement.
     *
     * A restored card is new to the current canvas even though it has an old
     * saved position. If that place has since been occupied, hand it back to
     * the local placer and invalidate every route that the returning rectangle
     * can affect.
     */
    private installView(next: ViewModel, store: ViewStore): boolean {
        const previous = this.positions;
        const returning = new Set(this.hasPresentedView
            ? next.nodes.filter(node => !this.visibleNodeIds.has(node.id)).map(node => node.id)
            : []);
        this.view = next;
        const reconciled = reconcile(store.state, next);
        const sizes = this.sizes(store.state.display);
        // A class newly introduced by an edit has a position on screen before
        // it has one in the file. Preserve that local arrangement through the
        // next refresh; saved positions still win, which is what undo, redo and
        // reopening the view require.
        const current = this.hasPresentedView
            ? Object.fromEntries(next.nodes
                .filter(node => this.visibleNodeIds.has(node.id) && previous[node.id])
                .map(node => [node.id, previous[node.id]!]))
            : {};
        const { placed: safePlaced, repositioned } = safeRestoredPlacements(
            next.nodes.map(node => node.id), returning, sizes, { ...current, ...reconciled.placed });

        const placed = placeNewNodes(next, sizes, safePlaced);
        const changed = new Set(returning);
        for (const node of next.nodes) {
            const before = previous[node.id];
            const after = placed[node.id];
            if (before && after && (before.width !== after.width || before.height !== after.height)) {
                changed.add(node.id);
            }
        }
        this.positions = placed;
        for (const id of repositioned) {
            const position = placed[id];
            const saved = store.state.nodes[id];
            if (position && saved) {
                store.move({ [id]: { ...saved, x: position.x, y: position.y } });
            }
        }
        this.dropRoutesAffectedBy(changed, store);
        this.visibleNodeIds = new Set(next.nodes.map(node => node.id));
        this.hasPresentedView = true;
        return Object.keys(reconciled.placed).length === 0 && next.nodes.length > 0;
    }

    private sizes(display: DisplayOptions): Record<string, { width: number; height: number }> {
        return Object.fromEntries(this.view.nodes.map(node => [node.id, sizeOf(node, display)]));
    }

    /**
     * Whether an edit to a document can change the picture. Any file of axioms
     * may: which ontology lists it is only known once the model is read.
     */
    private isDrawnFrom(document: vscode.TextDocument): boolean {
        return document === this.document || this.inWorkspace(document.uri) || isAxioms(document);
    }

    private inWorkspace(uri: vscode.Uri): boolean {
        return this.workspaceFolders?.some(folder => isWithinFolder(uri.fsPath, folder)) ?? false;
    }

    /**
     * The content options with the packages named, since the view is derived
     * from names and the stored options hold a scope.
     *
     * Which packages a scope comes to is not known until the model has been
     * read, and changes as the panel follows the editor: that is why the file
     * says `file` or `workspace` rather than listing them.
     */
    private effectiveContent(content: ContentOptions): ContentOptions {
        const filePackages = this.ontologyPackages ?? this.focusPackages;
        return {
            ...content,
            includedPackages: packagesInScope(content, {
                file: filePackages,
                workspace: this.availablePackages
            })
        };
    }

    /**
     * Drops every route whose endpoint moved, plus routes now crossed by one of
     * the changed boxes. A stored route depends on its whole corridor, not only
     * on the two boxes it joins.
     */
    private dropRoutesAffectedBy(
        nodes: ReadonlySet<string>, store: ViewStore, preserve: ReadonlySet<string> = new Set()
    ): void {
        // Hidden associations still have saved routes. Moving one of their
        // endpoints must invalidate those routes now, or restoring the line
        // later resurrects a polyline whose ends describe the old card places.
        for (const edge of routesAffectedBy(this.catalog, this.positions, store.state.edges, nodes, preserve)) {
            store.reroute(edge, undefined);
        }
    }

    private send(stale?: string): void {
        const store = this.store;
        if (!store) {
            return;
        }
        const message: ToPanel = {
            type: 'model',
            view: this.view,
            positions: this.positions,
            routes: store.state.edges,
            display: store.state.display,
            content: this.effectiveContent(store.state.content),
            layout: store.state.layout,
            packages: this.workspaceFolders && this.workspaceDiagram === 'packages' ? [] : this.availablePackages,
            hasMultipleViews: !this.workspaceFolders && this.hasMultipleViews,
            ...(this.workspaceFolders ? {} : { canCreateViews: true }),
            ...(this.ontologyName ? { ontologyName: this.ontologyName } : {}),
            ...(this.ontologyName ? { ontologyDiagram: this.ontologyDiagram } : {}),
            ...(this.workspaceFolders ? { workspaceDiagram: this.workspaceDiagram } : {}),
            filters: this.filters,
            ...(this.fitNextView ? { fit: true } : {}),
            ...(stale ? { stale } : {}),
            ...(this.orphans.length ? { orphans: this.orphans } : {})
        };
        this.last = message;
        this.post(message);
        if (this.ready) {
            this.fitNextView = false;
        }
    }

    private post(message: ToPanel): void {
        if (this.ready) {
            void this.panel.webview.postMessage(message);
        }
    }

    private diagramTitle(modelUri: vscode.Uri, viewUri: vscode.Uri): string {
        const view = viewNameFor(modelUri, viewUri);
        return `Diagram: ${nameOf(modelUri)}${view ? ` — ${labelOfView(view)}` : ''}`;
    }

    private async receive(message: FromPanel): Promise<void> {
        const store = this.store;
        switch (message.type) {
            case 'ready':
                this.ready = true;
                this.post({ type: 'theme', dark: isDark(vscode.window.activeColorTheme) });
                if (this.last) {
                    void this.panel.webview.postMessage(this.last);
                    this.fitNextView = false;
                }
                return;
            case 'moved':
                if (!store) {
                    return;
                }
                store.begin(message.resized ? 'Resize' : 'Move');
                this.layoutRequest += 1;
                store.move(message.positions);
                {
                    // The size a card is drawn at is what it holds, grown to
                    // whatever the file asks for -- so a drag keeps the width
                    // the modeller chose, and fitting a card back to its
                    // content, which clears that width, shrinks it here too.
                    const drawn = drawnSizes(this.view, this.sizes(store.state.display), store.state.nodes);
                    for (const [id, placement] of Object.entries(message.positions)) {
                        this.positions[id] = {
                            x: placement.x,
                            y: placement.y,
                            ...(drawn[id] ?? { width: 160, height: 60 })
                        };
                    }
                }
                this.dropRoutesAffectedBy(new Set(Object.keys(message.positions)), store);
                return;
            case 'rerouted':
                if (store) {
                    store.begin(message.route ? 'Route' : 'Straighten');
                    this.layoutRequest += 1;
                    store.reroute(message.edge, message.route);
                }
                return;
            case 'reveal':
                await this.reveal(message.id);
                return;
            case 'moveToNewWindow':
                // The command acts on the active editor. A message normally
                // arrives from this webview while it is active; reveal makes
                // that invariant explicit if focus moved during dispatch.
                this.panel.reveal(this.panel.viewColumn, false);
                await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
                return;
            case 'chooseView':
                await this.chooseView();
                return;
            case 'display':
                if (store) {
                    store.begin('Display option');
                    const before = store.state.display.routing;
                    store.update({ display: { ...store.state.display, ...message.display } });
                    if (message.display.routing && message.display.routing !== before) {
                        // The routes belong to the style that made them: an
                        // orthogonal drawing's bends are nonsense as straight
                        // lines, and a straight drawing has none to keep.
                        // Every saved route, not only the visible ones: a
                        // hidden association shown again later came back in
                        // the old style, its stored route obeyed exactly.
                        for (const edge of Object.keys(store.state.edges)) {
                            store.reroute(edge, undefined);
                        }
                        this.layoutRequest += 1;
                        this.send();
                        return;
                    }
                    const previous = this.positions;
                    this.positions = placeNewNodes(this.view, this.sizes(store.state.display), previous);
                    const resized = new Set(this.view.nodes
                        .filter(node => previous[node.id]?.width !== this.positions[node.id]?.width
                            || previous[node.id]?.height !== this.positions[node.id]?.height)
                        .map(node => node.id));
                    this.layoutRequest += 1;
                    this.dropRoutesAffectedBy(resized, store);
                    this.send();
                }
                return;
            case 'layout':
                if (store) {
                    store.begin('Layout option');
                    store.update({ layout: { ...store.state.layout, ...message.layout } });
                    // Only a failure is taken back. A superseded arrangement
                    // has a newer request behind it, and the last step in the
                    // history is that request's, not this one's.
                    if (await this.autoLayoutNow() === 'failed' && store === this.store) {
                        // Taken back exactly as the modeller would have taken it
                        // back, so the options panel goes on saying what is
                        // actually drawing the diagram.
                        store.undo();
                        this.send();
                    }
                }
                return;
            case 'content':
                if (store) {
                    if (message.content.scope === 'workspace'
                        && store.state.content.scope !== 'workspace'
                        && this.availableClassCount > WORKSPACE_CONFIRMATION_CLASS_LIMIT) {
                        const choice = await vscode.window.showWarningMessage(
                            `This workspace contains ${this.availableClassCount} classes. Displaying the whole workspace may take some time.`,
                            { modal: true }, 'Display diagram', 'Cancel'
                        );
                        if (choice !== 'Display diagram') {
                            this.send();
                            return;
                        }
                    }
                    store.begin('Content option');
                    store.update({ content: contentAfter(store.state.content, message.content) });
                    await this.refresh();
                }
                return;
            case 'switchOntologyDiagram':
                if (this.workspaceFolders && this.workspaceFolderItems) {
                    await this.showWorkspace(this.workspaceFolderItems, message.diagram);
                } else if (this.document && this.ontologyName) {
                    const target = message.diagram === 'classes'
                        ? viewUriFor(this.document.uri, 'classes')
                        : viewUriFor(this.document.uri);
                    await this.show(this.document, target);
                }
                return;
            case 'toggleOntologyPackages': {
                if (!this.workspaceFolders || this.workspaceDiagram !== 'packages') {
                    return;
                }
                const card = this.view.nodes.find(one => one.id === message.id && one.hasPackages);
                const frame = this.view.groups.find(one => one.id === message.id && one.expandable);
                if (!card && !frame) {
                    return;
                }
                const wasExpanded = frame !== undefined;
                const previous = card ? this.positions[message.id] : undefined;
                const frameCentre = frame ? (() => {
                    const rects = frame.nodes.map(id => this.positions[id]).filter((rect): rect is Rect => rect !== undefined);
                    if (rects.length === 0) {
                        return undefined;
                    }
                    const left = Math.min(...rects.map(rect => rect.x));
                    const top = Math.min(...rects.map(rect => rect.y));
                    const right = Math.max(...rects.map(rect => rect.x + rect.width));
                    const bottom = Math.max(...rects.map(rect => rect.y + rect.height));
                    return { x: (left + right) / 2, y: (top + bottom) / 2 };
                })() : undefined;
                if (wasExpanded) {
                    this.expandedOntologies.delete(message.id);
                } else {
                    this.expandedOntologies.add(message.id);
                }
                await this.refresh();
                if (wasExpanded && frameCentre && this.positions[message.id] && this.store) {
                    const collapsed = this.positions[message.id]!;
                    this.positions[message.id] = {
                        ...collapsed,
                        x: Math.round(frameCentre.x - collapsed.width / 2),
                        y: Math.round(frameCentre.y - collapsed.height / 2)
                    };
                    this.store.move(movedTo(this.positions, this.store.state.nodes));
                    this.send();
                } else if (!wasExpanded && previous) {
                    const expanded = this.view.groups.find(one => one.id === message.id);
                    if (expanded) {
                        for (const id of expanded.nodes) {
                            const rect = this.positions[id];
                            if (rect) {
                                this.positions[id] = { ...rect, x: previous.x, y: previous.y };
                            }
                        }
                        await this.autoLayoutNow(expanded.nodes);
                    }
                }
                return;
            }
            case 'hide':
                if (store) {
                    store.begin('Hide');
                    const hidden = new Set([
                        ...(store.state.content.hidden ?? []),
                        ...expandInverseIds(this.view.edges, message.ids)
                    ]);
                    store.update({ content: { ...store.state.content, hidden: [...hidden] } });
                    await this.refresh();
                }
                return;
            case 'show':
                if (store) {
                    store.begin('Show');
                    const shown = new Set(message.ids);
                    const hidden = (store.state.content.hidden ?? []).filter(id => !shown.has(id));
                    store.update({ content: { ...store.state.content, hidden } });
                    await this.refresh();
                }
                return;
            case 'autoLayout':
                store?.begin(message.only ? 'Arrange selection' : 'Arrange');
                await this.autoLayoutNow(message.only);
                return;
            case 'undo':
                await this.stepBack(true);
                return;
            case 'redo':
                await this.stepBack(false);
                return;
            case 'export':
                await this.exportDiagram(message.format);
                return;
            case 'raster': {
                const waiting = this.rasters.get(message.id);
                if (waiting) {
                    this.rasters.delete(message.id);
                    clearTimeout(waiting.timer);
                    if (message.data) {
                        waiting.resolve(Buffer.from(message.data, 'base64'));
                    } else {
                        waiting.reject(new Error(message.error ?? 'the panel could not draw it'));
                    }
                }
                return;
            }
            case 'selected':
                this.selected = new Set(message.ids);
                return;
        }
    }

    /**
     * Takes a view change back, or puts it back.
     *
     * Only the view: what the modeller typed is taken back in the editor, which
     * is the one place it can be. Dragging a class, bending a line, hiding
     * something, arranging the diagram and every option in the panel are view
     * changes; each of them is one step, however much of the file it rewrote.
     */
    async stepBack(backwards: boolean): Promise<void> {
        const store = this.store;
        if (!store) {
            return;
        }
        const content = store.state.content;
        const label = backwards ? store.undo() : store.redo();
        if (!label) {
            void vscode.window.setStatusBarMessage(`Nothing to ${backwards ? 'undo' : 'redo'}`, 2000);
            return;
        }
        // An arrangement still being computed belongs to the state just replaced.
        this.layoutRequest += 1;
        void vscode.window.setStatusBarMessage(`${backwards ? 'Undo' : 'Redo'}: ${label}`, 2000);
        if (store.state.content !== content) {
            // What is drawn changed, not only where it is: an element that was
            // hidden is not in the view model at all, so it has to be derived
            // again before it can be put back on the canvas.
            await this.refresh();
            return;
        }
        const reconciled = reconcile(store.state, this.view);
        this.positions = placeNewNodes(this.view, this.sizes(store.state.display), reconciled.placed);
        this.send();
    }

    /** Opens the declaration an element was written in, and puts the cursor on it. */
    private async reveal(id: string): Promise<void> {
        const node = this.view.nodes.find(candidate => candidate.id === id);
        const edge = this.view.edges.find(candidate => candidate.id === id);
        // A generalization set is the third thing on the canvas with a
        // declaration of its own: its triangle and bar are drawn for the line
        // that says `disjoint complete genset ... where ...`.
        const genset = this.view.gensets.find(candidate => candidate.id === id);
        const location = node?.source
            ?? (edge && 'source_' in edge ? edge.source_ : undefined)
            ?? genset?.source;
        if (!location) {
            return;
        }
        const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(location.uri));
        const editor = await vscode.window.showTextDocument(document, {
            viewColumn: vscode.ViewColumn.One,
            preserveFocus: false
        });
        const range = new vscode.Range(location.line, location.character, location.endLine, location.endCharacter);
        editor.selection = new vscode.Selection(range.start, range.start);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }

    private selectAt(position: vscode.Position | undefined): void {
        if (!position || !this.document) {
            return;
        }
        const uri = this.document.uri.toString();
        const ids = idsAtSource(this.view, uri, position.line);
        this.selected = new Set(ids);
        this.post({ type: 'select', ids });
    }

    private html(): string {
        const webview = this.panel.webview;
        const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'out', 'webview.js'))
            .with({ query: `v=${ASSET_VERSION}` });
        const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'canvas.css'))
            .with({ query: `v=${ASSET_VERSION}` });
        const nonce = nonceOf();
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; worker-src blob:;">
<link href="${style}" rel="stylesheet">
<title>Tonto diagram</title>
</head>
<body>
${PANEL_BODY}
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
    }

    dispose(): Promise<void> {
        this.disposal ??= this.disposeNow();
        return this.disposal;
    }

    private async disposeNow(): Promise<void> {
        DiagramPanel.current = undefined;
        this.generation += 1;
        vscode.commands.executeCommand('setContext', 'tontoVizOpen', false);
        clearTimeout(this.pending);
        const store = this.store;
        this.store = undefined;
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
        await store?.dispose();
        await this.viewRenames.flush();
        await this.keepReading();
    }
}

/**
 * Where the views of these models can be: beside each model, in its `views`
 * folder, and among the workspace diagrams, whose class view names classes by
 * the same ids.
 */
function viewDirectoriesOf(models: readonly Model[]): vscode.Uri[] {
    const directories = new Map<string, vscode.Uri>();
    for (const model of models) {
        const uri = model.$document?.uri;
        if (uri?.scheme !== 'file') {
            continue;
        }
        const parent = vscode.Uri.joinPath(vscode.Uri.parse(uri.toString()), '..');
        for (const directory of [parent, vscode.Uri.joinPath(parent, 'views')]) {
            directories.set(directory.toString(), directory);
        }
    }
    const folders = vscode.workspace.workspaceFolders;
    if (folders?.length) {
        const workspaceViews = vscode.Uri.joinPath(workspaceViewBase(folders), '.tonto-visualizer');
        directories.set(workspaceViews.toString(), workspaceViews);
    }
    return [...directories.values()];
}

function updateMode(): string {
    return vscode.workspace.getConfiguration('tonto.viz').get<string>('update') ?? 'onType';
}

function followsEditor(): boolean {
    return vscode.workspace.getConfiguration('tonto.viz').get<boolean>('followActiveEditor') ?? true;
}

function saveArrangement(): boolean {
    return vscode.workspace.getConfiguration('tonto.viz').get<boolean>('saveArrangement') ?? true;
}

function isDark(theme: vscode.ColorTheme): boolean {
    return theme.kind === vscode.ColorThemeKind.Dark || theme.kind === vscode.ColorThemeKind.HighContrast;
}

function nameOf(uri: vscode.Uri): string {
    return uri.path.slice(uri.path.lastIndexOf('/') + 1);
}

/**
 * The model is every `.tonto` file under its root, so the session is opened on
 * the folder rather than on the file: a relator two directories up is part of
 * what the diagram draws.
 */
function modelRootOf(uri: vscode.Uri): string {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) {
        return folder.uri.fsPath;
    }
    const path = uri.fsPath;
    return path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')));
}

function workspaceViewBase(folders: readonly vscode.WorkspaceFolder[]): vscode.Uri {
    const workspaceFile = vscode.workspace.workspaceFile;
    if (workspaceFile?.scheme === 'file') {
        const slash = workspaceFile.path.lastIndexOf('/');
        return workspaceFile.with({ path: workspaceFile.path.slice(0, slash) || '/' });
    }
    return folders[0]!.uri;
}

function workspaceViewUri(base: vscode.Uri, diagram: 'packages' | 'classes'): vscode.Uri {
    return vscode.Uri.joinPath(base, '.tonto-visualizer', `workspace.${diagram}.tontoview`);
}

function nonceOf(): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    return Array.from({ length: 32 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}

/** By name, since the language id comes from whichever tonto extension is installed. */
function isAxioms(document: vscode.TextDocument): boolean {
    return document.uri.scheme === 'file' && isAxiomDocument(document.uri.path);
}
