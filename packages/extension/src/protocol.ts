/**
 * What the panel and the extension say to each other.
 *
 * The state lives in the host: it has the model, the arrangement and the file to
 * write it to. The panel draws what it is given and reports what the pointer
 * did. Keeping it that way means the arrangement is never lost to a webview
 * being disposed, and that the same state renders an export without asking the
 * panel for its markup.
 */

import type {
    ContentOptions, DisplayOptions, EdgeRoute, LayoutOptions, Placement, StateVerdict, ViewModel
} from 'tonto-view';
import type { StateExplorationSnapshot } from 'tonto-language';

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** One user-facing row in the class and association filter. */
export interface FilterItem {
    kind: 'class' | 'association';
    /** One id normally; both declarations when an inverse pair is one line. */
    ids: string[];
    label: string;
}

export type ExplorationAction = 'previous' | 'next' | 'cancel' | 'saveAsTest';

/** Only what the toolbar needs. The ontology and the evaluated state stay in the host. */
export type ExplorationControls = Pick<StateExplorationSnapshot,
    'engine' | 'where' | 'vary' | 'maximum' | 'bounds' | 'coverage' | 'notes' | 'status' | 'message' |
    'canGoBack' | 'canGoNext' | 'canSave'> & {
        number?: number;
        /** The declaration the state is an example of, when Tonto constructed it for one. */
        example?: string;
    };

/** Host → panel. */
export type ToPanel =
    | {
        type: 'model';
        view: ViewModel;
        positions: Record<string, Rect>;
        routes: Record<string, EdgeRoute>;
        display: DisplayOptions;
        content: ContentOptions;
        layout: LayoutOptions;
        packages: string[];
        /** The Views chooser is useful only when this model has saved alternatives. */
        hasMultipleViews: boolean;
        /**
         * The host can make another view of this model, so the Views button
         * is worth showing with only one. Optional, so a host that keeps no
         * views of its own is not handed a button that does nothing.
         */
        canCreateViews?: boolean;
        /** Present for a bundled ontology manifest, whose package and class diagrams are switchable. */
        ontologyName?: string;
        ontologyDiagram?: 'packages' | 'classes';
        workspaceDiagram?: 'packages' | 'classes';
        filters: FilterItem[];
        /** Present for a diagram of states: which there are, and what of them is drawn. */
        states?: {
            /** By group id, in the order they are written. */
            all: Array<{ id: string; name: string; verdict: StateVerdict }>;
            /** The only one drawn. Absent when they all are. */
            only?: string;
            showComputed: boolean;
            showDifferences: boolean;
            exploration?: ExplorationControls;
        };
        /** Centre and scale this newly opened view once; later redraws preserve the viewport. */
        fit?: boolean;
        /** Set when the model does not parse and the picture is the last good one. */
        stale?: string;
        /**
         * Ids with a saved position and nothing in the model to place: what a
         * rename made with no diagram open, and not recognised, left behind.
         */
        orphans?: string[];
    }
    | { type: 'explorationStatus'; exploration: ExplorationControls }
    | { type: 'select'; ids: string[] }
    | { type: 'theme'; dark: boolean }
    /**
     * Draw this SVG as pixels and send them back.
     *
     * The one thing the host cannot do for itself: rasterising needs a browser,
     * and the extension host is Node. So the picture is still rendered here,
     * from the state here -- the panel is asked to photograph it, not to
     * produce it, and what is exported is what an SVG export would have been.
     */
    | { type: 'rasterise'; id: number; svg: string; scale: number };

/** Panel → host. */
export type FromPanel =
    | { type: 'ready' }
    /**
     * Where cards are now. `resized` marks the ones the modeller sized by hand:
     * a placement's size is what the file must never draw the card below, so a
     * drag carries none and leaves whatever the file already asked for alone.
     */
    | { type: 'moved'; positions: Record<string, Placement>; rerouted: string[]; resized?: boolean }
    /** A route the modeller drew, or nothing to give the line back to the router. */
    | { type: 'rerouted'; edge: string; route?: EdgeRoute }
    | { type: 'selected'; ids: string[] }
    | { type: 'reveal'; id: string }
    /** Expand or collapse an ontology's member packages in the workspace overview. */
    | { type: 'toggleOntologyPackages'; id: string }
    /** The title was clicked: which arrangement of this model to draw. */
    | { type: 'chooseView' }
    /** Open the ontology's independently arranged package or class view. */
    | { type: 'switchOntologyDiagram'; diagram: 'packages' | 'classes' }
    | { type: 'display'; display: Partial<DisplayOptions> }
    | { type: 'layout'; layout: Partial<LayoutOptions> }
    | { type: 'content'; content: Partial<ContentOptions> }
    /** Which states to draw, and what of them. A null `only` is all of them. */
    | { type: 'states'; states: { only?: string | null; showComputed?: boolean; showDifferences?: boolean } }
    | { type: 'explorationAction'; action: ExplorationAction }
    | { type: 'autoLayout'; only?: string[] }
    | { type: 'hide'; ids: string[] }
    | { type: 'show'; ids: string[] }
    | { type: 'moveToNewWindow' }
    /** Without a format, the file the modeller names in the dialog decides. */
    | { type: 'export'; format?: 'svg' | 'png' }
    | { type: 'raster'; id: number; data?: string; error?: string }
    /** Take back the last view change, or put it back. */
    | { type: 'undo' }
    | { type: 'redo' };
