import { describe, expect, test } from 'vitest';
import { defaultContentOptions, defaultDisplayOptions, defaultLayoutOptions } from '../src/options.js';
import { readViewFile } from '../src/viewfile.js';

describe('view file options', () => {
    test('replaces malformed persisted option fields with defaults', () => {
        const view = readViewFile({
            content: {
                scope: 'everything',
                showExternalReferences: 'yes',
                showDatatypes: 0,
                showGensets: null,
                derivedMaterialMode: 'invalid',
                includedPackages: ['Package', 1],
                hidden: 'Sample::Person'
            },
            display: {
                routing: 'wavy',
                fontFamily: 'comic-sans',
                fontSize: 42,
                showAttributes: 'false',
                showLegend: 1
            },
            layout: {
                // Written by older versions; no longer part of the options.
                algorithm: 'unknown',
                direction: 'UP',
                associationDistance: 'wide',
                nodeSpacing: -1,
                rankSpacing: '100',
                groupByPackage: 'true'
            }
        });

        expect(view.content).toEqual(defaultContentOptions);
        expect(view.display).toEqual(defaultDisplayOptions);
        expect(view.layout).toEqual(defaultLayoutOptions);
    });

    test('retains valid optional arrays and explicit false values', () => {
        const view = readViewFile({
            content: {
                scope: 'workspace',
                showExternalReferences: false,
                showDatatypes: false,
                showGensets: false,
                derivedMaterialMode: 'relators',
                includedPackages: [],
                hidden: ['Sample::Person', 'works-for']
            },
            display: {
                taxonomyOnly: true, showLegend: true, transparentBackground: true, routing: 'orthogonal',
                fontFamily: 'monospace', fontSize: 'large'
            },
            layout: {
                // Legacy engine choices are ignored in favour of taxonomy layout.
                algorithm: 'stress', direction: 'RIGHT', nodeSpacing: 0,
                associationDistance: 140, rankSpacing: 120, groupByPackage: false
            },
            constraints: {
                pinned: ['Sample::Person'],
                alignments: [{ axis: 'x', nodes: ['Sample::Person', 'Sample::Employee'] }],
                distributions: [{
                    axis: 'y', nodes: ['Sample::Person', 'Sample::Employee', 'Sample::Manager']
                }]
            }
        });

        expect(view.content).toEqual({
            scope: 'workspace',
            showExternalReferences: false,
            showDatatypes: false,
            showGensets: false,
            derivedMaterialMode: 'relators',
            includedPackages: [],
            hidden: ['Sample::Person', 'works-for']
        });
        expect(view.display).toEqual({
            ...defaultDisplayOptions,
            taxonomyOnly: true,
            showLegend: true,
            transparentBackground: true,
            routing: 'orthogonal',
            fontFamily: 'monospace',
            fontSize: 'large'
        });
        expect(view.layout).toEqual({
            direction: 'RIGHT', associationDistance: 140, nodeSpacing: 0,
            rankSpacing: 120, groupByPackage: false
        });
        expect(view).not.toHaveProperty('constraints');
    });

    test('migrates the previous hide-relator setting', () => {
        expect(readViewFile({ content: { hideDerivedRelators: true } }).content.derivedMaterialMode)
            .toBe('relations');
        expect(readViewFile({ content: { hideDerivedRelators: false } }).content.derivedMaterialMode)
            .toBe('both');
    });

    test('retains the expanded diagram typeface choices', () => {
        for (const fontFamily of ['condensed', 'humanist', 'geometric', 'book'] as const) {
            expect(readViewFile({ display: { fontFamily } }).display.fontFamily).toBe(fontFamily);
        }
    });

    test('reads a partonomy-only view, and never one that is also taxonomy-only', () => {
        expect(readViewFile({ display: { partonomyOnly: true } }).display)
            .toEqual({ ...defaultDisplayOptions, partonomyOnly: true });
        expect(readViewFile({ display: { taxonomyOnly: true, partonomyOnly: true } }).display)
            .toEqual({ ...defaultDisplayOptions, taxonomyOnly: true });
    });

    test('retains curved association routing', () => {
        expect(readViewFile({ display: { routing: 'curved' } }).display.routing).toBe('curved');
    });

    test('keeps which diagram a view draws, and says nothing when the file does not', () => {
        expect(readViewFile({ diagram: 'classes' }).diagram).toBe('classes');
        expect(readViewFile({ diagram: 'packages' }).diagram).toBe('packages');
        // Absent or unknown, the view's name decides, as it did before.
        expect(readViewFile({}).diagram).toBeUndefined();
        expect(readViewFile({ diagram: 'sequence' }).diagram).toBeUndefined();
    });

    test('bounds persisted association distance to the toolbar range', () => {
        expect(readViewFile({ layout: { associationDistance: 500 } }).layout.associationDistance).toBe(180);
        expect(readViewFile({ layout: { associationDistance: 20 } }).layout.associationDistance).toBe(60);
    });
});
