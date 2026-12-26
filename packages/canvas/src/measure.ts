/**
 * How big a card is, and what it is set in.
 *
 * Measured by estimate rather than by asking the browser, because the same
 * numbers have to come out in a webview, in a test and in the command line
 * renderer: a diagram whose boxes are one size in CI and another on screen has
 * two layouts, and the saved one would be wrong in both.
 *
 * Each preset therefore names a deliberate platform fallback stack rather than
 * `system-ui`, which resolves to unrelated faces whose measured width varied by
 * 18%. The condensed choice also asks the SVG renderer for a condensed face, so
 * its narrower estimate remains meaningful when the first named font is absent.
 *
 * The ratios below are conservative over real class names, attribute lines and
 * edge labels. Erring wide shows as a slightly roomy card and never as text
 * spilling out of one.
 */

import type { ViewNode } from 'tonto-view';
import type { DisplayOptions } from 'tonto-view';
import type { Size } from './geometry.js';

export interface FontMetrics {
    family: string;
    kind: DisplayOptions['fontFamily'];
    stretch: 'normal' | 'condensed';
    cardMinWidth: number;
    cardPadding: number;
    attributeWrapWidth: number;
    scale: number;
    name: number;
    stereotype: number;
    attribute: number;
    edge: number;
    edgeStereotype: number;
}

const FONT_FAMILIES: Record<DisplayOptions['fontFamily'], string> = {
    sans: '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif',
    condensed: '"Avenir Next Condensed", "Arial Narrow", "Roboto Condensed", "Liberation Sans Narrow", Arial, sans-serif',
    humanist: 'Aptos, Calibri, "Segoe UI", Candara, Carlito, sans-serif',
    geometric: '"Avenir Next", Avenir, Montserrat, Futura, "Century Gothic", sans-serif',
    serif: '"Times New Roman", "Liberation Serif", Times, serif',
    book: 'Georgia, "Noto Serif", "Liberation Serif", serif',
    monospace: '"SFMono-Regular", Consolas, "Liberation Mono", monospace'
};

/** Conservative width relative to the Helvetica/Arial measurements below. */
const FONT_WIDTHS: Record<DisplayOptions['fontFamily'], number> = {
    sans: 1,
    condensed: 0.84,
    humanist: 0.98,
    geometric: 1.03,
    serif: 1.04,
    book: 1.08,
    monospace: 1
};

const FONT_SCALES: Record<DisplayOptions['fontSize'], number> = {
    small: 0.88,
    medium: 1,
    large: 1.15
};

const BASE_FONT = {
    name: 13,
    stereotype: 11,
    attribute: 12,
    edge: 11,
    /** A relation's stereotype, which sits over its name rather than beside it. */
    edgeStereotype: 9.5
} as const;

export function fontMetrics(options: Pick<DisplayOptions, 'fontFamily' | 'fontSize'>): FontMetrics {
    const scale = FONT_SCALES[options.fontSize];
    const scaled = (size: number) => Math.round(size * scale * 100) / 100;
    return {
        family: FONT_FAMILIES[options.fontFamily],
        kind: options.fontFamily,
        stretch: options.fontFamily === 'condensed' ? 'condensed' : 'normal',
        cardMinWidth: options.fontFamily === 'condensed' ? 72 : 108,
        cardPadding: options.fontFamily === 'condensed' ? 6 : 8,
        attributeWrapWidth: options.fontFamily === 'condensed' ? 132 : Number.POSITIVE_INFINITY,
        scale,
        name: scaled(BASE_FONT.name),
        stereotype: scaled(BASE_FONT.stereotype),
        attribute: scaled(BASE_FONT.attribute),
        edge: scaled(BASE_FONT.edge),
        edgeStereotype: scaled(BASE_FONT.edgeStereotype)
    };
}

export const FONT = fontMetrics({ fontFamily: 'sans', fontSize: 'medium' });

/** Average advance per character, as a fraction of the size. */
const ADVANCE = 0.53;
const BOLD_ADVANCE = 0.59;

/**
 * Characters are not all one width, and a diagram is full of the two extremes:
 * `[1..*]` is nearly all narrow glyphs, `«characterization»` nearly all wide
 * ones. Counting every character as average made the first far too wide and the
 * second too narrow -- which is a roomy cardinality label and a reading triangle
 * printed on the last letter of a stereotype.
 */
const NARROW = new Set([...'iljtfrI.,;:\'"!|()[]{}/\\-1 ']);
const WIDE = new Set([...'mwMW@%«»&']);
const NARROW_FACTOR = 0.62;
const WIDE_FACTOR = 1.42;

export function textWidth(
    text: string, size: number, bold = false, family: DisplayOptions['fontFamily'] = 'sans'
): number {
    if (family === 'monospace') {
        return text.length * size * (bold ? 0.64 : 0.62);
    }
    let units = 0;
    for (const character of text) {
        units += NARROW.has(character) ? NARROW_FACTOR : WIDE.has(character) ? WIDE_FACTOR : 1;
    }
    return units * size * (bold ? BOLD_ADVANCE : ADVANCE) * FONT_WIDTHS[family];
}

