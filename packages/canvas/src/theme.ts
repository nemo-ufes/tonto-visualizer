/**
 * Colours that are not the model's.
 *
 * Nature fills come from the ontology and are the same everywhere -- a relator
 * is that green in any editor. Everything around them (paper, ink, rules) is the
 * reader's, and follows the editor's theme, which is one thing a diagram
 * rendered by a remote server could never do.
 */

export interface Theme {
    background: string;
    surface: string;
    text: string;
    muted: string;
    line: string;
    accent: string;
    /** Ink on a nature fill, which stays light whatever the theme is. */
    onFill: string;
    /**
     * The inside of a hollow arrowhead -- a generalization's triangle, a
     * parthood's diamond. The surface when absent. The dark surface is near
     * black, and an exported dark diagram is read off the canvas it was drawn
     * on -- on a page, a slide, with a transparent background -- where a
     * triangle filled with it reads as solid black rather than hollow.
     */
    marker?: string;
}

export const lightTheme: Theme = {
    background: '#f7f6f2',
    surface: '#ffffff',
    text: '#1f1c17',
    muted: '#6e6658',
    line: '#4a453c',
    accent: '#1f5c5c',
    onFill: '#1f1c17'
};

export const darkTheme: Theme = {
    background: '#1e1e1e',
    surface: '#252526',
    text: '#e8e6e1',
    muted: '#a29c91',
    line: '#c9c4bb',
    accent: '#6fd0c4',
    onFill: '#1f1c17',
    marker: '#ffffff'
};
