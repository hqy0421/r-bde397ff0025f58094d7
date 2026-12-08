import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBoard } from '../public/model/board.js';
import { planRecut, pathDataFor } from '../public/analysis/recut.js';
import { buildRecutArtifact } from '../public/output/recut-artifact.js';

function makeBoard(title, rows, pitchMm = 2) {
  return readBoard({ format: 'stencilgap/1', title, pitchMm, rows });
}

// 5×5 底稿，中心一格开口，外圈固定纸边。
const baseRows = [
  '.....',
  '.ooo.',
  '.o.o.',
  '.ooo.',
  '.....'
];

test('extending an old hole produces open paths and never repeats old cut lines', () => {
  // 7×7 稿：旧孔为 2×1 横孔，新稿把它向右延伸成 4×1；两侧相接处不下刀，整体是一条开放 U 形链。
  const baseline = makeBoard('底', [
    '.......',
    '.......',
    '..oo...',
    '.......',
    '.......',
    '.......',
    '.......'
  ]);
  const next = makeBoard('新', [
    '.......',
    '.......',
    '..oooo.',
    '.......',
    '.......',
    '.......',
    '.......'
  ]);
  const plan = planRecut(baseline, next);
  assert.equal(plan.addedCount, 2);
  assert.equal(plan.canRecut, true);
  assert.equal(plan.islands.length, 0);
  // 与旧孔相接的新增边全部是开放路径，且没有闭合环（新开口只是旧孔的延伸）。
  assert.ok(plan.openPaths.length >= 1);
  assert.equal(plan.rings.length, 0);
  for (const path of plan.openPaths) assert.equal(path.closed, false);

  // 几何校验：补切边必须分间隔最终开口与最终纸张，且没有一条边落在旧孔边界上。
  const oldOpen = baseline.rows.join('');
  const newOpen = next.rows.join('');
  const width = baseline.width;
  const segmentEdges = new Set();
  for (const path of plan.paths) {
    for (let i = 0; i < path.points.length - 1; i++) {
      const a = path.points[i];
      const b = path.points[i + 1];
      segmentEdges.add(a.x + ',' + a.y + '->' + b.x + ',' + b.y);
    }
  }
  assert.ok(segmentEdges.size >= 4);
  for (const segment of segmentEdges) {
    const [from, to] = segment.split('->');
    const [ax, ay] = from.split(',').map(Number);
    const [bx, by] = to.split(',').map(Number);
    assert.notEqual(ax === bx, ay === by);
    // 取该单位边两侧的格子。
    let cells;
    if (ax === bx) {
      const x = ax - 1;
      cells = [[x, Math.min(ay, by)], [x + 1, Math.min(ay, by)]];
    } else {
      const y = ay - 1;
      cells = [[Math.min(ax, bx), y], [Math.min(ax, bx), y + 1]];
    }
    const states = cells.map(([x, y]) => ({
      old: oldOpen[y * width + x] === 'o',
      next: newOpen[y * width + x] === 'o'
    }));
    // 一边是最终开口、一边是最终纸张。
    assert.notEqual(states[0].next, states[1].next);
    // 不重复旧刀线：旧稿里不允许两边一孔一纸（那正是已经走过的旧轮廓）。
    assert.ok(!(states[0].old !== states[1].old));
  }
});

test('a detached new aperture traces a closed ring and stays releasable', () => {
  // 7×7 稿：旧孔在中心竖条，新孔在左上角独立位置，与旧孔四邻不接。
  const bigBase = [
    '.......',
    '.......',
    '...o...',
    '...o...',
    '.......',
    '.......',
    '.......'
  ];
  const bigNext = bigBase.map((row, y) =>
    y === 1 ? row.slice(0, 1) + 'o' + row.slice(2) : row);
  const plan = planRecut(makeBoard('底', bigBase), makeBoard('新', bigNext));
  assert.equal(plan.addedCount, 1);
  assert.equal(plan.rings.length, 1);
  assert.equal(plan.openPaths.length, 0);
  const ring = plan.rings[0];
  assert.deepEqual(ring.points[0], ring.points[ring.points.length - 1]);
  assert.equal(plan.canRecut, true);
  assert.match(pathDataFor(plan.rings), /Z$/);
});

test('restoring paper or a bridge inside an old hole marks conflict cells and rejects', () => {
  const baseline = makeBoard('底', baseRows);
  // 行 1 为 .ooo.，把列 1 的旧孔改成纸或桥。
  const filled = baseRows.map((row, y) => y === 1 ? row[0] + '.' + row.slice(2) : row);
  const bridged = baseRows.map((row, y) => y === 1 ? row[0] + 'b' + row.slice(2) : row);
  assert.equal(filled[1][1], '.');
  assert.equal(bridged[1][1], 'b');
  for (const rows of [filled, bridged]) {
    let captured;
    assert.throws(() => planRecut(baseline, makeBoard('新', rows)), error => {
      captured = error;
      return /旧孔/.test(error.message);
    });
    assert.deepEqual(captured.conflicts, [{ x: 1, y: 1 }]);
    assert.throws(() => buildRecutArtifact(baseline, makeBoard('新', rows)), /拒绝/);
  }
});

