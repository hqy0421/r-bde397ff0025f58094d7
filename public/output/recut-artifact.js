import { boardMm } from '../model/board.js';
import { pathDataFor, planRecut } from '../analysis/recut.js';

function escapeXml(text) {
  return text.replace(/[<>&"']/g, char => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'
  })[char]);
}

// 补切裁版只含本次新刀线：闭合环用 fill-rule=evenodd 的填充路径，
// 与旧孔相接的开放链用同色描边路径，不含任何旧刀线。
export function buildRecutArtifact(baseline, next) {
  const plan = planRecut(baseline, next);
  if (!plan.canRecut) {
    if (plan.addedCount === 0) throw new Error('新稿没有新增开口，无需补切。');
    throw new Error('补切后出现掉片，已暂停发放，请先按定位补桥。');
  }
  const mm = boardMm(baseline);
  const fill = pathDataFor(plan.rings);
  const stroke = pathDataFor(plan.openPaths);
  const layers = [];
  if (fill) layers.push('<path id="recut-openings" fill="#172a22" fill-rule="evenodd" d="' + fill + '"/>');
  if (stroke) {
    layers.push('<path id="recut-open-joints" fill="none" stroke="#172a22" stroke-width=".06" ' +
      'stroke-linecap="square" d="' + stroke + '"/>');
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + mm.width + 'mm" height="' +
      mm.height + 'mm" viewBox="0 0 ' + baseline.width + ' ' + baseline.height + '">',
    '<title>' + escapeXml(next.title) + ' · 补切</title>',
    ...layers,
    '</svg>',
    ''
  ].join('\n');
}
