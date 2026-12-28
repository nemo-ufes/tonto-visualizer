/**
 * States, as a diagram: individuals, and the links between them.
 *
 * The language evaluates a state and says what is in it -- who exists, what
 * each is an instance of, which links there are and how the state came out.
 * Nothing of that is worked out here. What is decided here is what of it is
 * drawn, and what each thing is called on the page.
 */

import { getRelationSource, isClassDeclaration, isParthood, isUltimateSortal, wholeEndOf } from './language.js';
import type { Relation, StateContents, StateFinding, StatePlace } from './language.js';
import type {
    SourceLocation, StateVerdict, ViewEdge, ViewGroup, ViewModel, ViewNode, ViewRelation, ViewRelationEnd, ViewValue
} from './model.js';
import { colorOfNatures } from './natures.js';

export interface StateOptions {
    /** Draw the links that follow from definitions, and not only those a fact gives. */
    showComputed: boolean;
    /** Mark what a state adds to and removes from the one it is `like`. */
    showDifferences: boolean;
}

export interface DeriveStatesInput {
    states: readonly StateContents[];
    /** The declaration a link's relation place names, which has its ends, stereotype and diamond. */
    relationAt?: (place: StatePlace) => Relation | undefined;
    documentation?: (node: Relation) => string | undefined;
    options?: Partial<StateOptions>;
}

type Classifier = NonNullable<ReturnType<typeof getRelationSource>>;
type StateLink = StateContents['links'][number];
type StateIndividual = StateContents['individuals'][number];
type StateType = StateContents['types'][number];

/**
 * A key for each state that survives the text moving: its name. Only a state
 * whose name is missing or taken, which the language reports, needs a number.
 */
export function stateKeys(states: readonly StateContents[]): string[] {
    const seen = new Map<string, number>();
    return states.map(state => {
        const name = state.name ?? '';
        const count = (seen.get(name) ?? 0) + 1;
        seen.set(name, count);
        return count === 1 && name ? name : `${name}#${count}`;
    });
}

/**
 * The view to show while a state is being typed.
 *
 * Halfway through a word a state cannot be read and has nothing in it. What
 * was last drawn of it stays in its frame, which says what is wrong now, as a
 * class diagram stays while its model does not parse. What the findings of
 * that time were about goes, since they are not what the frame says any more.
 */
export function keepingReadable(before: ViewModel, now: ViewModel): ViewModel {
    const hasOnlyNote = (view: ViewModel, group: ViewGroup) =>
        group.nodes.every(id => view.nodes.find(node => node.id === id)?.kind === 'note');
    const kept = new Map(now.groups.flatMap(group => {
        const last = before.groups.find(one => one.id === group.id);
        return group.verdict === 'unchecked' && hasOnlyNote(now, group) && last && !hasOnlyNote(before, last)
            ? [[group.id, last] as const] : [];
    }));
    if (kept.size === 0) {
        return now;
    }
    const dropped = new Set(now.groups.filter(group => kept.has(group.id)).flatMap(group => group.nodes));
    const returning = new Set([...kept.values()].flatMap(group => group.nodes));
    return {
        ...now,
        groups: now.groups.map(group => ({ ...group, nodes: kept.get(group.id)?.nodes ?? group.nodes })),
        nodes: [
            ...now.nodes.filter(node => !dropped.has(node.id)),
            ...before.nodes.filter(node => returning.has(node.id)).map(({ concern: _concern, ...node }) => node)
        ],
        edges: [...now.edges, ...before.edges.filter(edge => returning.has(edge.source) && returning.has(edge.target))]
    };
}

export function deriveStates(input: DeriveStatesInput): ViewModel {
    const options: StateOptions = { showComputed: false, showDifferences: true, ...input.options };
    const keys = stateKeys(input.states);
    const view: ViewModel = { kind: 'states', groups: [], nodes: [], edges: [], gensets: [] };
    input.states.forEach((state, index) => {
        const base = state.base === undefined ? undefined : input.states[keys.indexOf(state.base)];
        new StateDerivation(input, options, view, state, keys[index]!, base === state ? undefined : base).add();
    });
    return view;
}