test('a cut that strands paper pauses release and locates the new island', () => {
  // 旧孔是一个横条，补切把横条两端延伸到接近侧边，围住中间一根只靠上下连接的纸柱；
  // 再补一刀切断纸柱与外框的连接，形成新掉片。
  const base = [
    '.........',
    '.........',
    '...ooo...',
    '.........',
    '.........',
    '.........',
    '.........',
    '.........',
    '.........'
  ];
  const next = [
    '.........',
    '.........',
    '.ooooooo.',
    '.ooo.ooo.',
    '.ooooooo.',
    '.........',
    '.........',
    '.........',
    '.........'
  ];
  const plan = planRecut(makeBoard('底', base), makeBoard('新', next));
  assert.equal(plan.islands.length, 1);
  assert.equal(plan.newIslands.length, 1);
  assert.deepEqual(plan.newIslands[0].cells, [3 * 9 + 4]);
  assert.equal(plan.canRecut, false);
  assert.throws(() => buildRecutArtifact(makeBoard('底', base), makeBoard('新', next)), /暂停发放/);
});

test('pre-existing islands are reported but not mistaken for newly dropped pieces', () => {
  // 底稿本身就有一块被开口围死的悬空纸（四边均不连外框）。
  const baseline = makeBoard('底', [
    '.......',
    '.......',
    '..ooo..',
    '..o.o..',
    '..ooo..',
    '.......',
    '.......'
  ]);
  const plan = planRecut(baseline, baseline);
  assert.equal(plan.addedCount, 0);
  assert.equal(plan.canRecut, false);
  assert.equal(plan.islands.length, 1);
  assert.deepEqual(plan.islands[0].cells, [3 * 7 + 3]);
  assert.equal(plan.newIslands.length, 0);
  assert.throws(() => buildRecutArtifact(baseline, baseline), /无需补切/);
});

test('grid and pitch mismatches are refused and the SVG carries only new geometry', () => {
  const baseline = makeBoard('底', baseRows);
  const resized = makeBoard('新', [
    '......',
    '......',
    '......',
    '......',
    '......',
    '......'
  ]);
  assert.throws(() => planRecut(baseline, resized), /格数不一致/);
  const repitched = makeBoard('新', baseRows, 3);
  assert.throws(() => planRecut(baseline, repitched), /格距不一致/);

  // 7×7 稿上把 2×1 旧孔向右延伸两格，全程不碰外圈。
  const seven = [
    '.......',
    '.......',
    '..oo...',
    '.......',
    '.......',
    '.......',
    '.......'
  ];
  const sevenNext = [
    '.......',
    '.......',
    '..oooo.',
    '.......',
    '.......',
    '.......',
    '.......'
  ];
  const svg = buildRecutArtifact(makeBoard('底', seven), makeBoard('新', sevenNext));
  assert.match(svg, /width="14mm" height="14mm" viewBox="0 0 7 7"/);
  assert.match(svg, /id="recut-open-joints"/);
  assert.doesNotMatch(svg, /id="openings"|id="recut-openings"/);
  // 开放路径不写 Z。
  const openPath = svg.match(/id="recut-open-joints"[^>]+ d="([^"]+)"/)[1];
  assert.doesNotMatch(openPath, /Z/);
});

test('two separate extensions trace two open chains without any old boundary edge', () => {
  // 旧孔是两个互不相邻的单格，各自向外延伸一格 → 两条独立开放链。
  const baseline = makeBoard('底', [
    '.........',
    '.........',
    '..o...o..',
    '.........',
    '.........',
    '.........',
    '.........',
    '.........',
    '.........'
  ]);
  const next = makeBoard('新', [
    '.........',
    '.........',
    '..oo..oo.',
    '.........',
    '.........',
    '.........',
    '.........',
    '.........',
    '.........'
  ]);
  const plan = planRecut(baseline, next);
  assert.equal(plan.addedCount, 2);
  assert.equal(plan.openPaths.length, 2);
  assert.equal(plan.rings.length, 0);

  // 计算旧孔的全部边界边，断言补切刀线与其零交集。
  const width = baseline.width;
  const oldEdges = new Set();
  const oldOpen = baseline.rows.join('');
  for (let i = 0; i < oldOpen.length; i++) {
    if (oldOpen[i] !== 'o') continue;
    const x = i % width;
    const y = Math.floor(i / width);
    const n = [[x, y, 0, x, y - 1], [x + 1, y, 1, x + 1, y],
      [x, y + 1, 2, x, y + 1], [x, y + 1, 3, x, y]];
    for (const [ex, ey, dir] of n) oldEdges.add(ex + ',' + ey + ',' + dir);
  }
  const recutEdgeKeys = new Set();
  for (const path of plan.paths) {
    for (let i = 0; i < path.points.length - 1; i++) {
      const a = path.points[i];
      const b = path.points[i + 1];
      if (a.y === b.y) {
        recutEdgeKeys.add(Math.min(a.x, b.x) + ',' + a.y + ',0');
      } else {
        recutEdgeKeys.add(a.x + ',' + Math.min(a.y, b.y) + ',1');
      }
    }
  }
  for (const key of recutEdgeKeys) assert.ok(!oldEdges.has(key), '补切刀线重复了旧刀线: ' + key);
});

test('an added cell bridging two old holes leaves an open path with no closed ring', () => {
  // 两个旧孔隔一格，新稿把中间格也切开，使三个孔连成一片；新格的两侧都接旧孔，不下刀。
  const baseline = makeBoard('底', [
    '.......',
    '.......',
    '.o.o...',
    '.......',
    '.......',
    '.......',
    '.......'
  ]);
  const next = makeBoard('新', [
    '.......',
    '.......',
    '.ooo...',
    '.......',
    '.......',
    '.......',
    '.......'
  ]);
  const plan = planRecut(baseline, next);
  assert.equal(plan.addedCount, 1);
  // 新格上下是纸（产生刀线），左右是旧孔（不产生刀线），整体是开放链而非闭合环。
  assert.equal(plan.rings.length, 0);
  assert.ok(plan.openPaths.length >= 1);
  assert.equal(plan.canRecut, true);
});
