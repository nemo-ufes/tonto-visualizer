/**
 * The AST, read as a diagram.
 *
 * One walk over the packages in scope produces every node, edge, group and
 * generalization set, with ids that survive the text being edited around them.
 * Nothing here knows about layout, SVG or VS Code: this is the half that can be
 * tested with a string of Tonto and a golden file.
 */

import type { AstNode, Reference } from 'langium';
import { AstUtils } from 'langium';
import type {
    Attribute,
    ClassDeclaration,
    Datatype,
    Enumeration,
    GeneralizationSet,
    Model,
    Package,
    Relation,
    RelationEndMetaAttributes,
    RelationEndTarget
} from './language.js';
import {
    getEffectiveNatures,
    getRelationSource,
    isClassDeclaration,
    isDatatype,
    isEnumeration,
    isExternalRelation,
    isGeneralizationSet,
    isModel,
    isOntologyBody,
    inverseEndsAgree,
    isParthood,
    wholeEndOf
} from './language.js';
import { colorOf } from './natures.js';
import { DATATYPE_COLOR, UNRESOLVED_COLOR } from './palette.js';
import { generalizationId, gensetId, instantiationId, qualify, RelationIds } from './ids.js';
import type { ContentOptions } from './options.js';
import { defaultContentOptions } from './options.js';
import type {
    SourceLocation,
    ViewAttribute,
    ViewEdge,
    ViewGenset,
    ViewGroup,
    ViewModel,
    ViewNode,
    ViewRelation,
    ViewRelationEnd
} from './model.js';

export interface DeriveInput {
    /**
     * Every parsed model in the workspace. What is drawn is decided by the
     * options. Not just the ones drawn: which packages share a name, and so
     * what every package is called, is a fact about all of them.
     */
    models: Model[];
    options?: Partial<ContentOptions>;
    /** The package the view is centred on, when the view follows one file. */
    focus?: string;
    /** `///` documentation, which the language reads from hidden tokens. */
    documentation?: (node: AstNode) => string | undefined;
}

export function derive(input: DeriveInput): ViewModel {
    const view = new Derivation(input).run();
    return filterDerivedMaterial(view, input.options?.derivedMaterialMode ?? defaultContentOptions.derivedMaterialMode);
}

/** Selects how relators and material relations linked by `derivedFrom` appear. */
export function filterDerivedMaterial(view: ViewModel, mode: ContentOptions['derivedMaterialMode']): ViewModel {
    if (mode === 'both') {
        return view;
    }
    const relators = new Set(view.nodes
        .filter(node => node.stereotype === 'relator').map(node => node.id));
    const pairedRelators = new Set<string>();
    const pairedRelations = new Set<string>();
    for (const edge of view.edges) {
        if (edge.kind !== 'relation' || edge.stereotype !== 'material') {
            continue;
        }
        const references = edge.derivedFrom?.filter(id => relators.has(id)) ?? [];
        if (references.length > 0) {
            pairedRelations.add(edge.id);
            references.forEach(id => pairedRelators.add(id));
        }
    }

    const hiddenNodes = mode === 'relations' ? pairedRelators : new Set<string>();
    const hiddenEdges = mode === 'relators' ? pairedRelations : new Set<string>();
    const nodes = view.nodes.filter(node => !hiddenNodes.has(node.id));
    const edges = view.edges.filter(edge => !hiddenEdges.has(edge.id)
        && !hiddenNodes.has(edge.source) && !hiddenNodes.has(edge.target));
    const nodeIds = new Set(nodes.map(node => node.id));
    const edgeIds = new Set(edges.map(edge => edge.id));
    const visibleReferences = (references: string[] | undefined) => references?.filter(id =>
        nodeIds.has(id) || edgeIds.has(id));

    return {
        ...view,
        groups: view.groups.map(group => ({
            ...group, nodes: group.nodes.filter(id => nodeIds.has(id))
        })).filter(group => group.nodes.length > 0),
        nodes: nodes.map(node => {
            const { derivedFrom, ...rest } = node;
            const references = visibleReferences(derivedFrom);
            return { ...rest, ...(references?.length ? { derivedFrom: references } : {}) };
        }),
        edges: edges.map(edge => {
            if (edge.kind !== 'relation') {
                return edge;
            }
            const { derivedFrom, inverseOf, ...rest } = edge;
            const references = visibleReferences(derivedFrom);
            return {
                ...rest,
                ...(inverseOf && edgeIds.has(inverseOf) ? { inverseOf } : {}),
                ...(references?.length ? { derivedFrom: references } : {})
            };
        }),
        gensets: view.gensets.map(genset => {
            const { general, ...rest } = genset;
            return {
                ...rest,
                ...(general && nodeIds.has(general) ? { general } : {}),
                specifics: genset.specifics.filter(id => nodeIds.has(id)),
                categorizers: genset.categorizers.filter(id => nodeIds.has(id))
            };
        })
    };
}

