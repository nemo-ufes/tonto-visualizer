/**
 * The diagram, as data.
 *
 * This is what the canvas draws, what the layout places and what a `.tontoview`
 * file has positions for. It is deliberately not the AST: an AST node is a
 * place in a text, and a diagram element is a thing with an identity that must
 * survive the text being edited around it -- see `ids.ts`.
 */

/** Where a diagram element was written, so clicking it can open the text. */
export interface SourceLocation {
    uri: string;
    line: number;
    character: number;
    endLine: number;
    endCharacter: number;
}

/**
 * `package` is a package diagram's card: a member package of an ontology, or
 * an ontology the manifest imports, drawn as the package it is to its importer.
 *
 * `individual` and `note` belong to a state diagram. A note is what stands in
 * the frame of a state with nothing in it to draw, which would otherwise have
 * no frame, and so no verdict, on the page.
 */
export type NodeKind = 'class' | 'datatype' | 'enumeration' | 'unresolved' | 'package' | 'individual' | 'note';

/**
 * How a state came out, as the language decides it.
 *
 * `counterexample` is a state that violates as expected without breaking
 * anything: what it refutes is a conjecture, so the state itself is valid.
 */
export type StateVerdict = 'satisfies' | 'fails' | 'violates-as-expected' | 'counterexample' | 'unchecked';

/** What a state gives to an attribute, or to an end that holds a value. */
export interface ViewValue {
    name: string;
    /** Each as an author would write it. */
    values: string[];
    /** It follows from a definition, and no fact says it. */
    isComputed?: true;
}

/** A state's difference from the one it is `like`. */
export type StateChange = 'added' | 'removed';

/** One attribute line inside a node's compartment. */
export interface ViewAttribute {
    name: string;
    type: string;
    /**
     * The datatype or enumeration the attribute is typed by, by node id, when
     * the model declares it. A value type has no line to the classes that
     * use it, so this is the only thing that says where it belongs; the
     * built-in `string` and `number` are nobody's to place, and have none.
     */
    typeId?: string;
    cardinality?: string;
    /** `@begin`, `@end`. */
    stereotypes: string[];
    isOrdered: boolean;
    isConst: boolean;
    isAddOnly: boolean;
    /**
     * `unique`: no two instances share a value. An association says this with
     * a maximum of one at the opposite end, which an attribute does not have.
     * Present only when stated, so a host that builds a view of its own is
     * not broken by a flag newer than it is.
     */
    isUnique?: true;
    isDerived: boolean;
    /** An axiom defines it, so its name is drawn as UML's derived elements are: `/name`. */
    isDefined?: true;
}

/** An invariant about the instances of a class. */
export interface ViewInvariant {
    /** Absent for one written without a name. */
    name?: string;
    /**
     * The class whose `context` it is written in, when that is another one:
     * its bare names are members of that class, not of the one quantified over.
     */
    context?: string;
    /** As its author wrote it, on one line and without comments. */
    formula: string;
}

export interface ViewNode {
    id: string;
    kind: NodeKind;
    name: string;
    /** The package the declaration is written in, or `undefined` when unresolved. */
    package?: string;
    /** `kind`, `role`, `relator`, ... For a datatype or enumeration, the keyword. */
    stereotype?: string;
    /** The natures the instances can have, and where that restriction came from. */
    natures?: { natures: string[]; origin: string; from?: string };
    /** Fill colour, from the natures. Kinds take the full tone, their subtypes a lighter one. */
    color: string;
    /** True when the element is drawn only because something in scope points at it. */
    isExternal: boolean;
    /** Cardelli's reading: the instances are every specialization of the base. */
    isPowerType?: boolean;
    attributes: ViewAttribute[];
    /** An axiom defines it, so its name is drawn as UML's derived elements are: `/name`. */
    isDefined?: true;
    /**
     * The invariants in the class's own `context`, then those that quantify
     * over its instances (`all p: Person | ...`) wherever they are written.
     * Those it inherits are on the cards above it.
     */
    invariants?: ViewInvariant[];
    /** Enumeration literals, in declaration order. */
    literals?: string[];
    /**
     * What a historical role is derived from (`derivedFrom
     * Student.graduatedIn`): the `@participation`, `@creation` or
     * `@termination` it names, by edge id, or the event type, by node id.
     * The two never share an id, so one list says which each is. Only what is
     * already in the view, as for a relation's.
     */
    derivedFrom?: string[];
    /**
     * Where a package diagram's card is read from: the document a bundle
     * entry names, or the location an ontology is imported from. A manifest
     * is a list of these, and the picture of one should say them too.
     */
    location?: string;
    /** A bundled package or an imported ontology that did not load. */
    unavailable?: boolean;
    /** A workspace ontology card whose member packages can be expanded inline. */
    hasPackages?: boolean;
    documentation?: string;
    source?: SourceLocation;
    /**
     * What it is an instance of, written after its name as UML writes an
     * instance: `Ana : Person, /Borrower`.
     */
    classifiers?: Array<{ name: string; isDefined?: true }>;
    /** An individual that no longer exists. What it is an instance of is then what it was. */
    hasCeased?: true;
    /** An individual's values, or those a type has as an instance itself. */
    values?: ViewValue[];
    /** The findings that concern it: whether they were expected, and what they say. */
    concern?: { isExpected: boolean; messages: string[] };
    change?: StateChange;
}

