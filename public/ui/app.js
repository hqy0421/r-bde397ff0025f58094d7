import { boardMm, emptyBoard, readBoard, serialiseBoard } from '../model/board.js';
import { inspectBoard } from '../analysis/inspection.js';
import { buildArtifact } from '../output/artifacts.js';
import { buildRecutArtifact } from '../output/recut-artifact.js';
import { planRecut } from '../analysis/recut.js';
import { DraftSession, restoreBoard } from '../workspace/session.js';
import { placeBoard } from '../workspace/proof-preferences.js';
import { BoardView, clientCell } from './board-view.js';

const byId = id => document.getElementById(id);
const svg = byId('board');
const number = new Intl.NumberFormat('zh-Hans', { maximumFractionDigits: 2 });
const basename = board => board.title.replace(/[^\p{L}\p{N}_-]/gu, '-').slice(0, 64);
const samples = new Set(['loose', 'bridged', 'corner']);
const sampleUrl = key => '/samples/' + key + '.json';

const storage = {
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value)
};

async function fetchSample(key) {
  if (!samples.has(key)) throw new Error('示例不存在。');
  const response = await fetch(sampleUrl(key));
  if (!response.ok) throw new Error('示例加载失败。');
  return readBoard(await response.json());
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pressed(group, key, active) {
  for (const button of group.querySelectorAll('button[data-' + key + ']')) {
    button.setAttribute('aria-pressed', String(button.dataset[key] === active));
  }
}

function wire(board, initialNotice) {
  const session = new DraftSession(board, storage);
  const painter = new BoardView(svg);
  document.querySelector('.proof-entry').addEventListener('click', () => {
    try {
      placeBoard(sessionStorage, session.board);
    } catch {
      // The proof page can still restore the native saved draft.
    }
  });
  let view = 'design';
  let tool = 'ink';
  let pointer = null;
  let cursor = null;
  let selected = null;
  let reportedBoard = null;
  let report;
  let message = initialNotice;
  let loadSequence = 0;

  // 补切流程的独立状态：baseline 是已经走过旧刀线的实物底稿。
  let baseline = null;
  let recutPlan = null;
  let recutConflicts = [];
  let recutError = '';
  let recutSelected = null;
  let recutBoard = null;

  function syncFields() {
    byId('nameInput').value = session.board.title;
    byId('pitchInput').value = session.board.pitchMm;
  }

  function renderIssues() {
    const container = byId('issues');
    container.replaceChildren();
    for (const [kind, regions, label] of [
      ['islands', report.islands, '悬空纸片'], ['gapRegions', report.gapRegions, '留桥缺口']
    ]) {
      regions.forEach((region, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.kind = kind;
        button.dataset.index = index;
        button.setAttribute('aria-pressed', 'false');
        button.textContent = label + ' ' + (index + 1);
        const detail = document.createElement('span');
        detail.textContent = region.cells.length + ' 格';
        button.append(detail);
        container.append(button);
      });
    }
  }

  function render() {
    const current = session.board;
    if (current !== reportedBoard) {
      reportedBoard = current;
      report = inspectBoard(current);
      renderIssues();
    }
    const mm = boardMm(current);
    byId('boardTitle').textContent = current.title;
    byId('boardSize').textContent = [
      mm.width + ' × ' + mm.height + ' mm',
      current.width + ' × ' + current.height + ' 格',
      '每格 ' + current.pitchMm + ' mm'
    ].join('  ·  ');
    byId('fileState').textContent = session.drawing ? '画笔进行中' : (session.notice ? '待备份' : '');

    const verdict = byId('verdict');
    const result = report.islands.length ? '纸片仍有悬空。沿颜料区补桥后再裁。' :
      report.canCut ? '纸料均与外框相连，可以导出裁版。' : '画出至少一格开口后可导出裁版。';
    if (verdict.textContent !== result) verdict.textContent = result;
    verdict.dataset.blocked = String(!report.canCut);
    byId('islandCount').textContent = String(report.islands.length);
    byId('coverage').textContent = report.targetCount ?
      number.format(100 * report.openCount / report.targetCount) + '%' : '—';
    byId('gapArea').textContent = number.format(report.gapCount * current.pitchMm ** 2) + ' mm²';
    byId('undo').disabled = !session.canUndo || session.drawing;
    byId('redo').disabled = !session.canRedo || session.drawing;
    byId('cutExport').disabled = !report.canCut || session.drawing;
    byId('proofExport').disabled = session.drawing;
    byId('saveDraft').disabled = session.drawing;
    byId('notice').textContent = message || session.notice;
    pressed(byId('views'), 'view', view);
    pressed(byId('brushes'), 'tool', tool);
    const location = cursor ? '行 ' + (cursor.y + 1) + '，列 ' + (cursor.x + 1) + '。' : '';
    byId('boardHint').textContent = location + (view === 'design' ?
      '滑动连续绘制。键盘用方向键移格、空格落笔。' : '切换到设计视图可绘制。');
    const recutFresh = baseline && !recutError && recutPlan && recutBoard === current ?
      { plan: recutPlan, conflicts: [] } :
      (baseline && recutConflicts.length && recutBoard === current ? { plan: null, conflicts: recutConflicts } : null);
    painter.draw(current, report, view, selected ? report[selected.kind][selected.index] : null, cursor,
      recutFresh);
    for (const button of byId('issues').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(
        selected?.kind === button.dataset.kind && selected.index === Number(button.dataset.index)
      ));
    }
    renderRecut();
  }

  function renderRecutIssues(hide = false) {
    const container = byId('recutIssues');
    container.replaceChildren();
    if (hide) return;
    const push = (kind, index, label, cells) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.recutKind = kind;
      button.dataset.index = index;
      button.setAttribute('aria-pressed', String(
        recutSelected?.kind === kind && recutSelected.index === index));
      button.textContent = label;
      const detail = document.createElement('span');
      detail.textContent = cells + ' 格';
      button.append(detail);
      container.append(button);
    };
    recutConflicts.forEach((cell, index) =>
      push('conflict', index, '冲突格 · 行 ' + (cell.y + 1) + ' 列 ' + (cell.x + 1), 1));
    recutPlan?.newIslands.forEach((region, index) =>
      push('island', index, '新掉片 ' + (index + 1), region.cells.length));
  }

  function renderRecut() {
    const verdict = byId('recutVerdict');
    const stale = Boolean(baseline && recutBoard && recutBoard !== session.board);
    byId('loadBaseline').textContent = baseline ? '更换实物底稿' : '载入实物底稿';
    byId('recutCheck').disabled = !baseline;
    let text;
    let blocked = true;
    if (!baseline) {
      text = '先载入已裁切的实物底稿，再在格稿上追加开口。';
    } else if (stale) {
      text = '格稿已改动，补切核对结果过期，请重新核对。';
    } else if (recutError) {
      text = recutError;
    } else if (!recutPlan) {
      text = '实物底稿已就位（' + baseline.title + '），追加开口后点「核对当前新稿」。';
    } else if (recutPlan.islands.length > 0) {
      text = recutPlan.newIslands.length > 0
        ? '补切会造成新掉片，已暂停发放，请按紫色定位补桥后重新核对。'
        : '稿面仍有历史悬空纸片，补切裁版暂不发放。';
    } else if (recutPlan.addedCount === 0) {
      text = '当前新稿与实物底稿一致，没有需要补切的开口。';
    } else {
      blocked = false;
      text = '补切刀线已就绪：' + recutPlan.openPaths.length + ' 条开放路径、' +
        recutPlan.rings.length + ' 个闭合环，不含旧刀线，纸料仍连外框。';
    }
    verdict.textContent = text;
    verdict.dataset.blocked = String(blocked);
    byId('recutAdded').textContent = recutPlan && !stale ? String(recutPlan.addedCount) : '—';
    byId('recutConflicts').textContent = recutConflicts.length && !stale ? String(recutConflicts.length) : '—';
    byId('recutIslands').textContent = recutPlan && !stale ? String(recutPlan.newIslands.length) : '—';
    byId('recutExport').disabled = !(recutPlan?.canRecut && !stale);
    renderRecutIssues(stale);
  }

  function clearStroke(commit = false) {
    const captured = pointer;
    pointer = null;
    if (commit) session.finish();
    else session.cancel();
    if (captured !== null && svg.hasPointerCapture(captured)) svg.releasePointerCapture(captured);
  }

  function beforeMutation() {
    loadSequence++;
    message = '';
    selected = null;
    // 板一旦改动，之前的补切核对即过期，需要重新核对后才能发放。
    if (recutBoard) resetRecut();
  }

  function changeView(next) {
    clearStroke();
    view = next;
    if (view !== 'design') cursor = null;
    render();
  }

  svg.addEventListener('pointerdown', event => {
    if (view !== 'design' || pointer !== null || !event.isPrimary || event.button !== 0) return;
    const cell = clientCell(svg, session.board, event.clientX, event.clientY);
    if (!cell) return;
    event.preventDefault();
    beforeMutation();
    pointer = event.pointerId;
    cursor = cell;
    svg.setPointerCapture(pointer);
    session.begin(tool, cell);
    render();
  });
  svg.addEventListener('pointermove', event => {
    if (pointer !== event.pointerId) return;
    const cell = clientCell(svg, session.board, event.clientX, event.clientY);
    cursor = cell;
    session.move(cell);
    render();
  });
  svg.addEventListener('pointerup', event => {
    if (pointer !== event.pointerId) return;
    session.move(clientCell(svg, session.board, event.clientX, event.clientY));
    clearStroke(true);
    render();
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    svg.addEventListener(name, event => {
      if (pointer !== event.pointerId) return;
      clearStroke();
      render();
    });
  }
  svg.addEventListener('focus', () => {
    if (view === 'design' && !cursor) cursor = { x: 1, y: 1 };
    render();
  });
  svg.addEventListener('keydown', event => {
    const deltas = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    if (view !== 'design' || session.drawing || (!deltas[event.key] && event.key !== ' ')) return;
    event.preventDefault();
    cursor ??= { x: 1, y: 1 };
    if (event.key === ' ') {
      if (event.repeat) return;
      beforeMutation();
      session.begin(tool, cursor);
      session.finish();
    } else {
      const [dx, dy] = deltas[event.key];
      cursor = {
        x: Math.max(0, Math.min(session.board.width - 1, cursor.x + dx)),
        y: Math.max(0, Math.min(session.board.height - 1, cursor.y + dy))
      };
    }
    render();
  });

  byId('brushes').addEventListener('click', event => {
    const chosen = event.target.closest('[data-tool]');
    if (!chosen) return;
    tool = chosen.dataset.tool;
    changeView('design');
  });
  byId('views').addEventListener('click', event => {
    const chosen = event.target.closest('[data-view]');
    if (chosen) changeView(chosen.dataset.view);
  });
  byId('issues').addEventListener('click', event => {
    const chosen = event.target.closest('[data-kind]');
    if (!chosen || session.drawing) return;
    const next = { kind: chosen.dataset.kind, index: Number(chosen.dataset.index) };
    selected = selected?.kind === next.kind && selected.index === next.index ? null : next;
    changeView('proof');
  });

  function install(next) {
    clearStroke();
    session.replace(next);
    selected = null;
    cursor = null;
    syncFields();
    changeView('design');
  }

  byId('sample').addEventListener('change', async event => {
    const key = event.target.value;
    event.target.value = '';
    if (!key) return;
    const ticket = ++loadSequence;
    try {
      const next = await fetchSample(key);
      if (ticket === loadSequence) {
        message = '';
        install(next);
      }
    } catch (error) {
      if (ticket === loadSequence) {
        message = error.message;
        render();
      }
    }
  });

  for (const key of ['undo', 'redo']) {
    byId(key).addEventListener('click', () => {
      beforeMutation();
      session[key]();
      cursor = null;
      syncFields();
      render();
    });
  }

  byId('settings').addEventListener('submit', event => {
    event.preventDefault();
    try {
      const next = readBoard({
        ...session.board,
        title: byId('nameInput').value,
        pitchMm: byId('pitchInput').valueAsNumber
      });
      beforeMutation();
      install(next);
    } catch (error) {
      message = error.message;
      render();
    }
  });
  byId('newDraft').addEventListener('click', () => {
    beforeMutation();
    install(emptyBoard());
  });
  byId('openDraft').addEventListener('click', () => byId('fileInput').click());
  byId('fileInput').addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    const ticket = ++loadSequence;
    try {
      if (file.size > 64 * 1024) throw new Error('JSON 稿件不可超过 64 KiB。');
      const next = readBoard(JSON.parse(await file.text()));
      if (ticket === loadSequence) {
        message = '';
        install(next);
      }
    } catch (error) {
      if (ticket === loadSequence) {
        message = error instanceof SyntaxError ? 'JSON 稿件无法解析。' : error.message;
        render();
      }
    }
  });
  byId('saveDraft').addEventListener('click', () => {
    download(basename(session.board) + '.json', serialiseBoard(session.board), 'application/json');
  });

  for (const mode of ['cut', 'proof']) {
    byId(mode + 'Export').addEventListener('click', () => {
      try {
        const artifact = buildArtifact(session.board, mode);
        download(basename(session.board) + '-' + mode + '.svg', artifact, 'image/svg+xml');
        message = mode === 'cut' ? '已生成裁版 SVG。' : '已生成试刷 SVG。';
      } catch (error) {
        message = error.message;
      }
      render();
    });
  }

  async function readBoardFile(file) {
    if (file.size > 64 * 1024) throw new Error('JSON 稿件不可超过 64 KiB。');
    try {
      return readBoard(JSON.parse(await file.text()));
    } catch (error) {
      throw error instanceof SyntaxError ? new Error('JSON 稿件无法解析。') : error;
    }
  }

  function resetRecut() {
    recutPlan = null;
    recutConflicts = [];
    recutError = '';
    recutSelected = null;
    recutBoard = null;
  }

  byId('loadBaseline').addEventListener('click', () => byId('baselineInput').click());
  byId('baselineInput').addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    try {
      baseline = await readBoardFile(file);
      resetRecut();
      message = '已载入实物底稿：' + baseline.title + '。可在格稿上追加开口后核对。';
    } catch (error) {
      message = error.message;
    }
    render();
  });

  byId('recutCheck').addEventListener('click', () => {
    if (!baseline) return;
    resetRecut();
    try {
      recutPlan = planRecut(baseline, session.board);
      recutBoard = session.board;
      recutError = '';
      message = recutPlan.addedCount === 0
        ? '当前新稿与实物底稿一致，没有需要补切的开口。'
        : '补切核对完成：新增 ' + recutPlan.addedCount + ' 格开口。';
    } catch (error) {
      recutError = error.message;
      recutConflicts = error.conflicts ?? [];
      recutBoard = session.board;
      message = error.message;
    }
    view = 'cut';
    render();
  });

  byId('recutExport').addEventListener('click', () => {
    if (!baseline || recutBoard !== session.board) return;
    try {
      const artifact = buildRecutArtifact(baseline, session.board);
      download(basename(session.board) + '-recut.svg', artifact, 'image/svg+xml');
      message = '已生成补切裁版 SVG（仅含本次新刀线）。';
    } catch (error) {
      message = error.message;
    }
    render();
  });

  // 点诊断条目：冲突格/新掉片在图上定位（切换到裁版视图并高亮）。
  byId('recutIssues').addEventListener('click', event => {
    const chosen = event.target.closest('[data-recut-kind]');
    if (!chosen) return;
    const next = { kind: chosen.dataset.recutKind, index: Number(chosen.dataset.index) };
    recutSelected = recutSelected?.kind === next.kind &&
      recutSelected.index === next.index ? null : next;
    view = 'cut';
    render();
  });

  syncFields();
  render();
}

let fallback = emptyBoard();
let loadNotice = '';
try {
  fallback = await fetchSample('loose');
} catch {
  loadNotice = '样板暂时无法读取，已打开空白稿。';
}
const restored = restoreBoard(storage, fallback);
wire(restored.board, restored.notice || loadNotice);
