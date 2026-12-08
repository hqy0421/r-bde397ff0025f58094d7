import { INK } from '../model/board.js';
import { collectRegions } from './inspection.js';

// 补切：在已经走过一次旧刀线的实物底稿上追加开口。
// 旧孔（底稿的 o 格）里的纸已经不存在，新稿若想在那里恢复纸或搭桥，属于冲突格，必须拒绝。
// 补切刀线只走「最终开口 ↔ 最终纸张」且与本次新开口格相接的边；
// 新开口与旧孔相接的一侧没有纸可分，不产生刀线，因此该处的刀线是开放路径，也不会重复旧刀线。

function openingMask(board) {
  const raw = board.rows.join('');
  const mask = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) mask[i] = raw[i] === INK ? 1 : 0;
  return mask;
}

// 补切边的两个有向半边。方向约定与 output/contours.js 一致：
// 0=向右（上边）、1=向下（右边）、2=向左（下边）、3=向上（左边）。
function directedForms(edge, width) {
  const { x, y, dir } = edge;
  const vertexKey = (px, py) => py * (width + 1) + px;
  if (dir === 0) {
    return [
      { x, y, dir: 0, start: vertexKey(x, y), end: vertexKey(x + 1, y) },
      { x: x + 1, y, dir: 2, start: vertexKey(x + 1, y), end: vertexKey(x, y) }
    ];
  }
  if (dir === 1) {
    return [
      { x: x + 1, y, dir: 1, start: vertexKey(x + 1, y), end: vertexKey(x + 1, y + 1) },
      { x: x + 1, y: y + 1, dir: 3, start: vertexKey(x + 1, y + 1), end: vertexKey(x + 1, y) }
    ];
  }
  if (dir === 2) {
    return [
      { x: x + 1, y: y + 1, dir: 2, start: vertexKey(x + 1, y + 1), end: vertexKey(x, y + 1) },
      { x, y: y + 1, dir: 0, start: vertexKey(x, y + 1), end: vertexKey(x + 1, y + 1) }
    ];
  }
  return [
    { x, y: y + 1, dir: 3, start: vertexKey(x, y + 1), end: vertexKey(x, y) },
    { x, y, dir: 1, start: vertexKey(x, y), end: vertexKey(x, y + 1) }
  ];
}

// 无向补切边：格 (x,y) 的 dir 侧（0 上 1 右 2 下 3 左）。
function recutEdges(next, added) {
  const { width, height } = next;
  const nextOpen = openingMask(next);
  const edgeKey = (x, y, dir) => (y * (width + 1) + x) * 4 + dir;
  const edges = new Map();

  for (let index = 0; index < added.length; index++) {
    if (!added[index]) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    // 仅当邻格在最终稿中仍是纸张时才需要下刀；邻格是旧孔时 nextOpen=1，自然跳过，不重复旧刀线。
    if (y > 0 && !nextOpen[index - width]) edges.set(edgeKey(x, y, 0), { x, y, dir: 0 });
    if (x < width - 1 && !nextOpen[index + 1]) edges.set(edgeKey(x + 1, y, 1), { x, y, dir: 1 });
    if (y < height - 1 && !nextOpen[index + width]) edges.set(edgeKey(x, y + 1, 2), { x, y, dir: 2 });
    if (x > 0 && !nextOpen[index - 1]) edges.set(edgeKey(x, y, 3), { x, y, dir: 3 });
  }

  // 防御性校验：每条补切边都必须分间隔最终开口与最终纸张。
  // 边从新开口格长出、且仅在邻格仍是纸张时入表，正常情况下该条件恒成立。
  return [...edges.values()].filter(edge => {
    const { x, y, dir } = edge;
    let ax; let ay; let bx; let by;
    if (dir === 0) { ax = x; ay = y - 1; bx = x; by = y; }
    else if (dir === 1) { ax = x + 1; ay = y; bx = x; by = y; }
    else if (dir === 2) { ax = x; ay = y + 1; bx = x; by = y; }
    else { ax = x - 1; ay = y; bx = x; by = y; }
    return nextOpen[ay * width + ax] !== nextOpen[by * width + bx];
  });
}