export const NODE = {
    minWidth: 108,
    padding: 8,
    headerGap: 4,
    lineHeight: 17,
    stereotypeHeight: 15,
    nameHeight: 19
} as const;

/**
 * A package card's tab, the lip of the folder UML draws a package as: this
 * high above the body, and at most this wide.
 */
export const PACKAGE_TAB = { height: 12, maxWidth: 72, share: 0.4 } as const;

/** The tab's width on a card this wide. */
export function packageTabWidth(width: number): number {
    return Math.round(Math.min(PACKAGE_TAB.maxWidth, width * PACKAGE_TAB.share));
}

/**
 * The line under a package's name: the document a manifest bundles it from,
 * or the location an ontology is imported from, spelled as Tonto spells it.
 */
export function packageLocationLine(node: ViewNode): string | undefined {
    return node.kind === 'package' && node.location ? `<${node.location}>` : undefined;
}

/**
 * A multiplicity as a diagram writes it, or nothing at all.
 *
 * Brackets are Tonto's textual syntax, where a multiplicity has to be told apart
 * from what surrounds it; on a diagram it stands alone at the end of a line and
 * the brackets are two more marks to read. And `1` is what an end means when it
 * says nothing, so writing it says nothing twice -- on a model of any size that
 * is a `1` beside almost every line, which is noise the reader has to look past
 * to find the multiplicities that do say something.
 */
export function multiplicityLabel(cardinality: string | undefined, showExactlyOne = false): string | undefined {
    if (!cardinality) {
        // Tonto reads an omitted cardinality as exactly one -- its hover says
        // `[1] (default)` for a relation end, and its attribute checks bound
        // an unmarked attribute at one and one -- so asking to see exactly one
        // shows it here as well, or the option would show only the ones
        // written out and leave the commonest case looking unconstrained.
        return showExactlyOne ? '1' : undefined;
    }
    const [lower, upper] = cardinality.split('..');
    if (upper === undefined) {
        return lower === '1' && !showExactlyOne ? undefined : lower;
    }
    if (lower === upper) {
        // `3..3` is three, and `1..1` is the default said twice -- left out
        // unless the view asks for it.
        return lower === '1' && !showExactlyOne ? undefined : lower;
    }
    // `0..*` and `*` are the same range; the shorter is what a diagram uses.
    return lower === '0' && upper === '*' ? '*' : `${lower}..${upper}`;
}

/** A name as it is drawn: UML's `/` before it when an axiom defines what it names. */
export function definedName(name: string, one: { isDefined?: true }): string {
    return one.isDefined ? `/${name}` : name;
}

/** The lines of the attribute compartment, as they are drawn. */
export function attributeLines(node: ViewNode, options: DisplayOptions): string[] {
    if (options.taxonomyOnly || options.partonomyOnly || !options.showAttributes) {
        return [];
    }
    if (node.kind === 'enumeration') {
        return node.literals ?? [];
    }
    return node.attributes.map(attribute => {
        const flags = [
            attribute.isOrdered ? 'ordered' : undefined,
            attribute.isConst ? 'const' : undefined,
            attribute.isAddOnly ? 'addOnly' : undefined,
            attribute.isUnique ? 'unique' : undefined,
            attribute.isDerived ? 'derived' : undefined
        ].filter(Boolean).join(' ');
        const stereotypes = attribute.stereotypes.map(one => `@${one}`).join(' ');
        // Brackets stay here, where UML puts them and where the multiplicity
        // has a type to be told apart from -- but an explicit `1` is the default
        // written down, and says no more on an attribute than on an end, so it
        // follows the same option.
        const multiplicity = multiplicityLabel(attribute.cardinality, options.showExactlyOne);
        const cardinality = multiplicity ? ` [${multiplicity}]` : '';
        return `${stereotypes ? `${stereotypes} ` : ''}${definedName(attribute.name, attribute)}: ${flags ? `${flags} ` : ''}${attribute.type}${cardinality}`;
    });
}

/** Attribute rows after wrapping at the spaces already present in Tonto. */
export function wrappedAttributeLines(
    node: ViewNode,
    options: DisplayOptions,
    maxWidth = fontMetrics(options).attributeWrapWidth
): string[] {
    return wrapped(attributeLines(node, options), fontMetrics(options), maxWidth);
}

/**
 * The invariants compartment, each in the braces UML writes a constraint in.
 *
 * Wrapped in every typeface, where an attribute is only in a condensed one: a
 * formula runs to several times the length of an attribute, and one of them
 * would otherwise decide how wide the card is.
 */
export function wrappedInvariantLines(
    node: ViewNode, options: DisplayOptions, maxWidth = invariantWrapWidth(options)
): string[] {
    if (options.taxonomyOnly || options.partonomyOnly || !options.showInvariants) {
        return [];
    }
    const lines = (node.invariants ?? []).map(one => `{${one.name ? `${one.name}: ` : ''}${one.formula}}`);
    return wrapped(lines, fontMetrics(options), maxWidth);
}