/**
 * The name a package goes by in the diagram.
 *
 * A monolithic ontology -- an `ontology` header followed straight by its
 * declarations -- holds them in a package with no name, since nothing else
 * could `use` it. The language names those declarations by the ontology, and
 * so does the diagram: `shop::Product`, in a box labelled `shop`. Without
 * this the starter model the editor now writes drew nothing at all.
 */
export function packageName(one: Package): string | undefined {
    if (isOntologyBody(one)) {
        const model = one.$container;
        return isModel(model) ? model.ontologies[0]?.name : undefined;
    }
    return one.name ?? undefined;
}

/**
 * The ontology a package belongs to, as the model writes it: the `in` clause
 * of a package in a file of its own, else the header of the document it is
 * written in.
 */
function ontologyOf(one: Package): string | undefined {
    if (one.owner) {
        return one.owner;
    }
    const model = one.$container;
    return isModel(model) ? model.ontologies[0]?.name : undefined;
}

/**
 * The names packages go by in the diagrams of one workspace.
 *
 * A package is named within its ontology, so two ontologies may each have a
 * `core`. Read by bare name they were one package: one box, the second
 * ontology's `core::Person` folded into the first's, and a view of one file
 * drawing the other ontology's package as its own. Where a bare name is shared
 * by packages of different ontologies, each is named by its ontology too --
 * `alpha::core` -- and everywhere else by its name alone, so every id a saved
 * arrangement already holds stays what it was. When a second `core` appears
 * later, the first one's declarations stay where they are written, which is
 * what `renames.ts` carries their positions by.
 *
 * A package of no ontology belongs, by the language's rule, to its document
 * alone: it is checked with the other packages of that file and nothing else.
 * Read by bare name, two such files declaring the same package -- a copy kept
 * beside the original, a variant in a subfolder -- were one package: the
 * classes folded into one box each, and every relation drawn once per copy.
 * Where a bare name is shared by packages of no ontology in different files,
 * each is named by its file too -- `draft::core` -- by as much of the path as
 * tells them apart.
 */
export class PackageNames {
    /** Every bare package name in the workspace and the ontologies that declare it. */
    private readonly owners = new Map<string, Set<string | undefined>>();
    /** The documents declaring each bare package name with no ontology. */
    private readonly unowned = new Map<string, Set<string>>();
    /** What a package of no ontology is qualified by, keyed by name and document. */
    private readonly fileLabels = new Map<string, Map<string, string>>();

    constructor(models: readonly Model[]) {
        for (const model of models) {
            for (const one of model.packages) {
                const name = packageName(one);
                if (name !== undefined) {
                    const ontology = ontologyOf(one);
                    const owners = this.owners.get(name) ?? new Set();
                    owners.add(ontology);
                    this.owners.set(name, owners);
                    const document = documentOf(one);
                    if (ontology === undefined && document !== undefined) {
                        const documents = this.unowned.get(name) ?? new Set();
                        documents.add(document);
                        this.unowned.set(name, documents);
                    }
                }
            }
        }
        for (const [name, documents] of this.unowned) {
            if (documents.size > 1) {
                this.fileLabels.set(name, distinctLabels([...documents]));
            }
        }
    }

    /** What a package is called in the view, or `undefined` for one with no name. */
    of(one: Package): string | undefined {
        const name = packageName(one);
        // A monolithic ontology's package is named by the ontology already.
        if (name === undefined || isOntologyBody(one)) {
            return name;
        }
        const ontology = ontologyOf(one);
        if (ontology === undefined) {
            const document = documentOf(one);
            const label = document !== undefined ? this.fileLabels.get(name)?.get(document) : undefined;
            if (label !== undefined) {
                return qualify(label, name);
            }
        }
        return this.inOntology(ontology, name);
    }

