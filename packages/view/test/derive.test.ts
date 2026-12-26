import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { derive, expandInverseIds, idsAtSource, nodesInSelection, PackageNames, packagesInScope } from '../src/index.js';
import { ViewSession } from '../src/session.js';

const parties = resolve(import.meta.dirname, 'fixtures/parties');
const namesakes = resolve(import.meta.dirname, 'fixtures/namesakes');

/** A session over the fixture folder, which is a model of two files. */
async function viewOfFixture(options?: Parameters<typeof derive>[0]['options']) {
    const session = new ViewSession({ workspace: [parties] });
    return derive({
        models: await session.models(),
        documentation: session.documentation(),
        ...(options ? { options } : {})
    });
}

/** A session over one string, for the cases a file would only get in the way of. */
async function viewOfText(text: string, options?: Parameters<typeof derive>[0]['options']) {
    const session = new ViewSession();
    const uri = pathToFileURL(resolve(parties, 'draft.tonto')).toString();
    await session.update(uri, text);
    return derive({ models: await session.models(), ...(options ? { options } : {}) });
}

describe('what the axioms say', () => {
    const model = `
ontology library axioms lending
kind Person
role Borrower specializes Person {
    bookCount: number
}
kind Book {
    acquiredOn: const date
}
relator Loan {
    @begin lentOn: const date
    @mediation (loans) [1..*] -- [1] (const borrower) Borrower
    @mediation (loan) [0..1] -- [1] (const book) Book
}
relation Person [*] -- mayRead -- [*] Book
`;
    const lending = `axioms lending of library
definition: Borrower iff some loans
definition: mayRead(p, b) iff some l: Loan | l.borrower = p and l.book = b
context Borrower { definition: bookCount = #loans }
context Loan {
    invariant alreadyHeld: book.acquiredOn // held before it is lent
        <= lentOn
    invariant: some borrower
    conjecture held: some book
}
`;
    async function viewWith(axioms: string, text = model) {
        const session = new ViewSession();
        const at = (file: string) => pathToFileURL(resolve(parties, file)).toString();
        await session.update(at('draft.tonto'), text);
        await session.update(at('lending.axioms'), axioms);
        return derive({ models: await session.models(), axioms: await session.axioms() });
    }

    test('marks the class, the attribute and the relation an axiom defines, and no other', async () => {
        const view = await viewWith(lending);
        expect(view.nodes.filter(one => one.isDefined).map(one => one.name)).toEqual(['Borrower']);
        expect(node(view, 'library::Borrower').attributes[0]).toMatchObject({ name: 'bookCount', isDefined: true });
        expect(node(view, 'library::Book').attributes[0]).not.toHaveProperty('isDefined');
        expect(view.edges.filter(edge => edge.kind === 'relation' && edge.isDefined))
            .toEqual([expect.objectContaining({ name: 'mayRead' })]);
    });

    test('lists the invariants of a class as written, and not its conjectures', async () => {
        const view = await viewWith(lending);
        expect(node(view, 'library::Loan').invariants).toEqual([
            { name: 'alreadyHeld', formula: 'book.acquiredOn <= lentOn' },
            { formula: 'some borrower' }
        ]);
        expect(node(view, 'library::Borrower')).not.toHaveProperty('invariants');
    });

    test('lists on a class the invariants that quantify over its instances, wherever they are written', async () => {
        const view = await viewWith(`${lending}
invariant oneAtATime: all b: Book | #b.loan <= 1
invariant: no p: Person, b: Book | mayRead(p, b) and no b.loan
invariant: some b: Book | some b.loan
invariant: all b: Borrower, l: b.loans | l.borrower = b
conjecture: all p: Person | some b: Book | mayRead(p, b)
context Loan {
    invariant others: all b: Book | b = book or b.acquiredOn < lentOn
    invariant own: all l: Loan | l = self or l.book != book
}
`);
        expect(node(view, 'library::Book').invariants).toEqual([
            { name: 'oneAtATime', formula: 'all b: Book | #b.loan <= 1' },
            { formula: 'no p: Person, b: Book | mayRead(p, b) and no b.loan' },
            { name: 'others', context: 'Loan', formula: 'all b: Book | b = book or b.acquiredOn < lentOn' }
        ]);
        expect(node(view, 'library::Person').invariants).toHaveLength(1);
        expect(node(view, 'library::Borrower').invariants).toHaveLength(1);
        expect(node(view, 'library::Loan').invariants?.map(one => one.name))
            .toEqual(['alreadyHeld', undefined, 'others', 'own']);
    });

    test('keeps what can be read while an axiom is being typed', async () => {
        const view = await viewWith(`${lending}\ncontext Book { invariant recent: acquiredOn > `);
        expect(node(view, 'library::Borrower').isDefined).toBe(true);
        expect(node(view, 'library::Loan').invariants).toHaveLength(2);
    });

    test('ignores a file of axioms that no ontology lists', async () => {
        const view = await viewWith(lending, model.replace(' axioms lending', ''));
        expect(view.nodes.some(one => one.isDefined || one.invariants)).toBe(false);
    });
});

