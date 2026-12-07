/**
 * The palette, and nothing that needs the language.
 *
 * Kept apart from `natures.ts` so the panel can draw a legend without pulling
 * the grammar, the checks and Node's file system into a browser bundle.
 *
 * The colours are the ones the Tonto PlantUML preview uses, so a diagram drawn
 * here is recognisable to anyone who has used that one.
 */

export const COLORS = {
    GREEN: '#99FF99',
    LIGHT_GREEN: '#D3FFD3',
    PINK: '#FF99A3',
    LIGHT_PINK: '#FFDADD',
    BLUE: '#70D7FF',
    LIGHT_BLUE: '#C0EDFF',
    TEAL: '#67C3CB',
    LIGHT_TEAL: '#DDEDEE',
    WHITE: '#FFFFFF',
    // The full tone at the saturation and lightness pink's has. Events and
    // processes once wore the pale one in both tones, so an event could not
    // be told from a subkind of it the way a kind is told from its roles.
    YELLOW: '#FFFF99',
    LIGHT_YELLOW: '#FCFCD4',
    ORANGE: '#FCE0C0',
    PURPLE: '#D3D3FC',
    GREY: '#E0E0E0'
} as const;

/** The full tone, worn by the ultimate sortals. */
export const fullTone: Record<string, string> = {
    objects: COLORS.PINK,
    'functional-complexes': COLORS.PINK,
    collectives: COLORS.PINK,
    quantities: COLORS.PINK,
    relators: COLORS.GREEN,
    qualities: COLORS.BLUE,
    'intrinsic-modes': COLORS.BLUE,
    'extrinsic-modes': COLORS.BLUE,
    events: COLORS.YELLOW,
    processes: COLORS.YELLOW,
    situations: COLORS.ORANGE,
    types: COLORS.PURPLE,
    'abstract-individuals': COLORS.WHITE
};

/** The same hues, lighter, for everything that is not an ultimate sortal. */
export const lightTone: Record<string, string> = {
    objects: COLORS.LIGHT_PINK,
    'functional-complexes': COLORS.LIGHT_PINK,
    collectives: COLORS.LIGHT_PINK,
    quantities: COLORS.LIGHT_PINK,
    relators: COLORS.LIGHT_GREEN,
    qualities: COLORS.LIGHT_BLUE,
    'intrinsic-modes': COLORS.LIGHT_BLUE,
    'extrinsic-modes': COLORS.LIGHT_BLUE,
    events: COLORS.LIGHT_YELLOW,
    processes: COLORS.LIGHT_YELLOW,
    situations: COLORS.ORANGE,
    types: COLORS.PURPLE,
    'abstract-individuals': COLORS.WHITE
};

export interface NatureLegendEntry {
    color: string;
    label: string;
}

export const natureLegend: NatureLegendEntry[] = [
    { color: COLORS.PINK, label: 'Object' },
    { color: COLORS.GREEN, label: 'Relator' },
    { color: COLORS.BLUE, label: 'Quality · Mode' },
    { color: COLORS.YELLOW, label: 'Event · Process' },
    { color: COLORS.ORANGE, label: 'Situation' },
    { color: COLORS.PURPLE, label: 'Type (high-order)' },
    { color: COLORS.WHITE, label: 'Abstract individual' },
    { color: COLORS.GREY, label: 'Unspecified nature' }
];

export const DATATYPE_COLOR = COLORS.WHITE;
export const UNRESOLVED_COLOR = COLORS.GREY;


/**
 * A package diagram's cards. A package has no nature to be coloured by, and
 * any hue of the nature palette would say one; this is the manila of the
 * folder the UML icon is drawn after.
 */
export const PACKAGE_COLOR = '#F3EBD3';