    /**
     * What the package `name` of `ontology` is called in the view. A package
     * from outside the workspace -- an imported ontology's -- is named by its
     * ontology too when a workspace package has its bare name.
     */
    inOntology(ontology: string | undefined, name: string): string {
        const owners = this.owners.get(name);
        const shared = owners !== undefined && (owners.size > 1 || !owners.has(ontology));
        return shared && ontology ? qualify(ontology, name) : name;
    }
}

/** The URI of the document a package is written in, when it has one. */
function documentOf(one: Package): string | undefined {
    return AstUtils.findRootNode(one).$document?.uri.toString();
}

/**
 * The shortest trailing part of each document's path, without `.tonto`, that
 * no other document in the list ends with: `Ownership` and `OwnershipCopy`,
 * or `alpha/model` and `beta/model` for two files of the same name.
 */
function distinctLabels(uris: string[]): Map<string, string> {
    const segments = new Map(uris.map(uri => {
        const path = decodeURIComponent(uri.replace(/^[a-z]+:\/*/i, '')).replace(/\.tonto$/i, '');
        return [uri, path.split('/').filter(part => part !== '')];
    }));
    const labels = new Map<string, string>();
    const longest = Math.max(...[...segments.values()].map(parts => parts.length));
    for (let take = 1; labels.size < uris.length && take <= longest; take++) {
        const tails = new Map<string, string[]>();
        for (const uri of uris) {
            if (!labels.has(uri)) {
                const tail = segments.get(uri)!.slice(-take).join('/');
                tails.set(tail, [...tails.get(tail) ?? [], uri]);
            }
        }
        // A path shorter than `take` gives its whole self again: never hand
        // out a label twice.
        const taken = new Set(labels.values());
        for (const [tail, owners] of tails) {
            const [only, ...others] = owners;
            if (only !== undefined && others.length === 0 && !taken.has(tail)) {
                labels.set(only, tail);
            }
        }
    }
    // Two URIs with the same path cannot both be drawn: name the rest whole.
    for (const uri of uris) {
        if (!labels.has(uri)) {
            labels.set(uri, uri);
        }
    }
    return labels;
}

class Derivation {
    private readonly options: ContentOptions;
    private readonly hidden: Set<string>;
    private readonly nodes = new Map<string, ViewNode>();
    private readonly edges: ViewEdge[] = [];
    private readonly gensets: ViewGenset[] = [];
    private readonly groups = new Map<string, ViewGroup>();
    /** Ids handed out during the walk, so a generalization set can name what it groups. */
    private readonly idOf = new Map<AstNode, string>();
    private readonly relationIds = new RelationIds();
    /** `inverseOf` as it was written, resolved once every relation has an id. */
    private readonly inverses: Array<{ relation: Relation; inverse: Relation }> = [];
    /** `derivedFrom` as it was written, resolved once every class has an id. */
    private readonly derivations: Array<{ client: ViewRelation | ViewNode; from: ReadonlyArray<Reference> }> = [];
    /** Packages inside the view, as AST nodes, so containment is an identity test. */
    private readonly included = new Set<Package>();
    private readonly names: PackageNames;

    constructor(private readonly input: DeriveInput) {
        this.options = { ...defaultContentOptions, ...input.options };
        this.names = new PackageNames(input.models);
        this.hidden = new Set(this.options.hidden ?? []);
    }

    run(): ViewModel {
        const packages = this.input.models.flatMap(model => model.packages);
        const included = this.options.includedPackages ? new Set(this.options.includedPackages) : undefined;
        for (const one of packages) {
            const name = this.names.of(one);
            if (name !== undefined && (!included || included.has(name))) {
                this.included.add(one);
            }
        }

        for (const one of this.included) {
            this.walkPackage(one);
        }
        // Second pass: a generalization set names classes and relations, and the
        // ids it names are only known once the walk that hands them out is done.
        for (const one of this.included) {
            for (const declaration of one.declarations) {
                if (isGeneralizationSet(declaration)) {
                    this.addGenset(declaration, one);
                }
            }
        }

        const edges = this.edges.filter(edge => this.nodes.has(edge.source) && this.nodes.has(edge.target));
        this.linkInverses(edges);
        this.linkDerivations(edges);

        return {
            ...(this.input.focus ? { focus: this.input.focus } : {}),
            groups: [...this.groups.values()],
            nodes: [...this.nodes.values()],
            edges,
            gensets: this.options.showGensets ? this.gensets : []
        };
    }

    /**
     * Marks each half of an inverse pair with the id of the other half.
     *
     * Written on one side only -- `Man.hasChild inverseOf Person.hasFather` --
     * and recorded on both, because a drawing that shows the pair as one line
     * has to be able to reach the other half from whichever of the two it is
     * looking at.
     *
     * Only a pair that really is one association twice over is marked: the two
     * must run between the same classes in opposite directions. An `inverseOf`
     * naming something else is a model the validator will reject, and drawing
     * two unrelated relations as one line would be the picture disagreeing with
     * it.
     */
    private linkInverses(edges: ViewEdge[]): void {
        const byId = new Map(edges.map(edge => [edge.id, edge]));
        const relationAt = (relation: Relation): ViewRelation | undefined => {
            const found = byId.get(this.idOf.get(relation) ?? '');
            return found?.kind === 'relation' ? found : undefined;
        };
        const candidates = new Map<string, { one: ViewRelation; other: ViewRelation }>();
        for (const { relation, inverse } of this.inverses) {
            const one = relationAt(relation);
            const other = relationAt(inverse);
            if (!one || !other || one.id === other.id) {
                continue;
            }
            if (one.source !== other.target || one.target !== other.source) {
                continue;
            }
            if (!inverseEndsAgree(relation, inverse)) {
                continue;
            }
            const key = one.id < other.id ? `${one.id}\0${other.id}` : `${other.id}\0${one.id}`;
            candidates.set(key, { one, other });
        }

        // More than one relation claiming the same inverse is not one
        // association stated twice. Leave every claim visible so the malformed
        // model cannot look valid in the diagram.
        const claims = new Map<string, number>();
        for (const { one, other } of candidates.values()) {
            claims.set(one.id, (claims.get(one.id) ?? 0) + 1);
            claims.set(other.id, (claims.get(other.id) ?? 0) + 1);
        }
        for (const { one, other } of candidates.values()) {
            if (claims.get(one.id) === 1 && claims.get(other.id) === 1) {
                one.inverseOf = other.id;
                other.inverseOf = one.id;
            }
        }
    }

    /**
     * Resolves each `derivedFrom` to what it names that is in the view: the
     * classes a relation is derived from, and the relations or event types a
     * historical role is.
     *
     * Only after the walk, because the relator is often declared after the
     * relation that is read off it, and a participation is walked after every
     * class of its package -- before then neither has an id to point at.
     */
    private linkDerivations(edges: ViewEdge[]): void {
        const drawn = new Set(edges.map(edge => edge.id));
        for (const { client, from } of this.derivations) {
            const ids = [...new Set(from
                .map(reference => (reference.ref ? this.idOf.get(reference.ref) : undefined))
                .filter((id): id is string => id !== undefined && (this.nodes.has(id) || drawn.has(id))))];
            if (ids.length > 0) {
                client.derivedFrom = ids;
            }
        }
    }

    private walkPackage(one: Package): void {
        for (const declaration of one.declarations) {
            if (isClassDeclaration(declaration)) {
                this.addClass(declaration, false);
            } else if (isDatatype(declaration) || isEnumeration(declaration)) {
                if (this.options.showDatatypes) {
                    this.addValueType(declaration, false);
                }
            } else if (isExternalRelation(declaration)) {
                this.addRelation(declaration);
            }
        }
        // Relations declared inside a class body are walked after the
        // declarations of the package, so both ends usually exist as nodes by
        // the time an edge mentions them. Whichever end is still missing is
        // added on demand, as external or unresolved.
        for (const declaration of one.declarations) {
            if (isClassDeclaration(declaration)) {
                for (const relation of declaration.relations) {
                    this.addRelation(relation);
                }
            }
        }
    }

    private addClass(declaration: ClassDeclaration, isExternal: boolean): string | undefined {
        const id = this.declarationId(declaration);
        if (this.hidden.has(id)) {
            return undefined;
        }
        const existing = this.nodes.get(id);
        if (existing) {
            // A class first met as the far end of a relation is a placeholder
            // until its own package is walked; walking it fills the card in.
            if (existing.isExternal && !isExternal) {
                this.nodes.delete(id);
            } else {
                return id;
            }
        }

        this.idOf.set(declaration, id);
        const natures = this.naturesOf(declaration);
        const node: ViewNode = {
            id,
            kind: 'class',
            name: declaration.name,
            package: this.names.of(declaration.$container),
            stereotype: declaration.stereotype,
            ...(natures ? { natures } : {}),
            color: colorOf(declaration),
            isExternal,
            ...(declaration.isPowerType ? { isPowerType: true } : {}),
            attributes: this.attributesOf(declaration.attributes),
            ...this.documentedAt(declaration)
        };
        this.put(node);

        // An element from outside the view is drawn because something inside
        // points at it, and it is drawn as a card and nothing more. Following
        // its own supertypes and relations would walk out of the view one
        // generalization at a time and quietly bring a whole other package back.
        if (isExternal) {
            return id;
        }

        for (const parent of declaration.specializes) {
            const target = parent.ref
                ? this.reference(parent.ref)
                : this.unresolved(parent.$refText);
            if (target) {
                this.addEdge({
                    kind: 'generalization', id: generalizationId(id, target), source: id, target,
                    ...this.locatedAtSpecialization(declaration, parent)
                });
            }
        }

        if (declaration.derivedFrom.length > 0) {
            this.derivations.push({ client: node, from: declaration.derivedFrom });
        }

        const instantiated = declaration.instanceOf;
        if (instantiated) {
            const target = instantiated.ref
                ? this.reference(instantiated.ref)
                : this.unresolved(instantiated.$refText);
            if (target) {
                this.addEdge({ kind: 'instantiation', id: instantiationId(id, target), source: id, target });
            }
        }

        return id;
    }

    private addValueType(declaration: Datatype | Enumeration, isExternal: boolean): string | undefined {
        const id = this.declarationId(declaration);
        if (this.hidden.has(id)) {
            return undefined;
        }
        if (this.nodes.has(id)) {
            return id;
        }
        this.idOf.set(declaration, id);
        const isEnum = isEnumeration(declaration);
        this.put({
            id,
            kind: isEnum ? 'enumeration' : 'datatype',
            name: declaration.name,
            package: this.names.of(declaration.$container),
            stereotype: isEnum ? 'enum' : 'datatype',
            color: DATATYPE_COLOR,
            isExternal,
            attributes: this.attributesOf(declaration.attributes),
            ...(isEnum ? { literals: declaration.literals.map(literal => literal.name) } : {}),
            ...this.documentedAt(declaration)
        });

        if (isExternal) {
            return id;
        }

        for (const parent of declaration.specializes) {
            const target = parent.ref ? this.reference(parent.ref) : this.unresolved(parent.$refText);
            if (target) {
                this.addEdge({
                    kind: 'generalization', id: generalizationId(id, target), source: id, target,
                    ...this.locatedAtSpecialization(declaration, parent)
                });
            }
        }
        return id;
    }

    private addRelation(relation: Relation): void {
        const sourceNode = getRelationSource(relation);
        const source = sourceNode
            ? this.reference(sourceNode)
            : this.unresolved(isExternalRelation(relation) ? relation.source?.$refText : undefined);
        const target = relation.target?.ref
            ? this.reference(relation.target.ref)
            : this.unresolved(relation.target?.$refText);
        if (!source || !target) {
            return;
        }

        const id = this.relationIds.next(source, target, relation.stereotype, relation.name);
        this.idOf.set(relation, id);
        // Which relation `inverseOf` names is the language's answer, and the
        // relation it names may not have been walked yet, so the reference is
        // kept and resolved to an id in `linkInverses`.
        if (relation.inverseOf?.ref) {
            this.inverses.push({ relation, inverse: relation.inverseOf.ref });
        }
        const whole = isParthood(relation) ? wholeEndOf(relation) : undefined;
        const edge: ViewRelation = {
            kind: 'relation',
            id,
            source,
            target,
            ...(relation.stereotype ? { stereotype: relation.stereotype } : {}),
            ...(relation.name ? { name: relation.name } : {}),
            sourceEnd: this.endOf(relation.sourceMeta, cardinality(relation.sourceCardinality), whole === 'source'),
            targetEnd: this.endOf(relation.targetMeta, cardinality(relation.targetCardinality), whole === 'target'),
            ...(whole ? { whole } : {}),
            ...(relation.specializes?.$refText ? { specializes: relation.specializes.$refText } : {}),
            ...this.documentedRelation(relation)
        };
        this.addEdge(edge);
        if (relation.derivedFrom.length > 0) {
            this.derivations.push({ client: edge, from: relation.derivedFrom });
        }
    }

    private addGenset(declaration: GeneralizationSet, owner: Package): void {
        const id = gensetId(this.names.of(owner), declaration.name);
        const general = declaration.general?.ref ? this.idOf.get(declaration.general.ref) : undefined;
        const specifics = declaration.specifics
            .map(specific => (specific.ref ? this.idOf.get(specific.ref) : undefined))
            .filter((value): value is string => value !== undefined);
        const categorizers = declaration.categorizers
            .map(categorizer => (categorizer.ref ? this.idOf.get(categorizer.ref) : undefined))
            .filter((value): value is string => value !== undefined);

        this.gensets.push({
            id,
            name: declaration.name,
            disjoint: declaration.disjoint,
            complete: declaration.complete,
            ...(general ? { general } : {}),
            specifics,
            categorizers,
            ...this.locatedAt(declaration)
        });

        // A set may be the declaration of the specializations, not merely a
        // label over `specializes` clauses written on the classes. Both forms
        // mean the same thing in the language, so the view must expose the
        // same generalization edges for either one. Besides drawing the shared
        // triangle, those edges are what make layout keep the family together.
        if (general) {
            for (const specific of specifics) {
                const edge = this.edges.find(
                    candidate => candidate.kind === 'generalization'
                        && candidate.source === specific
                        && candidate.target === general
                );
                if (edge && edge.kind === 'generalization') {
                    edge.genset = id;
                } else {
                    this.addEdge({
                        kind: 'generalization',
                        id: generalizationId(specific, general),
                        source: specific,
                        target: general,
                        genset: id
                    });
                }
            }
        }
    }

    /**
     * The id of something an edge points at, adding it to the view when it is
     * outside the packages in scope.
     */
    private reference(node: RelationEndTarget): string | undefined {
        const known = this.idOf.get(node);
        if (known) {
            return known;
        }
        const inScope = this.included.has(node.$container);
        if (!inScope && !this.options.showExternalReferences) {
            return undefined;
        }
        if (isClassDeclaration(node)) {
            return this.addClass(node, !inScope);
        }
        if (!this.options.showDatatypes) {
            return undefined;
        }
        return this.addValueType(node, !inScope);
    }

    /**
     * A name the linker could not resolve still says something, so it is drawn
     * -- as a ghost card rather than as a silently missing edge, which is the
     * difference between a diagram that keeps up with typing and one that
     * blinks out halfway through a word.
     */
    private unresolved(refText: string | undefined): string | undefined {
        if (!refText || !this.options.showExternalReferences) {
            return undefined;
        }
        const id = refText.replaceAll('.', '::');
        const separator = id.lastIndexOf('::');
        if (this.hidden.has(id)) {
            return undefined;
        }
        if (!this.nodes.has(id)) {
            this.put({
                id,
                kind: 'unresolved',
                name: separator >= 0 ? id.slice(separator + 2) : id,
                ...(id.includes('::') ? { package: id.slice(0, id.lastIndexOf('::')) } : {}),
                color: UNRESOLVED_COLOR,
                isExternal: true,
                attributes: []
            });
        }
        return id;
    }

    private put(node: ViewNode): void {
        this.nodes.set(node.id, node);
        const groupName = node.package ?? '';
        const group = this.groups.get(groupName) ?? {
            id: `pkg:${groupName}`,
            name: groupName,
            isExternal: node.isExternal,
            nodes: []
        };
        group.isExternal = group.isExternal && node.isExternal;
        group.nodes.push(node.id);
        this.groups.set(groupName, group);
    }

    private typeIdOf(attribute: Attribute): { typeId?: string } {
        const type = attribute.type?.ref;
        if ((!isDatatype(type) && !isEnumeration(type)) || AstUtils.getDocument(type).uri.scheme !== 'file') {
            return {};
        }
        return { typeId: this.declarationId(type) };
    }

    private declarationId(declaration: ClassDeclaration | Datatype | Enumeration): string {
        return qualify(this.names.of(declaration.$container), declaration.name);
    }

    private naturesOf(declaration: ClassDeclaration): ViewNode['natures'] {
        const effective = getEffectiveNaturesSafely(declaration);
        if (!effective) {
            return undefined;
        }
        return {
            natures: [...effective.natures],
            origin: effective.origin,
            ...(effective.from ? { from: effective.from.name } : {})
        };
    }

    private attributesOf(attributes: Attribute[]): ViewAttribute[] {
        return attributes
            .filter(attribute => this.options.showDatatypes
                || (!isDatatype(attribute.type?.ref) && !isEnumeration(attribute.type?.ref)))
            .map(attribute => ({
                name: attribute.name,
                type: attribute.type?.ref?.name ?? attribute.type?.$refText ?? '?',
                ...this.typeIdOf(attribute),
                ...(attribute.cardinality ? { cardinality: cardinality(attribute.cardinality) } : {}),
                stereotypes: [...attribute.stereotypes],
                isOrdered: attribute.isOrdered,
                isConst: attribute.isConst,
                isAddOnly: attribute.isAddOnly,
                isDerived: attribute.isDerived
            }));
    }

    private addEdge(edge: ViewEdge): void {
        // Hidden edges still consume their stable id, so hiding the first of two
        // otherwise identical relations cannot rename the second one.
        if (!this.hidden.has(edge.id)) {
            this.edges.push(edge);
        }
    }

    private endOf(
        meta: RelationEndMetaAttributes | undefined,
        card: string | undefined,
        isWhole: boolean
    ): ViewRelationEnd {
        return {
            ...(card ? { cardinality: card } : {}),
            ...(meta?.name ? { role: meta.name } : {}),
            isConst: meta?.isConst ?? false,
            isAddOnly: meta?.isAddOnly ?? false,
            ...(meta?.subsets?.$refText ? { subsets: meta.subsets.$refText } : {}),
            ...(meta?.redefines?.$refText ? { redefines: meta.redefines.$refText } : {}),
            ...(isWhole ? { isWhole: true } : {})
        };
    }

    private documentedAt(node: AstNode): { documentation?: string; source?: SourceLocation } {
        const documentation = this.input.documentation?.(node);
        return {
            ...(documentation ? { documentation } : {}),
            ...this.locatedAt(node)
        };
    }

    private documentedRelation(node: AstNode): { documentation?: string; source_?: SourceLocation } {
        const documentation = this.input.documentation?.(node);
        const location = this.locatedAt(node);
        return {
            ...(documentation ? { documentation } : {}),
            ...(location.source ? { source_: location.source } : {})
        };
    }

    /**
     * Where a specialization is written.
     *
     * `phase Child specializes Person` declares the class and the
     * specialization in one line, so a generalization has no declaration of its
     * own to open. The parent's name inside the child is the narrowest thing to
     * point at, and the text the reader would change to take the line away.
     */
    private locatedAtSpecialization(
        child: AstNode, parent: Reference<AstNode>
    ): { source_?: SourceLocation } {
        const range = parent.$refNode?.range;
        if (!range) {
            return {};
        }
        return {
            source_: {
                uri: AstUtils.getDocument(child).uri.toString(),
                line: range.start.line,
                character: range.start.character,
                endLine: range.end.line,
                endCharacter: range.end.character
            }
        };
    }

    private locatedAt(node: AstNode): { source?: SourceLocation } {
        const range = node.$cstNode?.range;
        if (!range) {
            return {};
        }
        return {
            source: {
                uri: AstUtils.getDocument(node).uri.toString(),
                line: range.start.line,
                character: range.start.character,
                endLine: range.end.line,
                endCharacter: range.end.character
            }
        };
    }
}

/**
 * `getEffectiveNatures` walks ancestors, and a model being typed can hold a
 * cycle for a keystroke or two. A diagram is not the place that reports it.
 */
function getEffectiveNaturesSafely(declaration: ClassDeclaration) {
    try {
        return getEffectiveNatures(declaration);
    } catch {
        return undefined;
    }
}

function cardinality(value: { lowerBound: number | string; upperBound?: number | string } | undefined): string | undefined {
    if (!value) {
        return undefined;
    }
    return value.upperBound === undefined ? `${value.lowerBound}` : `${value.lowerBound}..${value.upperBound}`;
}