function invariantWrapWidth(options: DisplayOptions): number {
    const font = fontMetrics(options);
    return Math.min(font.attributeWrapWidth, 230 * font.scale);
}

function wrapped(lines: string[], font: FontMetrics, maxWidth: number): string[] {
    return lines.flatMap(line => {
        const words = line.split(' ');
        const rows: string[] = [];
        let row = '';
        for (const word of words) {
            const candidate = row ? `${row} ${word}` : word;
            if (row && textWidth(candidate, font.attribute, false, font.kind) > maxWidth + 1) {
                rows.push(row);
                row = word;
            } else {
                row = candidate;
            }
        }
        if (row) {
            rows.push(row);
        }
        // A lone cardinality is visually detached from the type it qualifies.
        // Pull the preceding word onto that last row when it still fits, which
        // also gives other short final fragments a more balanced break.
        const last = rows.at(-1);
        const previous = rows.at(-2);
        if (rows.length > 1 && last && previous && !last.includes(' ')) {
            const previousWords = previous.split(' ');
            const moved = previousWords.at(-1)!;
            const balancedLast = `${moved} ${last}`;
            if (previousWords.length > 1
                && textWidth(balancedLast, font.attribute, false, font.kind) <= maxWidth + 1) {
                rows[rows.length - 2] = previousWords.slice(0, -1).join(' ');
                rows[rows.length - 1] = balancedLast;
            }
        }
        return rows;
    });
}

/** The `«kind»` line, when there is one to draw. */
export function stereotypeLabel(node: ViewNode): string | undefined {
    if (node.kind === 'unresolved') {
        return undefined;
    }
    return node.stereotype ? `«${node.stereotype}»` : undefined;
}

export function nodeLabel(node: ViewNode, options: DisplayOptions): string {
    return definedName(options.qualifyNames && node.package ? `${node.package}::${node.name}` : node.name, node);
}

export function taggedValueLabel(node: ViewNode): string | undefined {
    return node.kind === 'class' && node.isPowerType ? '{isPowertype=true}' : undefined;
}

export function sizeOf(node: ViewNode, options: DisplayOptions): Size {
    const font = fontMetrics(options);
    const label = nodeLabel(node, options);
    const stereotype = stereotypeLabel(node);
    const taggedValue = taggedValueLabel(node);
    if (node.kind === 'package') {
        const location = packageLocationLine(node);
        const width = Math.max(
            font.cardMinWidth,
            textWidth(label, font.name, true, font.kind) + font.cardPadding * 2,
            stereotype ? textWidth(stereotype, font.stereotype, false, font.kind) + font.cardPadding * 2 : 0,
            location ? textWidth(location, font.attribute, false, font.kind) + font.cardPadding * 2 : 0
        );
        const height = PACKAGE_TAB.height * font.scale
            + (stereotype ? NODE.stereotypeHeight * font.scale : 0)
            + NODE.nameHeight * font.scale
            + (taggedValue ? NODE.lineHeight * font.scale : 0)
            + (location ? NODE.lineHeight * font.scale : 0)
            + NODE.headerGap * 4;
        return { width: round(width), height: round(height) };
    }
    const lines = wrappedAttributeLines(node, options, font.attributeWrapWidth);
    const withoutInvariants = Math.max(
        font.cardMinWidth,
        textWidth(label, font.name, true, font.kind) + font.cardPadding * 2,
        stereotype ? textWidth(stereotype, font.stereotype, false, font.kind) + font.cardPadding * 2 : 0,
        taggedValue ? textWidth(taggedValue, font.attribute, false, font.kind) + font.cardPadding * 2 : 0,
        ...lines.map(line => textWidth(line, font.attribute, false, font.kind) + font.cardPadding * 2)
    );
    // A card already wider than the wrap for its name or attributes gives the
    // formulas that width, as drawing it will.
    const invariants = wrappedInvariantLines(node, options,
        Math.max(invariantWrapWidth(options), withoutInvariants - font.cardPadding * 2));
    const width = Math.max(withoutInvariants,
        // `<`, `=` and `+` are wider than the average letter, and a formula is
        // full of them: estimated as prose, one ran into the card's border.
        ...invariants.map(line => textWidth(line, font.attribute, false, font.kind) * 1.05 + font.cardPadding * 2));
    const header = (stereotype ? NODE.stereotypeHeight * font.scale : 0)
        + NODE.nameHeight * font.scale
        + (taggedValue ? NODE.lineHeight * font.scale : 0)
        + NODE.headerGap * 2;
    const body = [lines, invariants].reduce((height, rows) =>
        height + (rows.length > 0 ? rows.length * NODE.lineHeight * font.scale + NODE.headerGap * 2 : 0), 0);
    return { width: round(width), height: round(header + body) };
}

/** Sizes stay whole numbers, so a saved layout is not a page of decimals. */
function round(value: number): number {
    return Math.round(value);
}