// 用有向半边 + 右转优先（与 contours.js 相同的接续表）把补切边追成开放链或闭合环。
// 一度顶点是开放链的端点；对角接触的四度顶点因此被拆成两条互不串接的路径。
function tracePaths(undirected, width) {
  const outgoing = new Map();
  const directed = [];
  for (const edge of undirected) {
    for (const half of directedForms(edge, width)) {
      directed.push(half);
      if (!outgoing.has(half.start)) outgoing.set(half.start, new Map());
      outgoing.get(half.start).set(half.dir, half);
    }
  }

  const vertexPoint = vertex => ({ x: vertex % (width + 1), y: Math.floor(vertex / (width + 1)) });
  const degree = vertex => outgoing.get(vertex)?.size ?? 0;
  const nextHalf = half => {
    const candidates = outgoing.get(half.end);
    return [1, 0, 3, 2].map(turn => candidates.get((half.dir + turn) % 4)).find(Boolean);
  };
  // 每条无向边的两个半边互为反向，用于让闭合环只从一个方向起追一次。
  const reverseAt = new Map();
  for (const half of directed) {
    reverseAt.set(half, outgoing.get(half.end)?.get((half.dir + 2) % 4));
  }
  // 去掉共线的中间顶点：半边方向与上一条相同则不产生拐点。
  const simplify = path => path.flatMap((half, i) =>
    i > 0 && half.dir === path[i - 1].dir ? [] : [vertexPoint(half.start)]);

  const paths = [];
  const used = new Set();

  // 开放链：从一度顶点出发，走到另一端的一度顶点（候选半边耗尽）为止。
  for (const half of directed) {
    if (used.has(half) || degree(half.start) !== 1) continue;
    const path = [];
    let current = half;
    while (current && !used.has(current)) {
      used.add(current);
      path.push(current);
      const successor = nextHalf(current);
      if (!successor || used.has(successor)) break;
      current = successor;
    }
    paths.push({ closed: false, points: simplify(path) });
  }

  // 闭合环：每对反向半边只从其中一个起追，沿右转优先回到起点。
  for (const first of directed) {
    if (used.has(first) || used.has(reverseAt.get(first))) continue;
    const path = [];
    let current = first;
    do {
      used.add(current);
      path.push(current);
      current = nextHalf(current);
    } while (current && current !== first);
    const points = simplify(path);
    points.push(points[0]);
    paths.push({ closed: true, points });
  }
  return paths;
}

export function pathDataFor(paths) {
  return paths.map(path => {
    const head = path.points.map(({ x, y }, index) =>
      (index === 0 ? 'M' : 'L') + x + ' ' + y).join(' ');
    return path.closed ? head + ' Z' : head;
  }).join(' ');
}

// 对比实物底稿与新稿，给出补切方案。硬约束不满足时抛出带中文说明的错误，冲突格挂在 error.conflicts。
export function planRecut(baseline, next) {
  if (baseline.width !== next.width || baseline.height !== next.height) {
    throw new Error('新稿与实物底稿的格数不一致，无法在同一张纸版上补切。');
  }
  if (baseline.pitchMm !== next.pitchMm) {
    throw new Error('新稿与实物底稿的格距不一致，补切尺寸无法对齐。');
  }
  const { width, height } = baseline;
  const oldOpen = openingMask(baseline);
  const nextOpen = openingMask(next);

  const added = new Uint8Array(oldOpen.length);
  const conflicts = [];
  for (let i = 0; i < oldOpen.length; i++) {
    if (oldOpen[i] && !nextOpen[i]) {
      conflicts.push({ x: i % width, y: Math.floor(i / width) });
    } else if (!oldOpen[i] && nextOpen[i]) {
      added[i] = 1;
    }
  }
  if (conflicts.length > 0) {
    const error = new Error('新稿试图在旧孔里恢复纸或搭桥，补切已拒绝。');
    error.conflicts = Object.freeze(conflicts);
    throw error;
  }

  const addedCount = added.reduce((sum, value) => sum + value, 0);

  // 补切后的支撑：所有剩余纸张仍须四邻接连到外框。
  const nextSolid = new Uint8Array(nextOpen.length);
  for (let i = 0; i < nextSolid.length; i++) nextSolid[i] = 1 - nextOpen[i];
  const islands = collectRegions(nextSolid, width, height).filter(region => !region.rim);

  // 新掉片：该区域在底稿里原本连外框（含本次新开口格的切割所造成的分离）。
  const oldSolid = new Uint8Array(oldOpen.length);
  for (let i = 0; i < oldSolid.length; i++) oldSolid[i] = 1 - oldOpen[i];
  const oldIslandCells = new Set();
  for (const region of collectRegions(oldSolid, width, height).filter(region => !region.rim)) {
    for (const cell of region.cells) oldIslandCells.add(cell);
  }
  const newIslands = islands.filter(region => region.cells.some(cell => !oldIslandCells.has(cell)));

  const paths = addedCount === 0 ? [] : tracePaths(recutEdges(next, added), width);

  return Object.freeze({
    width,
    height,
    pitchMm: baseline.pitchMm,
    added,
    addedCount,
    islands,
    newIslands,
    paths: Object.freeze(paths),
    openPaths: Object.freeze(paths.filter(path => !path.closed)),
    rings: Object.freeze(paths.filter(path => path.closed)),
    canRecut: addedCount > 0 && islands.length === 0
  });
}
