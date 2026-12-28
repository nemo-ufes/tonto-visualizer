/**
 * The frame round a state: its name, how it came out, and what was found.
 *
 * The fills in a state diagram are natures, so a verdict is not a fill. It is
 * a sign and a word in the title, with the outline in its colour: one glance
 * at a page of states finds the one that fails, and a page printed in grey
 * still says which it is.
 */

import type { StateVerdict, ViewGroup } from 'tonto-view';
import type { Rect } from './geometry.js';
import type { FontMetrics } from './measure.js';
import { textWidth } from './measure.js';
import type { Theme } from './theme.js';

const PADDING = 18;
const TITLE = 26;
const FINDING = 18;
const ICON = 7;
/** Room for a few words of what was found, on the frame of a lone individual. */
const WIDTH_WITH_FINDINGS = 340;

/** What each verdict is called, and the sign drawn beside it, about the origin. */
export const VERDICTS: Record<StateVerdict, { label: string; color: string; sign: string }> = {
    satisfies: { label: 'satisfies', color: '#2e7d32', sign: 'M -3.4 0.2 L -1 2.8 L 3.6 -2.6' },
    fails: { label: 'fails', color: '#c62828', sign: 'M -2.8 -2.8 L 2.8 2.8 M 2.8 -2.8 L -2.8 2.8' },
    'violates-as-expected': { label: 'violates as expected', color: '#b26a00', sign: 'M -3.6 3.6 L 3.6 -3.6' },
    counterexample: { label: 'counterexample', color: '#b26a00', sign: 'M -3.6 3.6 L 3.6 -3.6' },
    unchecked: { label: 'not checked', color: '#757575', sign: 'M -3 0 H -2.6 M 0 0 H 0.2 M 2.8 0 H 3' }
};

const verdictOf = (state: ViewGroup) => VERDICTS[state.verdict ?? 'unchecked'];

/** How far the first individual is below the top of its frame, less the padding. */
export function stateHeader(state: ViewGroup, font: FontMetrics): number {
    return Math.round((TITLE + (state.findings?.length ? FINDING : 0)) * font.scale);
}

/** The frame round what is at `content`, wide enough for its title. */
export function stateFrame(state: ViewGroup, content: Rect, font: FontMetrics): Rect {
    const header = stateHeader(state, font);
    const title = PADDING + ICON * 2 + textWidth(state.name, font.name, true, font.kind)
        + textWidth(verdictOf(state).label, font.name, false, font.kind) + PADDING * 2;
    const width = Math.max(
        content.width + PADDING * 2, title, state.findings?.length ? WIDTH_WITH_FINDINGS * font.scale : 0);
    return {
        x: content.x - PADDING,
        y: content.y - PADDING - header,
        width: Math.round(width),
        height: content.height + PADDING * 2 + header
    };
}

/**
 * A finding on one line. Cut here, and whole on hover: a message is a sentence
 * about names of any length, and wrapped it would push the individuals down
 * the page whenever its wording changed.
 */
function onOneLine(text: string, width: number, font: FontMetrics): string {
    const fits = (candidate: string) => textWidth(candidate, font.attribute, false, font.kind) <= width;
    const line = text.replace(/\s+/g, ' ');
    if (fits(line)) {
        return line;
    }
    let end = line.length;
    while (end > 0 && !fits(`${line.slice(0, end).trimEnd()}…`)) {
        end -= 1;
    }
    return `${line.slice(0, end).trimEnd()}…`;
}

export function drawStateFrame(state: ViewGroup, rect: Rect, font: FontMetrics, theme: Theme): string {
    const { label, color, sign } = verdictOf(state);
    const findings = state.findings ?? [];
    const row = TITLE * font.scale;
    const icon = { x: rect.x + PADDING - 2, y: rect.y + row / 2 + 2 };
    const start = icon.x + ICON + 7;
    const baseline = icon.y + font.name * 0.35;
    const more = findings.length > 1 ? ` (+${findings.length - 1})` : '';
    const room = rect.width - PADDING - 10 - textWidth(more, font.attribute, false, font.kind);
    const caption = findings.length === 0 ? '' : `<text class="tv-finding" x="${icon.x - ICON}" y="${rect.y + row + font.attribute}">`
        + `${escape(onOneLine(findings[0]!, room, font))}${more}</text>`;
    const hover = [state.documentation ?? '', ...findings].filter(Boolean).join('\n\n');
    // Ink and not the frame's colour for the words, which have to be read on
    // whatever the theme's paper is.
    return `<g class="tv-group tv-state" data-group="${escape(state.id)}" data-state="${escape(state.id)}" data-verdict="${state.verdict ?? 'unchecked'}">`
        + (hover ? `<title>${escape(hover)}</title>` : '')
        + `<rect class="tv-state-title" x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${stateHeader(state, font)}" rx="4" fill="${theme.background}"/>`
        + `<rect class="tv-state-frame" x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="4" style="stroke: ${color}"/>`
        + `<circle cx="${icon.x}" cy="${icon.y}" r="${ICON}" fill="${color}"/>`
        + `<path class="tv-sign" d="${sign}" transform="translate(${icon.x} ${icon.y})"/>`
        + `<text class="tv-state-name" x="${start}" y="${baseline}">${escape(state.name)}`
        + `<tspan class="tv-verdict" dx="8">${label}</tspan></text>${caption}</g>`;
}

/** The rules only a state diagram has marks for. */
export function stateStyles(theme: Theme, font: FontMetrics): string {
    return `.tv-state .tv-state-title { stroke: none; pointer-events: all; }
.tv-state .tv-state-frame { fill: none; stroke-width: 1.6; stroke-dasharray: none; }
.tv-state[data-verdict="unchecked"] .tv-state-frame { stroke-dasharray: 6 4; }
.tv-state .tv-sign { fill: none; stroke: #ffffff; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.tv-state .tv-state-name { font-weight: 600; font-size: ${font.name}px; fill: ${theme.text}; }
.tv-state .tv-verdict { font-weight: 400; fill: ${theme.muted}; }
.tv-state .tv-finding { font-size: ${font.attribute}px; fill: ${theme.text}; }
.tv-note rect { fill: none; stroke: none; }
.tv-note .tv-name { font-weight: 400; font-style: italic; fill: ${theme.muted}; }
.tv-error > rect { stroke: ${VERDICTS.fails.color}; stroke-width: 2; }
.tv-expected > rect { stroke: ${VERDICTS['violates-as-expected'].color}; stroke-width: 2; }
/* Gone, but part of the state: nothing about it is faint. */
.tv-former > rect { stroke-dasharray: 6 4; }
.tv-removed { opacity: 0.55; }
.tv-removed > rect, .tv-removed > path { stroke-dasharray: 3 3; }
.tv-edge.tv-added > path:not(.tv-arrow) { stroke: ${ADDED}; stroke-width: 2.4; }
.tv-badge circle { stroke: #ffffff; stroke-width: 1; }
.tv-badge path { fill: none; stroke: #ffffff; stroke-width: 1.8; stroke-linecap: round; }
.tv-badge-error circle { fill: ${VERDICTS.fails.color}; }
.tv-badge-expected circle { fill: ${VERDICTS['violates-as-expected'].color}; }
.tv-badge-added circle { fill: ${ADDED}; }
.tv-badge-removed circle { fill: #757575; }
.tv-node.tv-selected > rect { stroke: ${theme.accent}; stroke-width: 2.5; }
`;
}

/** Not the green of a state that satisfies: adding something is no verdict. */
const ADDED = '#1565c0';

function escape(text: string): string {
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}