/**
 * The view of one state, by its group id, or the whole view when it has none
 * by that id: a state that was renamed would leave an empty page behind.
 *
 * Taken out of the view of them all, so that a state is in the same place
 * whether it is looked at alone or beside the others.
 */
export function stateAlone(view: ViewModel, id: string | undefined): ViewModel {
    const group = view.groups.find(one => one.id === id);
    if (!group) {
        return view;
    }
    const members = new Set(group.nodes);
    return {
        ...view,
        groups: [group],
        nodes: view.nodes.filter(node => members.has(node.id)),
        edges: view.edges.filter(edge => members.has(edge.source) && members.has(edge.target))
    };
}

const groupId = (key: string): string => `state:${key}`;

class StateDerivation {
    private readonly nodes = new Map<string, ViewNode>();

    constructor(
        private readonly input: DeriveStatesInput,
        private readonly options: StateOptions,
        private readonly view: ViewModel,
        private readonly state: StateContents,
        private readonly key: string,
        private readonly base: StateContents | undefined
    ) {}

    /** An id is its state's as well, since the same individual is drawn in each state that has it. */
    private id(id: string): string {
        return `${this.key}/${id}`;
    }

    add(): void {
        const { state } = this;
        const links = this.drawnLinks(state);
        const inLinks = new Set(links.flatMap(link => [link.source, link.target]));
        const concerned = new Set([...state.findings, ...state.expected, ...state.refuted].flatMap(one => one.about ?? []));
        const isDrawn = (type: StateType) => type.isIntroduced || type.values.some(one => one.isStated)
            || inLinks.has(type.id) || concerned.has(type.id);
        for (const type of state.types.filter(isDrawn)) {
            this.put(type.id, this.typeNode(type));
        }
        for (const individual of state.individuals) {
            this.put(individual.id, this.individualNode(individual));
        }
        this.addValuedEnds(links);
        const edges: ViewEdge[] = links.flatMap(link => this.edge(link));
        edges.push(...this.typeEdges());
        if (this.options.showDifferences && this.base) {
            edges.push(...this.compare(this.base, links, edges));
        }
        this.markConcerns();
        if (this.nodes.size === 0) {
            this.put('', {
                id: '', kind: 'note', color: '#FFFFFF', isExternal: false, attributes: [],
                name: state.status === 'unchecked' ? 'This state cannot be read yet' : 'No individuals'
            });
        }
        const findings = messagesOf(state);
        const group: ViewGroup = {
            id: groupId(this.key),
            kind: 'state',
            name: state.name ?? 'Unnamed state',
            isExternal: false,
            nodes: [...this.nodes.keys()].map(id => this.id(id)),
            verdict: verdictOf(state),
            ...(findings.length > 0 ? { findings } : {}),
            ...(this.base ? { base: groupId(state.base!) } : {}),
            ...(state.documentation ? { documentation: state.documentation } : {}),
            source: locationAt(state.at)
        };
        this.view.groups.push(group);
        this.view.nodes.push(...this.nodes.values());
        this.view.edges.push(...numbered(edges));
    }

    private put(id: string, node: ViewNode): void {
        this.nodes.set(id, { ...node, id: this.id(id) });
    }

    private drawnLinks(state: StateContents): StateLink[] {
        return state.links.filter(link => link.isStated || this.options.showComputed);
    }

    private individualNode(individual: StateIndividual): ViewNode {
        // Nothing is an instance of anything once it is gone, so the language
        // counts what a `former individual` was as stated by no fact. It was
        // written down all the same, and not worked out from a definition.
        const isStated = (type: StateIndividual['types'][number]) => type.isStated
            || (individual.hasCeased && !individual.types.some(one => one.isStated));
        return {
            id: individual.id,
            kind: 'individual',
            name: individual.name ?? '',
            classifiers: individual.types.map(type => ({
                name: simple(type.name), ...(isStated(type) ? {} : { isDefined: true as const })
            })),
            ...(individual.hasCeased ? { hasCeased: true as const } : {}),
            // The full tone, which the class diagram keeps for ultimate
            // sortals: an individual has the nature its kind gives it, however
            // many roles it plays.
            color: colorOfNatures(individual.natures, true),
            natures: { natures: individual.natures, origin: 'classification' },
            isExternal: false,
            attributes: [],
            ...valuesOf(individual.values),
            source: locationAt(individual.at)
        };
    }

