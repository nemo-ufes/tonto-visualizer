import type { FromPanel, ToPanel } from './protocol.js';

/**
 * Asks a panel to draw an SVG as pixels, since only a browser can.
 *
 * Twice the size, because a diagram exported to be looked at is read on a
 * screen that is usually denser than the one it was drawn on, and a class
 * name at one pixel per point is soft on every one of them.
 */
export class Rasters {
    /** Rasterising is a round trip to the panel, so each one is answered by id. */
    private last = 0;
    private readonly waiting = new Map<number, {
        resolve: (bytes: Uint8Array) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
    }>();

    constructor(private readonly post: (message: ToPanel) => void) {}

    request(svg: string): Promise<Uint8Array> {
        const id = ++this.last;
        return new Promise<Uint8Array>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.waiting.delete(id);
                reject(new Error('the panel did not answer in time'));
            }, 20000);
            this.waiting.set(id, { resolve, reject, timer });
            this.post({ type: 'rasterise', id, svg, scale: 2 });
        });
    }

    answer(message: Extract<FromPanel, { type: 'raster' }>): void {
        const waiting = this.waiting.get(message.id);
        if (waiting) {
            this.waiting.delete(message.id);
            clearTimeout(waiting.timer);
            if (message.data) {
                waiting.resolve(Buffer.from(message.data, 'base64'));
            } else {
                waiting.reject(new Error(message.error ?? 'the panel could not draw it'));
            }
        }
    }
}