/** One end of a relation, as the notation writes it. */
export interface ViewRelationEnd {
    cardinality?: string;
    /** The role name, i.e. the property this end is of the opposite classifier. */
    role?: string;
    isConst: boolean;
    isAddOnly: boolean;
    subsets?: string;
    redefines?: string;
    /** An axiom defines it, so its name is drawn as UML's derived elements are: `/name`. */
    isDefined?: true;
    /** Set on the end carrying the whole-part diamond. */
    isWhole?: boolean;
}

export interface ViewGeneralization {
    kind: 'generalization';
    id: string;
    source: string;
    target: string;
    /** The generalization set this specialization belongs to, when it belongs to one. */
    genset?: string;
    /**
     * Where the specialization is written: the parent's name inside the child's
     * declaration, since Tonto states the two together and a generalization has
     * no line of its own to open. Named as a relation names it, because
     * `source` is taken by the end the line runs from.
     */
    source_?: SourceLocation;
}

export interface ViewRelation {
    kind: 'relation';
    id: string;
    source: string;
    target: string;
    /** `mediation`, `material`, `componenthood`, ... */
    stereotype?: string;
    name?: string;
    /** An axiom defines it, so its name is drawn as UML's derived elements are: `/name`. */
    isDefined?: true;
    sourceEnd: ViewRelationEnd;
    targetEnd: ViewRelationEnd;
    /** A parthood is drawn with a diamond; this says which end holds it. */
    whole?: 'source' | 'target';
    /**
     * The id of the relation this one is the inverse of, on both halves of the
     * pair however the model wrote it. The two state one association twice, so
     * a drawing may show them as one line.
     */
    inverseOf?: string;
    specializes?: string;
    /**
     * What the relation is derived from (`derivedFrom Employment`): the
     * relator a material relation is read off, or the qualities a comparative
     * one compares, by node id. Only classes already in the view: a
     * derivation is drawn between things on the page, and does not bring a
     * relator from another package onto it.
     */
    derivedFrom?: string[];
    documentation?: string;
    source_?: SourceLocation;
    /** For a link, its difference from the state its own is `like`. */
    change?: StateChange;
}

/** `type PersonType (instanceOf Person)` -- the MLT layer. */
export interface ViewInstantiation {
    kind: 'instantiation';
    id: string;
    source: string;
    target: string;
}

/**
 * A package diagram's dependency: `use core`, which lets one package of an
 * ontology refer to another, or `import shop from <...>`, which brings in
 * another ontology. The client of an import the manifest declares for every
 * member is the ontology itself, so `source` may be the id of an ontology
 * group rather than of a card.
 */
export interface ViewDependency {
    kind: 'dependency';
    id: string;
    source: string;
    target: string;
    stereotype: 'use' | 'import';
    /** The alias an import binds, when it is not the imported ontology's own name. */
    name?: string;
    source_?: SourceLocation;
}

export type ViewEdge = ViewGeneralization | ViewRelation | ViewInstantiation | ViewDependency;

/**
 * A generalization set: one triangle shared by several specializations, which
 * is the notation OntoUML uses most and the reason this repository draws its
 * own diagrams instead of asking PlantUML for one.
 */
export interface ViewGenset {
    id: string;
    name: string;
    disjoint: boolean;
    complete: boolean;
    general?: string;
    specifics: string[];
    categorizers: string[];
    /**
     * Set when no `genset` declares it: two or more ultimate sortals (kinds,
     * collectives, relators, ...) specializing one class, which the language
     * already holds disjoint, since each individual has exactly one. Drawn
     * as the disjoint set the model could have written, with no name and no
     * declaration to open.
     */
    implied?: true;
    source?: SourceLocation;
}

/** A package box. Groups nest only one level: a package holds declarations. */
export interface ViewGroup {
    id: string;
    name: string;
    isExternal: boolean;
    nodes: string[];
    /**
     * `ontology` in a package diagram: the ontology that owns the packages
     * inside, drawn as the UML package that holds them. It is what the
     * diagram is of rather than a grouping laid over it, so it is drawn
     * whether or not package boxes are.
     *
     * `state` in a state diagram: one situation, and everything in it. The
     * same individual in two of them is drawn in each.
     */
    kind?: 'ontology' | 'state';
    /** Of a state: how it came out, and what was found, the first of which is written under its name. */
    verdict?: StateVerdict;
    findings?: string[];
    /** The state this one is `like`, by group id, when it is in the view. */
    base?: string;
    documentation?: string;
    source?: SourceLocation;
    /** Workspace overview: this frame can be collapsed to its ontology card. */
    expandable?: boolean;
}

export interface ViewModel {
    /**
     * `packages` for an ontology or workspace package diagram: packages and
     * their import dependencies. `states` for a diagram of individuals and
     * their links. Absent for a class diagram.
     */
    kind?: 'packages' | 'states';
    /** The package the view is centred on, when it is centred on one. */
    focus?: string;
    groups: ViewGroup[];
    nodes: ViewNode[];
    edges: ViewEdge[];
    gensets: ViewGenset[];
}