    private typeNode(type: StateType): ViewNode {
        return {
            id: type.id,
            kind: 'class',
            name: simple(type.name),
            stereotype: type.stereotype,
            ...(type.instanceOf.length > 0
                ? { classifiers: type.instanceOf.map(one => ({ name: simple(one.name) })) } : {}),
            color: colorOfNatures(type.natures, isUltimateSortal(type.stereotype)),
            natures: { natures: type.natures, origin: 'classification' },
            // Declared by the ontology and only mentioned here, as a class
            // from another package is in a class diagram.
            isExternal: !type.isIntroduced,
            attributes: [],
            ...valuesOf(type.values),
            source: locationAt(type.at)
        };
    }

    /** `bike41` to the card of `RoadBike`, and `RoadBike` to those of its types that have one. */
    private typeEdges(): ViewEdge[] {
        const instanceOf = [...this.state.individuals.map(one => ({ id: one.id, types: one.types })),
            ...this.state.types.map(one => ({ id: one.id, types: one.instanceOf }))]
            .flatMap(({ id, types }) => types.map((type): ViewEdge => ({
                kind: 'instantiation', id: `inst:${this.id(id)}->${this.id(type.name)}`,
                source: this.id(id), target: this.id(type.name)
            })));
        const specializes = this.state.types.flatMap(one => one.specializes.map((general): ViewEdge => ({
            kind: 'generalization', id: `gen:${this.id(one.id)}->${this.id(general.name)}`,
            source: this.id(one.id), target: this.id(general.name)
        })));
        const drawn = new Set([...this.nodes.values()].map(node => node.id));
        return [...instanceOf, ...specializes].filter(edge => drawn.has(edge.source) && drawn.has(edge.target));
    }

    /** An end that holds a value is a line in the card at the other end: there is no thing there to draw. */
    private addValuedEnds(links: readonly StateLink[]): void {
        for (const link of links.filter(one => one.valueAt?.length === 1)) {
            const atSource = link.valueAt![0] === 'source';
            const node = this.nodes.get(atSource ? link.target : link.source);
            const relation = this.input.relationAt?.(link.relation);
            const name = (atSource ? relation?.sourceMeta : relation?.targetMeta)?.name ?? link.name ?? 'value';
            const value = atSource ? link.source : link.target;
            const known = node?.values?.find(one => one.name === name);
            if (known) {
                known.values.push(value);
            } else if (node) {
                node.values = [...node.values ?? [], { name, values: [value], ...(link.isStated ? {} : { isComputed: true }) }];
            }
        }
    }

    private edge(link: StateLink): ViewRelation[] {
        if (link.valueAt?.length || !this.nodes.has(link.source) || !this.nodes.has(link.target)) {
            return [];
        }
        const relation = this.input.relationAt?.(link.relation);
        const documentation = relation ? this.input.documentation?.(relation) : undefined;
        const whole = relation && isParthood(relation) ? wholeEndOf(relation) : undefined;
        const founders = relation ? this.foundersOf(link, relation).map(id => this.id(id)) : [];
        const role = (end: Relation['sourceMeta']): ViewRelationEnd => ({
            ...(end?.name ? { role: end.name } : {}), isConst: false, isAddOnly: false
        });
        const straight: ViewRelation = {
            kind: 'relation',
            id: `link:${this.id(link.source)}->${this.id(link.target)}:${relationKey(link, relation)}`,
            source: this.id(link.source),
            target: this.id(link.target),
            ...(relation?.stereotype ? { stereotype: relation.stereotype } : {}),
            sourceEnd: { ...role(relation?.sourceMeta), ...(whole === 'source' ? { isWhole: true } : {}) },
            targetEnd: { ...role(relation?.targetMeta), ...(whole === 'target' ? { isWhole: true } : {}) },
            ...(whole ? { whole } : {}),
            ...(link.isStated ? {} : { isDefined: true as const }),
            ...(founders.length > 0 ? { derivedFrom: founders } : {}),
            ...(documentation ? { documentation } : {}),
            // The fact that states it, or the relation when none does.
            source_: locationAt(link.at ?? link.relation)
        };
        return [named(straight, link.name)];
    }

