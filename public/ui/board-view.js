import { contours, pathData } from '../output/contours.js';
import { pathsFor } from '../output/artifacts.js';
import { pathDataFor } from '../analysis/recut.js';
import { hasCell } from '../model/board.js';

export function clientCell(svg, board, clientX, clientY) {
  const transform = svg.getScreenCTM();
  if (!transform) return null;
  const pos = new DOMPoint(clientX, clientY).matrixTransform(transform.inverse());
  const x = Math.floor(pos.x);
  const y = Math.floor(pos.y);
  return hasCell(board, x, y) ? { x, y } : null;
}

export class BoardView {
  #svg;
  #parts;
  #board;
  #paths;

  constructor(svg) {
    this.#svg = svg;
    this.#parts = {};
    for (const name of [
      'sheet', 'rim', 'ink', 'gap', 'detached', 'gridLayer', 'focusRegion', 'cursorCell',
      'recutLayer', 'recutAdded', 'recutStroke', 'recutConflict', 'recutIsland'
    ]) {
      this.#parts[name] = svg.querySelector('#' + name);
    }
  }

  draw(board, report, view, selection, cursor, recut = null) {
    const { width, height } = board;
    const {
      sheet, rim, ink, gap, detached, gridLayer, focusRegion, cursorCell,
      recutLayer, recutAdded, recutStroke, recutConflict, recutIsland
    } = this.#parts;
    if (this.#board !== board) {
      this.#board = board;
      this.#paths = pathsFor(board, report);
      this.#svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      this.#svg.style.aspectRatio = width + ' / ' + height;
      this.#svg.style.maxWidth = (68 * width / height) + 'vh';
      for (const rect of [sheet, gridLayer]) {
        rect.setAttribute('width', width);
        rect.setAttribute('height', height);
      }
      rim.setAttribute('d', 'M0 0H' + width + 'V' + height + 'H0Z M1 1H' + (width - 1) + 'V' + (height - 1) + 'H1Z');
      ink.setAttribute('d', this.#paths.opening);
    }
    gap.setAttribute('d', view === 'cut' ? '' : this.#paths.gaps);
    detached.setAttribute('d', view === 'design' ? '' : this.#paths.islands);
    rim.setAttribute('visibility', view === 'proof' ? 'hidden' : 'visible');

    let outline = '';
    if (selection) {
      const mask = new Uint8Array(width * height);
      for (const index of selection.cells) mask[index] = 1;
      outline = pathData(contours(mask, width, height));
    }
    focusRegion.setAttribute('d', outline);
    cursorCell.setAttribute('visibility', cursor ? 'visible' : 'hidden');
    if (cursor) {
      cursorCell.setAttribute('x', cursor.x);
      cursorCell.setAttribute('y', cursor.y);
    }

    // 补切叠加层：蓝色填充=本次新开口，深色描边=补切刀线，红叉=冲突格，紫框=新掉片。
    const active = Boolean(recut && recutLayer);
    recutLayer?.setAttribute('visibility', active ? 'visible' : 'hidden');
    if (active) {
      const addedMask = recut.plan ? recut.plan.added : new Uint8Array(width * height);
      recutAdded.setAttribute('d', pathData(contours(addedMask, width, height)));
      recutStroke.setAttribute('d', recut.plan ? pathDataFor(recut.plan.paths) : '');
      const conflictMask = new Uint8Array(width * height);
      for (const cell of recut.conflicts ?? []) conflictMask[cell.y * width + cell.x] = 1;
      recutConflict.setAttribute('d', pathData(contours(conflictMask, width, height)));
      const islandMask = new Uint8Array(width * height);
      for (const region of recut.plan?.newIslands ?? []) {
        for (const index of region.cells) islandMask[index] = 1;
      }
      recutIsland.setAttribute('d', pathData(contours(islandMask, width, height)));
    }
  }
}