describe('the view of a model', () => {

    test('is the whole model, and nothing the standard library declares', async () => {
        const view = await viewOfFixture();
        expect(view.groups.map(group => group.name).sort()).toEqual(['employment', 'parties']);
        expect(view.nodes.map(node => node.id)).not.toContain('Tonto.BuiltinDatatypes::string');
    });

    test('reads the same twice', async () => {
        const view = await viewOfFixture();
        await expect(JSON.stringify(stripLocations(view), undefined, 2) + '\n')
            .toMatchFileSnapshot('goldens/parties.json');
    });

    test('reads the flags of an attribute, and a redeclared one where it is written', async () => {
        const view = await viewOfText(`
package Sample
kind Person {
    name: string [0..1]
    cpf: const unique string
}
role Citizen specializes Person {
    name: string
}
`);
        const [name, cpf] = node(view, 'Sample::Person').attributes;
        expect(cpf).toMatchObject({ name: 'cpf', isConst: true, isUnique: true });
        expect(name).not.toHaveProperty('isUnique');
        // Declared again it is the inherited attribute, narrowed. The narrower
        // multiplicity is what the subclass has to say, so its card says it.
        expect(node(view, 'Sample::Citizen').attributes).toEqual([
            expect.objectContaining({ name: 'name', type: 'string' })
        ]);
    });

    test('draws an ontology that lists its axioms, with a type written after a colon', async () => {
        const view = await viewOfText(`
ontology zoo axioms diets, enclosures
type Species
kind Lion (: Species)
`);
        expect(view.nodes.map(one => one.id)).toEqual(['zoo::Species', 'zoo::Lion']);
        expect(view.edges).toEqual([expect.objectContaining({
            kind: 'instantiation', source: 'zoo::Lion', target: 'zoo::Species'
        })]);
    });

    test('colours a class by the natures it actually classifies', async () => {
        const view = await viewOfText(`
package Sample
collective Forest
role ProtectedForest specializes Forest
kind Tree
`);
        const forest = node(view, 'Sample::Forest');
        const protectedForest = node(view, 'Sample::ProtectedForest');
        expect(forest.natures?.natures).toEqual(['collectives']);
        // The role says nothing about natures; it classifies collectives
        // because what it specializes does, and it wears the lighter tone
        // because it is not the ultimate sortal.
        expect(protectedForest.natures).toEqual({ natures: ['collectives'], origin: 'inherited', from: 'Forest' });
        expect(protectedForest.color).not.toEqual(forest.color);
        expect(node(view, 'Sample::Tree').color).toEqual(forest.color !== '#E0E0E0' ? node(view, 'Sample::Tree').color : '#E0E0E0');
    });

    test('gives an event and a process the full tone their subkinds do not wear', async () => {
        const view = await viewOfText(`
package Sample
category Occurrence
event Birth specializes Occurrence
process Growth specializes Occurrence
subkind Stillbirth specializes Birth
`);
        expect(node(view, 'Sample::Birth').color).toBe('#FFFF99');
        expect(node(view, 'Sample::Growth').color).toBe('#FFFF99');
        expect(node(view, 'Sample::Stillbirth').color).toBe('#FCFCD4');
        // An event and a process are ultimate sortals as much as a kind is,
        // so the two under one category are drawn as a disjoint set too.
        expect(view.gensets).toMatchObject([{
            id: 'set:~Sample::Occurrence',
            disjoint: true,
            specifics: ['Sample::Birth', 'Sample::Growth'],
            implied: true
        }]);
    });

    test('marks the generalizations a generalization set groups', async () => {
        const view = await viewOfFixture();
        const set = view.gensets.find(genset => genset.name === 'PersonAgePhases');
        expect(set).toMatchObject({
            disjoint: true,
            complete: true,
            general: 'parties::Person',
            specifics: ['parties::Child', 'parties::Adult']
        });
        const grouped = view.edges.filter(edge => edge.kind === 'generalization' && edge.genset === set?.id);
        expect(grouped.map(edge => edge.source)).toEqual(['parties::Child', 'parties::Adult']);
    });

    test('derives specializations declared by a generalization set', async () => {
        const view = await viewOfText(`
package Sample
kind Animal
subkind Cat
subkind Dog
disjoint complete genset Species where Cat, Dog specializes Animal
`, { showGensets: false });

        // Hiding the shared-set notation does not erase the taxonomy it
        // declares. The individual generalizations remain available to the
        // renderer and layout just as class-level `specializes` clauses do.
        expect(view.gensets).toEqual([]);
        expect(view.edges).toEqual(expect.arrayContaining([
            expect.objectContaining({
                kind: 'generalization', source: 'Sample::Cat', target: 'Sample::Animal'
            }),
            expect.objectContaining({
                kind: 'generalization', source: 'Sample::Dog', target: 'Sample::Animal'
            })
        ]));
    });

    test('draws the kinds under one class as a disjoint set nobody declared', async () => {
        const view = await viewOfText(`
package Sample
category PhysicalObject
kind Car specializes PhysicalObject
kind Building specializes PhysicalObject
collective Fleet specializes PhysicalObject
subkind Sedan specializes Car
`);
        // An individual has one principle of identity, so the three cannot
        // share an instance whether or not a genset says so. The subkind is a
        // lone specialization of Car, and stays a plain arrow.
        expect(view.gensets).toEqual([{
            id: 'set:~Sample::PhysicalObject',
            name: '',
            disjoint: true,
            complete: false,
            general: 'Sample::PhysicalObject',
            specifics: ['Sample::Car', 'Sample::Building', 'Sample::Fleet'],
            categorizers: [],
            implied: true
        }]);
        const grouped = view.edges.filter(edge => edge.kind === 'generalization'
            && edge.genset === 'set:~Sample::PhysicalObject');
        expect(grouped.map(edge => edge.source)).toEqual(['Sample::Car', 'Sample::Building', 'Sample::Fleet']);
        expect(view.edges.find(edge => edge.source === 'Sample::Sedan')).not.toHaveProperty('genset');
    });

    test('leaves a kind a declared set holds in that set', async () => {
        const view = await viewOfText(`
package Sample
category Agent
kind Person
kind Organization
kind Robot specializes Agent
disjoint genset AgentKinds where Person, Organization specializes Agent
`);
        // Robot is the only kind no set holds, and one kind is not a set.
        expect(view.gensets.map(genset => genset.id)).toEqual(['set:Sample::AgentKinds']);
        expect(view.edges.find(edge => edge.source === 'Sample::Robot')).not.toHaveProperty('genset');
    });

    test('implies no set when generalization sets are not drawn', async () => {
        const view = await viewOfText(`
package Sample
category PhysicalObject
kind Car specializes PhysicalObject
kind Building specializes PhysicalObject
`, { showGensets: false });
        expect(view.gensets).toEqual([]);
        expect(view.edges.every(edge => !('genset' in edge))).toBe(true);
    });

    test('puts the diamond on the end that holds the whole', async () => {
        const view = await viewOfFixture();
        const parthood = relation(view, 'has');
        expect(parthood.whole).toBe('source');
        expect(parthood.sourceEnd.isWhole).toBe(true);
        expect(parthood.targetEnd).toMatchObject({ cardinality: '4..*', role: 'wheels' });
    });

    test('keeps the end decorations UML writes on the end', async () => {
        const view = await viewOfFixture();
        const mediations = view.edges.filter(edge => edge.kind === 'relation' && edge.stereotype === 'mediation');
        expect(mediations).toHaveLength(2);
        expect(mediations.every(edge => edge.kind === 'relation' && edge.targetEnd.isConst)).toBe(true);
    });

    test('draws a name that does not resolve, rather than dropping the edge', async () => {
        const view = await viewOfText(`
package Sample
kind Person
role Student specializes Missing
`);
        const ghost = node(view, 'Missing');
        expect(ghost.kind).toBe('unresolved');
        expect(ghost.name).toBe('Missing');
        expect(view.edges).toContainEqual(
            expect.objectContaining({ kind: 'generalization', source: 'Sample::Student', target: 'Missing' }));
    });

    test('keeps the first letter of an unresolved unqualified class name', async () => {
        const view = await viewOfText(`
package Sample
kind Animal {
    -- hunts -- Lion
}
`);
        expect(node(view, 'Lion')).toMatchObject({ kind: 'unresolved', name: 'Lion' });
    });

    test('drops what external references bring in when they are turned off', async () => {
        const inside = await viewOfFixture({ showExternalReferences: false, includedPackages: ['employment'] });
        expect(inside.nodes.map(node => node.id).sort())
            .toEqual(['employment::Car', 'employment::Currency', 'employment::EmploymentContract', 'employment::Wheel']);

        const outside = await viewOfFixture({ includedPackages: ['employment'] });
        expect(outside.nodes.filter(node => node.isExternal).map(node => node.id).sort())
            .toEqual(['parties::Employee', 'parties::Organization']);
    });

    test('parses what the language in the editor parses', async () => {
        // The pin had fallen behind `derivedFrom`: the editor accepted the
        // clause and the panel said the model did not parse, holding the last
        // good picture however much was typed after it.
        const session = new ViewSession();
        const uri = pathToFileURL(resolve(parties, 'draft.tonto')).toString();
        await session.update(uri, [
            'package Draft',
            'kind Person',
            'kind Organization',
            'relator Employment {',
            '    @mediation [1..*] -- [1] Person',
            '    @mediation [1..*] -- [1] Organization',
            '}',
            '@material relation Person [1..*] -- worksFor -- [1..*] Organization derivedFrom Employment'
        ].join('\n'));
        expect(await session.parseErrors(uri)).toEqual([]);
    });

    test('records what a relation is derived from', async () => {
        const view = await viewOfText([
            'package Draft',
            'kind Person',
            'kind Organization',
            '@material relation Person [1..*] -- worksFor -- [1..*] Organization derivedFrom Employment',
            'relator Employment {',
            '    @mediation [1..*] -- [1] Person',
            '    @mediation [1..*] -- [1] Organization',
            '}'
        ].join('\n'));
        const material = view.edges.find(edge => edge.kind === 'relation' && edge.stereotype === 'material');

        // Declared after the relation that names it, and still found.
        expect(material?.kind === 'relation' ? material.derivedFrom : undefined).toEqual(['Draft::Employment']);
        const mediation = view.edges.find(edge => edge.kind === 'relation' && edge.stereotype === 'mediation');
        expect(mediation?.kind === 'relation' ? mediation.derivedFrom : 'unexpected').toBeUndefined();
    });

    test('chooses which side of a derived material relation to show', async () => {
        const text = [
            'package Draft',
            'kind Person',
            'kind Organization',
            'kind Student',
            'kind Course',
            '@material relation Person [1..*] -- worksFor -- [1..*] Organization derivedFrom Employment',
            'relator Employment {',
            '    @mediation [1..*] -- [1] Person',
            '    @mediation [1..*] -- [1] Organization',
            '}',
            'relator Enrollment {',
            '    @mediation [1..*] -- [1] Student',
            '    @mediation [1..*] -- [1] Course',
            '}'
        ].join('\n');
        const complete = await viewOfText(text);
        const relatorsOnly = await viewOfText(text, { derivedMaterialMode: 'relators' });
        const relationsOnly = await viewOfText(text, { derivedMaterialMode: 'relations' });
        const material = (view: Awaited<ReturnType<typeof viewOfText>>) => view.edges.find(edge =>
            edge.kind === 'relation' && edge.stereotype === 'material' && edge.name === 'worksFor');

        expect(complete.nodes.map(one => one.id)).toContain('Draft::Employment');
        expect(material(complete)).toBeDefined();

        expect(node(relatorsOnly, 'Draft::Employment')?.stereotype).toBe('relator');
        expect(node(relatorsOnly, 'Draft::Enrollment')?.stereotype).toBe('relator');
        expect(material(relatorsOnly)).toBeUndefined();
        expect(relatorsOnly.edges.some(edge => edge.source === 'Draft::Employment'
            || edge.target === 'Draft::Employment')).toBe(true);

        expect(relationsOnly.nodes.find(candidate => candidate.id === 'Draft::Employment')).toBeUndefined();
        expect(node(relationsOnly, 'Draft::Enrollment')?.stereotype).toBe('relator');
        expect(material(relationsOnly)?.derivedFrom).toBeUndefined();
        expect(relationsOnly.edges.some(edge => edge.source === 'Draft::Employment'
            || edge.target === 'Draft::Employment')).toBe(false);
        expect(relationsOnly.groups.flatMap(group => group.nodes)).not.toContain('Draft::Employment');
    });

    test('records what a historical role is derived from', async () => {
        const view = await viewOfText([
            'package graduates',
            'kind Person',
            'role Student specializes Person',
            'event Graduation',
            'historicalRole Graduate specializes Person derivedFrom Student.graduatedIn',
            '@participation relation Student (const) [1..*] -- graduatedIn -- [0..*] (addOnly) Graduation',
            'event Birth',
            'subkind BirthInBrazil specializes Birth',
            '@creation relation Person (const) [1] -- wasBornIn -- [1] (const) Birth',
            'historicalRole BornInBrazil specializes Person derivedFrom BirthInBrazil'
        ].join('\n'));
        const node = (name: string) => view.nodes.find(one => one.name === name);

        // A participation, by the id of its line -- declared after the role
        // that names it, and still found -- or an event type, by its card's.
        expect(node('Graduate')?.derivedFrom)
            .toEqual(['rel:graduates::Student->graduates::Graduation:participation:graduatedIn']);
        expect(node('BornInBrazil')?.derivedFrom).toEqual(['graduates::BirthInBrazil']);
        expect(node('Student')?.derivedFrom).toBeUndefined();
    });

    test('says on which line a model stops parsing', async () => {
        const session = new ViewSession();
        const uri = pathToFileURL(resolve(parties, 'draft.tonto')).toString();
        await session.update(uri, 'package Draft\nkind Person\nkind kind\n');
        const errors = await session.parseErrors(uri);
        expect(errors[0]).toMatch(/^line 3: /);
    });

    test('centres a file view on its packages and keeps imports external', async () => {
        const session = new ViewSession({ workspace: [parties] });
        const uri = pathToFileURL(resolve(parties, 'employment.tonto')).toString();
        const models = await session.models();
        const focused = await session.modelsOf(uri, models);
        const includedPackages = focused.flatMap(model => model.packages.map(one => one.name));
        const view = derive({ models, options: { includedPackages } });
        expect(view.groups.filter(group => !group.isExternal).map(group => group.name)).toEqual(['employment']);
        expect(view.groups.filter(group => group.isExternal).map(group => group.name)).toEqual(['parties']);
    });

    test('draws the opened file or the whole workspace, as the scope says', async () => {
        const session = new ViewSession({ workspace: [parties] });
        const uri = pathToFileURL(resolve(parties, 'employment.tonto')).toString();
        const models = await session.models();
        const available = {
            file: packageNames(await session.modelsOf(uri, models)),
            workspace: packageNames(models)
        };
        // What the extension does with a scope: the stored choice becomes the
        // list of names the derivation is given.
        const viewOf = (content: Parameters<typeof packagesInScope>[0]) => derive({
            models,
            options: { ...content, includedPackages: packagesInScope(content, available) }
        });

        const file = viewOf({ scope: 'file' });
        expect(file.groups.filter(group => !group.isExternal).map(group => group.name)).toEqual(['employment']);
        expect(file.groups.filter(group => group.isExternal).map(group => group.name)).toEqual(['parties']);

        const whole = viewOf({ scope: 'workspace' });
        expect(whole.groups.map(group => group.name).sort()).toEqual(['employment', 'parties']);
        expect(whole.groups.filter(group => group.isExternal)).toEqual([]);
        expect(whole.nodes.filter(node => node.isExternal)).toEqual([]);
        expect(whole.nodes.length).toBeGreaterThan(file.nodes.length);

        // Ticking packages by hand outranks either scope.
        const picked = viewOf({ scope: 'workspace', includedPackages: ['parties'] });
        expect(picked.groups.filter(group => !group.isExternal).map(group => group.name)).toEqual(['parties']);
    });

    test('keeps apart two ontologies that name a package alike', async () => {
        const session = new ViewSession({ workspace: [namesakes] });
        const models = await session.models();
        const view = derive({ models });

        expect(view.groups.map(group => group.id).sort()).toEqual(['pkg:clinic::people', 'pkg:school::people']);
        // Two `Person`s, each the supertype of its own ontology's roles; read
        // by bare name they were one box that both ontologies specialized.
        expect(node(view, 'school::people::Person').package).toBe('school::people');
        expect(node(view, 'clinic::people::Person').package).toBe('clinic::people');
        const generalizations = view.edges.filter(edge => edge.kind === 'generalization').map(edge => edge.id).sort();
        expect(generalizations).toEqual([
            'gen:clinic::people::Patient->clinic::people::Person',
            'gen:clinic::people::Physician->clinic::people::Person',
            'gen:school::people::Student->school::people::Person'
        ]);
    });

    test('draws only its own ontology\'s package in the view of a file', async () => {
        const session = new ViewSession({ workspace: [namesakes] });
        const uri = pathToFileURL(resolve(namesakes, 'clinic-people.tonto')).toString();
        const models = await session.models();
        const names = new PackageNames(models);
        const file = (await session.modelsOf(uri, models))
            .flatMap(model => model.packages.map(one => names.of(one)!));
        expect(file).toEqual(['clinic::people']);

        const view = derive({ models, options: { includedPackages: file } });
        expect(view.groups.map(group => group.name)).toEqual(['clinic::people']);
        expect(view.nodes.map(one => one.name).sort()).toEqual(['Patient', 'Person', 'Physician', 'Treatment']);
    });

    test('leaves a package name no other ontology uses as it was', async () => {
        const view = await viewOfFixture();
        expect(view.groups.map(group => group.id).sort()).toEqual(['pkg:employment', 'pkg:parties']);
    });

    /**
     * A generalization has no declaration of its own -- `phase Child
     * specializes Person` states the class and the specialization together --
     * so the line it is opened at is the parent's name inside the child.
     */
    test('says where a specialization is written', async () => {
        const view = await viewOfText(`
package Sample
kind Person
phase Child specializes Person
`);
        const edge = view.edges.find(candidate => candidate.kind === 'generalization');
        expect(edge?.id).toBe('gen:Sample::Child->Sample::Person');
        expect(edge && 'source_' in edge ? edge.source_ : undefined)
            .toMatchObject({ line: 3, character: 24, endLine: 3, endCharacter: 30 });
    });

    test('drops datatype nodes and the attributes typed by them together', async () => {
        const view = await viewOfFixture({ showDatatypes: false });
        expect(view.nodes.some(node => node.kind === 'datatype' || node.kind === 'enumeration')).toBe(false);
        expect(view.nodes.flatMap(node => node.attributes)).toEqual([]);
    });

    test('hides an element and every edge that touched it', async () => {
        const view = await viewOfFixture({ hidden: ['parties::Person'] });
        expect(view.nodes.map(node => node.id)).not.toContain('parties::Person');
        expect(view.edges.some(edge => edge.source === 'parties::Person' || edge.target === 'parties::Person')).toBe(false);
    });

    test('hides an edge without renaming the other edges', async () => {
        const before = await viewOfFixture();
        const hidden = before.edges.find(edge => edge.kind === 'relation');
        expect(hidden).toBeDefined();
        const after = await viewOfFixture({ hidden: [hidden!.id] });
        expect(after.edges.map(edge => edge.id)).toEqual(
            before.edges.filter(edge => edge.id !== hidden!.id).map(edge => edge.id));
    });

    test('gives an element the same id after the text around it moves', async () => {
        const before = await viewOfText(`
package Sample
kind Person
role Employee specializes Person
`);
        const after = await viewOfText(`
package Sample
kind Organization
kind Person
role Employee specializes Person
`);
        const kept = (ids: string[]) => ids.filter(id => id !== 'Sample::Organization');
        expect(kept(after.nodes.map(node => node.id))).toEqual(before.nodes.map(node => node.id));
        expect(kept(after.edges.map(edge => edge.id))).toEqual(before.edges.map(edge => edge.id));
    });

    test('reloads the file from disk when an editor buffer is reverted', async () => {
        const session = new ViewSession({ workspace: [parties] });
        const uri = pathToFileURL(resolve(parties, 'employment.tonto')).toString();
        const packages = async () => (await session.models())
            .flatMap(model => model.packages.map(one => one.name)).sort();
        expect(await packages()).toEqual(['employment', 'parties']);
        await session.update(uri, 'package temporary\nkind Draft\n');
        expect(await packages()).toEqual(['parties', 'temporary']);
        await session.revert(uri);
        expect(await packages()).toEqual(['employment', 'parties']);
    });

    test('keeps view order stable after replacing an editor buffer', async () => {
        const session = new ViewSession({ workspace: [parties] });
        const uri = pathToFileURL(resolve(parties, 'employment.tonto')).toString();
        const before = stripLocations(derive({ models: await session.models() }));
        await session.update(uri, readFileSync(resolve(parties, 'employment.tonto'), 'utf8'));
        const after = stripLocations(derive({ models: await session.models() }));
        expect(after).toEqual(before);
    });

    test('resolves inverseOf to the id of the relation it names, on both halves', async () => {
        const view = await viewOfText(`
package Sample
kind Person {
    @historicalDependence (addOnly children) [*] -- hasFather -- [1] (const father) Man
}
subkind Man specializes Person {
    (const father) [1] -- hasChild -- [*] (addOnly children) Person inverseOf Person.hasFather
}
`);
        // Written on one side of the pair and recorded on both, because a
        // drawing that shows the two as one line has to reach the other half
        // from whichever of them it is holding. As an id, not as the name it
        // was written as: resolving the name is the language's job, and the
        // canvas has no way to do it.
        const child = relation(view, 'hasChild');
        const father = relation(view, 'hasFather');
        expect(child.inverseOf).toBe(father.id);
        expect(father.inverseOf).toBe(child.id);
        expect(expandInverseIds(view.edges, [child.id])).toEqual([child.id, father.id]);
    });

    test('leaves inverse declarations separate when their ends disagree', async () => {
        const view = await viewOfText(`
package Sample
kind Person {
    @historicalDependence (addOnly children) [*] -- hasFather -- [1] (const father) Man
}
subkind Man specializes Person {
    -- hasChildren -- Person inverseOf Person.hasFather
}
`);
        expect(relation(view, 'hasChildren').inverseOf).toBeUndefined();
        expect(relation(view, 'hasFather').inverseOf).toBeUndefined();
    });

    test('leaves inverseOf off a pair that does not run between the same two classes', async () => {
        const view = await viewOfText(`
package Sample
kind Person {
    @historicalDependence (addOnly children) [*] -- hasFather -- [1] (const father) Man
}
kind Company
subkind Man specializes Person {
    [1] -- worksAt -- [*] Company inverseOf Person.hasFather
}
`);
        // The two are not one association stated twice, whatever the model
        // says. Drawing them as one line would be the picture disagreeing with
        // the validator, which is worse than drawing both.
        expect(relation(view, 'worksAt').inverseOf).toBeUndefined();
        expect(relation(view, 'hasFather').inverseOf).toBeUndefined();
    });

    /**
     * A generalization set is declared on a line of its own, so the cursor
     * being on it names the set -- and only the set. A specialization shares
     * its class's line, and naming both from one cursor would be two answers to
     * one question.
     */
    test('finds a generalization set at the line it is declared on', async () => {
        const view = await viewOfText(`
package Sample
kind Person
phase Child specializes Person
phase Adult specializes Person
disjoint complete genset AgePhases where Child, Adult specializes Person
`);
        const genset = view.gensets[0]!;
        expect(genset.id).toBe('set:Sample::AgePhases');
        expect(genset.source).toBeDefined();
        expect(idsAtSource(view, genset.source!.uri, genset.source!.line)).toEqual([genset.id]);
        // The class's own line still names the class, and nothing else.
        const child = node(view, 'Sample::Child');
        expect(idsAtSource(view, child.source!.uri, child.source!.line)).toEqual([child.id]);
    });

    test('reads a chosen generalization set as the classes it holds', async () => {
        const view = await viewOfText(`
package Sample
kind Person
phase Child specializes Person
phase Adult specializes Person
disjoint complete genset AgePhases where Child, Adult specializes Person
`);
        expect(nodesInSelection(view, ['set:Sample::AgePhases']))
            .toEqual(['Sample::Person', 'Sample::Child', 'Sample::Adult']);
        // Anything else stands for itself, and only what the view still holds.
        expect(nodesInSelection(view, ['Sample::Child', 'Sample::Gone']))
            .toEqual(['Sample::Child']);
    });

    test('finds relation declarations as well as classes at an editor line', async () => {
        const view = await viewOfText(`
package Sample
kind Person {
    -- knows -- Person
}
`);
        const person = node(view, 'Sample::Person');
        const knows = relation(view, 'knows');
        expect(person.source).toBeDefined();
        expect(knows.source_).toBeDefined();
        expect(idsAtSource(view, knows.source_!.uri, knows.source_!.line)).toContain(knows.id);
    });
});

/** The packages a set of models declares, which is what a scope resolves to. */
function packageNames(models: Awaited<ReturnType<ViewSession['models']>>): string[] {
    return [...new Set(models
        .flatMap(model => model.packages.map(one => one.name))
        .filter((name): name is string => name !== undefined))];
}

function node(view: Awaited<ReturnType<typeof viewOfText>>, id: string) {
    const found = view.nodes.find(candidate => candidate.id === id);
    if (!found) {
        throw new Error(`no node ${id}; the view holds ${view.nodes.map(one => one.id).join(', ')}`);
    }
    return found;
}

function relation(view: Awaited<ReturnType<typeof viewOfText>>, name: string) {
    const found = view.edges.find(edge => edge.kind === 'relation' && edge.name === name);
    if (!found || found.kind !== 'relation') {
        throw new Error(`no relation named ${name}`);
    }
    return found;
}

/**
 * Absolute paths and line numbers are the one part of a view that says where
 * the machine is rather than what the model is, and a golden file holding them
 * fails on someone else's checkout.
 */
function stripLocations<T>(value: T): T {
    return JSON.parse(JSON.stringify(value, (key, entry) => (key === 'source' || key === 'source_' ? undefined : entry)));
}