    /**
     * The relators a link is there because of: of what its relation is
     * `derivedFrom`, those that mediate both of its ends. All the state's
     * links are searched, whatever is drawn.
     */
    private foundersOf(link: StateLink, relation: Relation): string[] {
        const classes = relation.derivedFrom.map(one => one.ref).filter(one => one !== undefined);
        if (classes.length === 0) {
            return [];
        }
        const mediates = new Map<string, Set<string>>();
        for (const one of this.state.links) {
            const mediation = this.input.relationAt?.(one.relation);
            const owner = mediation?.stereotype === 'mediation' ? getRelationSource(mediation) : undefined;
            // The mediation can be declared above the relator or below it.
            if (owner && classes.some(founder => isKindOf(owner, founder) || isKindOf(founder, owner))) {
                mediates.set(one.source, (mediates.get(one.source) ?? new Set()).add(one.target));
            }
        }
        return [...mediates].filter(([id, ends]) =>
            this.nodes.has(id) && ends.has(link.source) && ends.has(link.target)).map(([id]) => id);
    }

    /**
     * What a state adds to the one it is `like`, and what it leaves out, which
     * is drawn as well: a reader cannot see that something is not there.
     *
     * Only what facts say is compared. What follows differs wherever a fact
     * does, and marking it all would hide the one line that was changed.
     */
    private compare(base: StateContents, links: readonly StateLink[], edges: ViewEdge[]): ViewEdge[] {
        const before = new Set([...base.individuals, ...base.types].map(one => one.id));
        if (before.size === 0 || this.nodes.size === 0) {
            return [];
        }
        for (const one of [...this.state.individuals, ...this.state.types.filter(type => type.isIntroduced)]) {
            if (!before.has(one.id)) {
                this.nodes.get(one.id)!.change = 'added';
            }
        }
        const present = new Set([...this.state.individuals, ...this.state.types].map(one => one.id));
        for (const one of base.individuals.filter(one => !present.has(one.id))) {
            this.put(one.id, { ...this.individualNode(one), change: 'removed' });
        }
        for (const one of base.types.filter(one => one.isIntroduced && !present.has(one.id))) {
            this.put(one.id, { ...this.typeNode(one), change: 'removed' });
        }
        const pair = (link: StateLink) => JSON.stringify([placeKey(link.relation), link.source, link.target]);
        const stated = (all: readonly StateLink[]) => new Set(all.filter(link => link.isStated).map(pair));
        const [was, is] = [stated(base.links), stated(this.state.links)];
        const added = new Set(links.filter(link => link.isStated && !was.has(pair(link)))
            .flatMap(link => this.edge(link)).map(edge => edge.id));
        for (const edge of edges) {
            if (edge.kind === 'relation' && added.has(edge.id)) {
                edge.change = 'added';
            }
        }
        return base.links.filter(link => link.isStated && !is.has(pair(link)))
            .flatMap(link => this.edge(link))
            .map(edge => ({ ...edge, id: `was:${edge.id}`, change: 'removed' as const }));
    }

    /** Marks whoever the findings are about, with an unexpected one outranking what was expected. */
    private markConcerns(): void {
        const { findings, expected, refuted } = this.state;
        const mark = (about: readonly string[] | undefined, message: string, isExpected: boolean) => {
            for (const node of (about ?? []).map(id => this.nodes.get(id))) {
                if (node) {
                    const known = node.concern;
                    node.concern = {
                        isExpected: isExpected && (known?.isExpected ?? true),
                        messages: [...known?.messages ?? [], message]
                    };
                }
            }
        };
        findings.filter(isError).forEach(one => mark(one.about, one.message, false));
        expected.forEach(one => mark(one.about, one.message, true));
        refuted.filter(one => one.isExpected).forEach(one => mark(one.about, `Counterexample to ${one.name}.`, true));
    }
}

/**
 * The link with something to call it by.
 *
 * Most mediations have no name of their own, and are told apart by their ends:
 * a loan's `borrower` is not its `bike`. So the end's name stands in, read
 * towards that end -- turned round when only the other end has one -- and it
 * is not written a second time at the end itself.
 */
function named(edge: ViewRelation, name: string | undefined): ViewRelation {
    if (name) {
        return { ...edge, name };
    }
    const { role, ...targetEnd } = edge.targetEnd;
    if (role) {
        return { ...edge, name: role, targetEnd };
    }
    if (edge.sourceEnd.role) {
        const { role: name, ...end } = edge.sourceEnd;
        return {
            ...edge, name, source: edge.target, target: edge.source, sourceEnd: edge.targetEnd, targetEnd: end,
            ...(edge.whole ? { whole: edge.whole === 'source' ? 'target' as const : 'source' as const } : {})
        };
    }
    if (edge.stereotype) {
        const { stereotype, ...rest } = edge;
        return { ...rest, name: `«${stereotype}»` };
    }
    return edge;
}

/** Whether a class is another, or specializes it at any remove. */
function isKindOf(one: Classifier, other: Classifier): boolean {
    const pending = [one];
    const seen = new Set<Classifier>();
    for (let next = pending.pop(); next; next = pending.pop()) {
        if (next === other) {
            return true;
        }
        if (!seen.has(next)) {
            seen.add(next);
            pending.push(...(isClassDeclaration(next) ? next.specializes : [])
                .map(general => general.ref).filter(general => general !== undefined));
        }
    }
    return false;
}

/** What tells a relation from the others between the same two, without saying where it is written. */
function relationKey(link: StateLink, relation: Relation | undefined): string {
    const owner = relation ? getRelationSource(relation)?.name ?? '' : '';
    return [owner, relation?.stereotype, link.name, relation?.sourceMeta?.name, relation?.targetMeta?.name]
        .map(one => one ?? '').join(':');
}

/** Two relations with nothing to tell them apart still get different ids. */
function numbered(edges: ViewEdge[]): ViewEdge[] {
    const seen = new Map<string, number>();
    return edges.map(edge => {
        const count = (seen.get(edge.id) ?? 0) + 1;
        seen.set(edge.id, count);
        return count === 1 ? edge : { ...edge, id: `${edge.id}#${count}` };
    });
}

function verdictOf(state: StateContents): StateVerdict {
    return state.status === 'violates-as-expected' && state.expected.length === 0 ? 'counterexample' : state.status;
}

function messagesOf(state: StateContents): string[] {
    const errors = state.findings.filter(isError).map(one => one.message);
    const expected = [
        ...state.expected.map(one => one.message),
        ...state.refuted.filter(one => one.isExpected).map(one => `${one.name} does not hold here.`)
    ];
    if (state.status === 'unchecked' && errors.length === 0) {
        return ['There was no time to evaluate it.'];
    }
    return [...new Set([...errors, ...expected])];
}

const isError = (finding: StateFinding): boolean => finding.severity === 'error';

function valuesOf(values: StateIndividual['values']): { values?: ViewValue[] } {
    return values.length === 0 ? {} : {
        values: values.map(one => ({
            name: one.attribute, values: [...one.values], ...(one.isStated ? {} : { isComputed: true as const })
        }))
    };
}

/** The name without the package or ontology the language puts before it. */
function simple(name: string): string {
    return name.slice(Math.max(name.lastIndexOf('.'), name.lastIndexOf(':')) + 1);
}

const placeKey = ({ source, line, column }: StatePlace): string => `${source} ${line} ${column}`;

/** The language counts lines and columns from one, and an editor from zero. */
function locationAt({ source, line, column }: StatePlace): SourceLocation {
    return { uri: source, line: line - 1, character: column - 1, endLine: line - 1, endCharacter: column - 1 };
}
