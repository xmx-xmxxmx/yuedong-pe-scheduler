import { analyzeSchedule } from '/shared/conflicts.js';
import { activityVenueTypes } from '/shared/utils.js';
import {
  api, currentLessons, dayName, emptyState, ensureScheduleSelection, esc, getActivity, getClass, getGrade,
  getRequiredHours, getSemester, getTeacher, getVenue, hexToRgba, icon, INTENSITY, openModal, refreshAll,
  renderView, showApiError, state, toast, openConflictDialog, CONFLICT_TYPES,
} from '../core.js';
import { openAdjustModal, openLessonDetail, openLessonForm, openSnapshotModal } from '../lesson-dialogs.js';

const VIEW_TYPES = {
  class: { label: '班级', plural: '班级', collection: 'classes', iconName: 'users', field: 'classId' },
  teacher: { label: '教师', plural: '教师', collection: 'teachers', iconName: 'user', field: 'teacherId' },
  venue: { label: '场地', plural: '场地', collection: 'venues', iconName: 'mapPin', field: 'venueId' },
};

function getSelectedEntity() {
  const cfg = VIEW_TYPES[state.scheduleView.type] || VIEW_TYPES.class;
  return (state.data[cfg.collection] || []).find((x) => x.id === state.scheduleView.id) || null;
}

function entityOptionsHtml(type, countMap) {
  const cfg = VIEW_TYPES[type];
  if (type === 'class') {
    const grades = [...state.data.grades].sort((a, b) => a.level - b.level);
    let html = '';
    for (const g of grades) {
      const list = state.data.classes.filter((c) => c.gradeId === g.id && (c.enabled !== false || c.id === state.scheduleView.id));
      if (!list.length) continue;
      html += `<optgroup label="${esc(g.stage)} · ${esc(g.name)}">${list
        .map((c) => `<option value="${c.id}" ${c.id === state.scheduleView.id ? 'selected' : ''}>${esc(c.name)} · 每周 ${getRequiredHours(c, g)} 节</option>`)
        .join('')}</optgroup>`;
    }
    return html;
  }
  if (type === 'teacher') {
    return state.data.teachers
      .filter((t) => t.enabled !== false || t.id === state.scheduleView.id)
      .map((t) => `<option value="${t.id}" ${t.id === state.scheduleView.id ? 'selected' : ''}>${esc(t.name)}${t.title ? `（${esc(t.title)}）` : ''} · ${countMap.get(t.id) || 0} 节</option>`)
      .join('');
  }
  return state.data.venues
    .filter((v) => v.enabled !== false || v.id === state.scheduleView.id)
    .map((v) => `<option value="${v.id}" ${v.id === state.scheduleView.id ? 'selected' : ''}>${esc(v.name)} · ${esc(v.type)} · ${countMap.get(v.id) || 0} 节</option>`)
    .join('');
}

function lessonCardHtml(lesson, viewType, { conflictIds, substitutionOriginal }) {
  const act = getActivity(lesson.activityId);
  const cls = getClass(lesson.classId);
  const teacher = getTeacher(lesson.teacherId);
  const venue = getVenue(lesson.venueId);
  const color = act?.color || '#2B63D9';
  const intensity = Number(act?.intensity) || 1;
  const hasConflict = conflictIds.has(lesson.id);
  const sub = lesson.substitution;
  const highlight = state.highlightLessonId === lesson.id;

  let line1;
  let line2;
  if (viewType === 'class') {
    line1 = `${icon('user', 12)}<span>${esc(teacher?.name || '未知教师')}${sub ? '（代课）' : ''}</span>`;
    line2 = `${icon('mapPin', 12)}<span>${esc(venue?.name || '未知场地')}</span>`;
  } else if (viewType === 'teacher') {
    line1 = `${icon('users', 12)}<span>${esc(cls?.name || '未知班级')}</span>`;
    line2 = `${icon('mapPin', 12)}<span>${esc(venue?.name || '未知场地')}</span>`;
  } else {
    line1 = `${icon('users', 12)}<span>${esc(cls?.name || '未知班级')}</span>`;
    line2 = `${icon('user', 12)}<span>${esc(teacher?.name || '未知教师')}${sub ? '（代课）' : ''}</span>`;
  }

  const tags = [];
  if (sub) tags.push(`<span class="tag-mini tag-sub" title="${esc(`原教师：${substitutionOriginal || '未知'}${sub.reason ? ` · ${sub.reason}` : ''}`)}">代课</span>`);
  if (hasConflict) tags.push('<span class="tag-mini tag-conflict">冲突</span>');
  if (intensity >= 3) tags.push('<span class="tag-mini tag-intensity-3">高负荷</span>');
  if (lesson.note) tags.push('<span class="tag-mini" title="有备注">备注</span>');

  return `<div class="lesson-card ${hasConflict ? 'has-conflict' : ''} ${highlight ? 'is-highlight' : ''}" draggable="true" data-lesson-id="${esc(lesson.id)}"
      style="--lesson-color:${color};--lesson-bg:${hexToRgba(color, 0.13)};--lesson-border:${hexToRgba(color, 0.24)}"
      title="${esc(`${cls?.name || ''} · 《${act?.name || ''}》 · ${teacher?.name || ''} · ${venue?.name || ''}\n点击查看详情，拖动可移动或互换课时`)}">
      <div class="lesson-title"><span>${esc(act?.name || '未知项目')}</span></div>
      <div class="lesson-meta">${line1}</div>
      <div class="lesson-meta">${line2}</div>
      ${tags.length ? `<div class="lesson-tags">${tags.join('')}</div>` : ''}
    </div>`;
}

function buildPrintableHtml(viewType, entity) {
  const cfg = VIEW_TYPES[viewType];
  const sem = getSemester();
  const entityName = entity?.name || '未选择';
  const all = currentLessons(sem.id);
  const lessons = all.filter((l) => l[cfg.field] === entity.id);
  const affected = new Set(state.analysis.affectedLessonIds || []);
  const days = sem.daysPerWeek;
  const periods = sem.periods;
  const map = new Map();
  for (const l of lessons) {
    const k = `${l.day}-${l.period}`;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(l);
  }
  const head = `<tr><th class="print-time">节次 / 时间</th>${Array.from({ length: days }, (_, i) => `<th>${dayName(i + 1)}</th>`).join('')}</tr>`;
  const rows = periods
    .map((p, pi) => {
      const period = pi + 1;
      const cells = Array.from({ length: days }, (_, di) => {
        const day = di + 1;
        const list = map.get(`${day}-${period}`) || [];
        if (!list.length) return '<td><div class="print-empty">—</div></td>';
        return `<td>${list
          .map((l) => {
            const act = getActivity(l.activityId);
            const cls = getClass(l.classId);
            const t = getTeacher(l.teacherId);
            const v = getVenue(l.venueId);
            const color = act?.color || '#145A4A';
            const origT = l.substitution ? getTeacher(l.substitution.originalTeacherId) : null;
            return `<div class="print-lesson" style="--c:${color};--bg:${hexToRgba(color, 0.15)}">
              <div class="print-lesson-title">${esc(act?.name || '未知项目')}${affected.has(l.id) ? '（冲突）' : ''}</div>
              <div class="print-lesson-meta">${esc(cls?.name || '')} · ${esc(t?.name || '')}${l.substitution ? `（代课，原：${esc(origT?.name || '')}）` : ''}</div>
              <div class="print-lesson-meta">${esc(v?.name || '')}${act ? ` · ${INTENSITY[Number(act.intensity) || 1].label}` : ''}</div>
            </div>`;
          })
          .join('')}</td>`;
      }).join('');
      return `<tr><td class="print-time"><b>${esc(p.label)}</b>${esc(p.start || '')}–${esc(p.end || '')}</td>${cells}</tr>`;
    })
    .join('');

  const usedActs = [...new Set(lessons.map((l) => l.activityId))]
    .map((id) => getActivity(id))
    .filter(Boolean);
  const legend = usedActs.map((a) => `<span class="print-legend-item"><i class="print-legend-dot" style="background:${a.color}"></i>${esc(a.name)}</span>`).join('');
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const generated = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`;
  const conflictCount = state.analysis?.conflictCount || 0;
  return `
    <div class="print-sheet">
      <div class="print-head">
        <div>
          <div class="print-school">${esc(state.data.meta?.schoolName || '学校')} · 体育与健康课程</div>
          <div class="print-title">${esc(entityName)} 周课表</div>
          <div class="print-sub">${cfg.label}视图 · ${esc(sem.name)} · 每周 ${days} 天 × 每天 ${periods.length} 节</div>
        </div>
        <div class="print-meta">
          课表类型：<b>${cfg.label}课表</b><br>
          本学期课时：<b>${lessons.length} 节</b><br>
          生成时间：${esc(generated)}
        </div>
      </div>
      <table class="print-table">
        <thead>${head}</thead>
        <tbody>${rows}</tbody>
      </table>
      ${legend ? `<div class="print-legend"><span style="font-weight:700">项目图例：</span>${legend}</div>` : ''}
      <div class="print-footer">
        <span>说明：本课表由「跃动排课」根据当前数据生成；调课、代课以最新存档为准。</span>
        <span>当前全课表冲突：${conflictCount} 项${conflictCount ? '（请先处理冲突后再正式下发）' : ''}</span>
      </div>
      <div class="print-sign">
        <span>教务处（盖章）：</span>
        <span>体育教研组长：</span>
        <span>打印日期：${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日</span>
      </div>
    </div>`;
}

function printSheet(sheetHtml, title) {
  document.getElementById('print-frame')?.remove();
  const iframe = document.createElement('iframe');
  iframe.id = 'print-frame';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title><link rel="stylesheet" href="/print.css"></head><body>${sheetHtml}</body></html>`);
  doc.close();
  let fired = false;
  const fire = () => {
    if (fired) return;
    fired = true;
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (err) {
        toast('浏览器阻止了打印窗口，请检查弹窗/打印权限后重试', 'warning');
      }
      setTimeout(() => iframe.remove(), 60000);
    }, 180);
  };
  const link = doc.querySelector('link[rel="stylesheet"]');
  if (link) {
    link.addEventListener('load', fire);
    link.addEventListener('error', fire);
  }
  setTimeout(fire, 800);
}

function openPrintModal(viewType, entity) {
  const sheet = buildPrintableHtml(viewType, entity);
  const cfg = VIEW_TYPES[viewType];
  openModal({
    title: '打印课表',
    subtitle: 'A4 横向一页排版；在打印对话框中选择“另存为 PDF”即可导出 PDF 文件',
    iconName: 'printer',
    size: 'xl',
    className: 'modal-print',
    body: `<div class="print-preview-wrap"><div class="print-preview-stage">${sheet}</div></div>`,
    footer: `<span class="foot-note">${esc(cfg.label)}视图 · ${esc(entity?.name || '')} · ${esc(getSemester().name)}</span><button class="btn btn-ghost" type="button" data-modal-close>关闭预览</button><button class="btn btn-primary" type="button" id="print-go">${icon('printer', 15)} 打印 / 另存为 PDF</button>`,
    onMount: ({ footer }) => {
      footer.querySelector('#print-go').addEventListener('click', () => {
        printSheet(sheet, `${entity?.name || ''} 周课表`);
      });
    },
  });
}

function csvEscape(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function exportCsv(viewType, entity) {
  const cfg = VIEW_TYPES[viewType];
  const sem = getSemester();
  const lessons = currentLessons(sem.id).filter((l) => l[cfg.field] === entity.id);
  const map = new Map();
  for (const l of lessons) {
    const k = `${l.day}-${l.period}`;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(l);
  }
  const rows = [];
  rows.push(['节次', '时间', ...Array.from({ length: sem.daysPerWeek }, (_, i) => dayName(i + 1))]);
  sem.periods.forEach((p, pi) => {
    const period = pi + 1;
    const row = [p.label, `${p.start || ''}–${p.end || ''}`];
    for (let d = 1; d <= sem.daysPerWeek; d += 1) {
      const list = (map.get(`${d}-${period}`) || [])
        .map((l) => {
          const act = getActivity(l.activityId);
          const cls = getClass(l.classId);
          const t = getTeacher(l.teacherId);
          const v = getVenue(l.venueId);
          return `《${act?.name || ''}》${cls?.name || ''} / ${t?.name || ''}${l.substitution ? '（代课）' : ''} / ${v?.name || ''}${l.note ? `（备注：${l.note}）` : ''}`;
        })
        .join('；');
      row.push(list && list !== '—' ? list : list || '—');
    }
    rows.push(row);
  });
  const csv = '\uFEFF' + rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safe = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_');
  a.href = url;
  a.download = `课表_${cfg.label}_${safe(entity.name)}_${safe(sem.name)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  toast(`已导出「${entity.name}」课表 CSV 文件，可用 Excel / WPS 打开`, 'success', { title: '导出成功' });
}

export function renderTimetable(root) {
  const sem = getSemester();
  if (!sem) return;
  ensureScheduleSelection();
  const viewType = state.scheduleView.type in VIEW_TYPES ? state.scheduleView.type : 'class';
  if (state.scheduleView.type !== viewType) state.scheduleView.type = viewType;
  const cfg = VIEW_TYPES[viewType];
  const entity = getSelectedEntity();
  if (!entity) {
    root.innerHTML = `<div class="view-enter card card-pad">${emptyState(cfg.iconName, `还没有可查看的${cfg.label}`, `请先在「基础数据」中添加${cfg.label}并完成排课。`, `<button class="btn btn-primary" type="button" data-nav="data">前往基础数据</button>`)}</div>`;
    return;
  }

  const allLessons = currentLessons(sem.id);
  const countMap = new Map();
  for (const l of allLessons) {
    const rid = l[cfg.field];
    countMap.set(rid, (countMap.get(rid) || 0) + 1);
  }
  const lessons = allLessons.filter((l) => l[cfg.field] === entity.id);
  const map = new Map();
  for (const l of lessons) {
    const k = `${l.day}-${l.period}`;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(l);
  }
  for (const list of map.values()) {
    list.sort((a, b) => String(getClass(a.classId)?.name || '').localeCompare(String(getClass(b.classId)?.name || ''), 'zh'));
  }
  const conflictIds = new Set(state.analysis?.affectedLessonIds || []);
  const analysis = state.analysis;
  const days = sem.daysPerWeek;
  const periods = sem.periods;
  const daysUsed = new Set(lessons.map((l) => Number(l.day))).size;

  // 顶部提示
  const banners = [];
  if (analysis.conflictCount > 0) {
    banners.push(`<div class="banner banner-danger">
      <span class="banner-icon">${icon('alert', 17)}</span>
      <div class="banner-main"><div class="banner-title">全课表存在 ${analysis.conflictCount} 项冲突，冲突课卡已用红框标记</div><div class="banner-desc">当前视图涉及 ${lessons.filter((l) => conflictIds.has(l.id)).length} 节冲突课时，请前往冲突检测查看原因并调整。</div></div>
      <div class="banner-actions"><button class="btn btn-danger btn-sm" type="button" data-nav="conflicts">查看冲突 ${icon('arrowRight', 14)}</button></div>
    </div>`);
  }
  if (viewType === 'class') {
    const grade = getGrade(entity.gradeId);
    const cov = analysis.coverage.classes.find((c) => c.classId === entity.id);
    if (grade && cov && (cov.missing > 0 || cov.excess > 0)) {
      banners.push(`<div class="banner banner-warn">
        <span class="banner-icon">${icon('alert', 17)}</span>
        <div class="banner-main"><div class="banner-title">${cov.missing > 0 ? `${esc(entity.name)} 还差 ${cov.missing} 节达到每周 ${cov.required} 节` : `${esc(entity.name)} 超出每周课时 ${cov.excess} 节`}</div><div class="banner-desc">${cov.missing > 0 ? '点击空白格手动补排，或到自动排课选择“仅补排未满课时”。' : '请删除或调整多余课时，使课时数与每周课时一致。'}</div></div>
        <div class="banner-actions"><button class="btn btn-ghost btn-sm" type="button" data-nav="scheduler">去自动补排 ${icon('arrowRight', 14)}</button></div>
      </div>`);
    }
  }
  if (allLessons.length === 0) {
    banners.push(`<div class="banner banner-info">
      <span class="banner-icon">${icon('sparkles', 17)}</span>
      <div class="banner-main"><div class="banner-title">「${esc(sem.name)}」还没有任何课时</div><div class="banner-desc">可以点击任意空白格手动添加课时，也可以让系统根据规则一键自动排课。</div></div>
      <div class="banner-actions"><button class="btn btn-primary btn-sm" type="button" data-nav="scheduler">${icon('sparkles', 14)} 自动排课</button></div>
    </div>`);
  }

  // 课表网格
  let gridHtml = `<div class="tt-corner"><b>节次</b><span>${days} 天 · ${periods.length} 节</span></div>`;
  for (let d = 1; d <= days; d += 1) {
    const n = lessons.filter((l) => Number(l.day) === d).length;
    gridHtml += `<div class="tt-day-head"><div class="tt-day-name">${dayName(d)}</div><div class="tt-day-meta ${n ? 'has' : ''}">${n ? `${n} 节课时` : '暂无课时'}</div></div>`;
  }
  periods.forEach((p, pi) => {
    const period = pi + 1;
    const rowLast = pi === periods.length - 1 ? ' row-last' : '';
    gridHtml += `<div class="tt-period ${rowLast.trim()}"><span class="tt-period-name">${esc(p.label)}</span><span class="tt-period-time">${esc(p.start || '')}<br>${esc(p.end || '')}</span></div>`;
    for (let d = 1; d <= days; d += 1) {
      const list = map.get(`${d}-${period}`) || [];
      const empty = list.length === 0;
      const cards = list
        .map((l) => lessonCardHtml(l, viewType, { conflictIds, substitutionOriginal: l.substitution ? getTeacher(l.substitution.originalTeacherId)?.name : '' }))
        .join('');
      gridHtml += `<div class="tt-cell ${empty ? 'empty' : ''}${rowLast}" data-day="${d}" data-period="${period}" data-slot="${d}-${period}">
        ${empty ? '<div class="cell-add"><span class="cell-add-plus">+</span><span>添加课时</span></div>' : cards}
      </div>`;
    }
  });

  // 图例：视图内出现的项目；没有课时则展示启用项目
  const legendActs = lessons.length
    ? [...new Set(lessons.map((l) => l.activityId))].map((id) => getActivity(id)).filter(Boolean)
    : state.data.activities.filter((a) => a.enabled !== false).slice(0, 8);
  const legendHtml = legendActs
    .map((a) => `<span class="legend-item"><span class="legend-dot" style="background:${a.color || '#2B63D9'}"></span>${esc(a.name)}<span class="muted">·${INTENSITY[Number(a.intensity) || 1].short}</span></span>`)
    .join('');

  root.innerHTML = `
    <div class="view-enter timetable-view">
      <div class="card tt-toolbar toolbar-card">
        <div class="toolbar-left">
          <div class="seg tt-view-seg" role="tablist" aria-label="课表视图">
            ${Object.entries(VIEW_TYPES).map(([key, c]) => `<button class="seg-btn ${key === viewType ? 'active' : ''}" type="button" role="tab" aria-selected="${key === viewType}" data-tt-type="${key}">${icon(c.iconName, 14)} ${c.label}</button>`).join('')}
          </div>
          <select class="select input-sm tt-entity-select" id="tt-entity" aria-label="选择查看对象">${entityOptionsHtml(viewType, countMap)}</select>
          <span class="toolbar-meta">${icon('calendar', 13)} 本周 <b>${lessons.length}</b> 节${viewType === 'class' ? ` · 应排 ${analysis.coverage.classes.find((c) => c.classId === entity.id)?.required ?? getRequiredHours(entity, getGrade(entity.gradeId))} 节` : ''} · 覆盖 ${daysUsed} 天</span>
        </div>
        <div class="toolbar-right">
          <button class="btn btn-ghost btn-sm" type="button" id="tt-adjust">${icon('swap', 14)} 调课 / 代课</button>
          <button class="btn btn-ghost btn-sm" type="button" id="tt-snapshot">${icon('save', 14)} 保存存档</button>
          <button class="btn btn-ghost btn-sm" type="button" id="tt-export">${icon('download', 14)} 导出 CSV</button>
          <button class="btn btn-primary btn-sm" type="button" id="tt-print">${icon('printer', 14)} 打印课表</button>
        </div>
      </div>

      ${banners.length ? `<div class="tt-banners">${banners.join('')}</div>` : ''}

      <div class="card tt-card">
        <div class="tt-scroll">
          <div class="tt-grid" style="--days:${days}">${gridHtml}</div>
        </div>
        <div class="tt-footer">
          <div class="tt-legend"><span class="legend-label">项目图例</span>${legendHtml || '<span class="muted">暂无启用项目</span>'}</div>
          <div class="tt-hint">${icon('info', 13)} 拖动课卡到空格可移动；拖到另一节课上可互换时段；点击课卡可编辑、删除或发起调课</div>
        </div>
      </div>
    </div>`;

  // ---------- 工具栏事件 ----------
  root.querySelectorAll('[data-tt-type]').forEach((btn) => btn.addEventListener('click', () => {
    state.scheduleView = { type: btn.dataset.ttType, id: null };
    state.highlightLessonId = null;
    ensureScheduleSelection();
    renderView();
  }));
  root.querySelector('#tt-entity').addEventListener('change', (e) => {
    state.scheduleView = { type: viewType, id: e.target.value };
    state.highlightLessonId = null;
    renderView();
  });
  root.querySelector('#tt-adjust').addEventListener('click', () => openAdjustModal({ tab: 'swap' }));
  root.querySelector('#tt-snapshot').addEventListener('click', () => openSnapshotModal());
  root.querySelector('#tt-export').addEventListener('click', () => exportCsv(viewType, entity));
  root.querySelector('#tt-print').addEventListener('click', () => openPrintModal(viewType, entity));

  // ---------- 空白格添加 ----------
  root.querySelectorAll('.tt-cell.empty').forEach((cell) => {
    cell.addEventListener('click', () => {
      const day = Number(cell.dataset.day);
      const period = Number(cell.dataset.period);
      const defaults = { day, period };
      if (viewType === 'class') defaults.classId = entity.id;
      if (viewType === 'teacher') defaults.teacherId = entity.id;
      if (viewType === 'venue') defaults.venueId = entity.id;
      openLessonForm({ defaults });
    });
  });

  // ---------- 拖拽调课 / 移动 ----------
  let draggingId = null;
  let lastDragEnd = 0;
  let hoverSlot = null;
  let hoverPreview = null;
  let dragSourceEl = null;

  const clearDropStates = () => {
    root.querySelectorAll('.tt-cell').forEach((c) => {
      c.classList.remove('drop-ok', 'drop-bad', 'drop-swap');
      c.querySelector('.drop-hint')?.remove();
    });
    hoverSlot = null;
    hoverPreview = null;
  };

  function computePreview(dragged, targetDay, targetPeriod) {
    const all = currentLessons(sem.id);
    const targetLessons = all.filter((l) => Number(l.day) === targetDay && Number(l.period) === targetPeriod && l[cfg.field] === entity.id);
    if (Number(dragged.day) === targetDay && Number(dragged.period) === targetPeriod) {
      return { mode: 'same', valid: false, conflicts: [], hint: '课卡已在该时段' };
    }
    const oldIds = new Set((state.analysis?.conflicts || []).map((c) => c.id));
    if (targetLessons.length === 0) {
      const next = { ...dragged, day: targetDay, period: targetPeriod };
      const candidate = all.map((l) => (l.id === dragged.id ? next : l));
      const analysis = analyzeSchedule(state.data, sem, candidate);
      const introduced = analysis.conflicts.filter((c) => !oldIds.has(c.id));
      return {
        mode: 'move', valid: introduced.length === 0, conflicts: introduced,
        hint: introduced.length === 0 ? `移动至 ${dayName(targetDay)} 第${targetPeriod}节` : `无法移动：${introduced[0].label}`,
        next,
      };
    }
    if (targetLessons.length === 1) {
      const target = targetLessons[0];
      const candidate = all.map((l) => {
        if (l.id === dragged.id) return { ...dragged, day: target.day, period: target.period };
        if (l.id === target.id) return { ...target, day: dragged.day, period: dragged.period };
        return l;
      });
      const analysis = analyzeSchedule(state.data, sem, candidate);
      const introduced = analysis.conflicts.filter((c) => !oldIds.has(c.id));
      return {
        mode: 'swap', target, valid: introduced.length === 0, conflicts: introduced,
        hint: introduced.length === 0 ? `与《${getActivity(target.activityId)?.name || '该课'}》互换时段` : `无法互换：${introduced[0].label}`,
      };
    }
    return { mode: 'none', valid: false, conflicts: [], hint: '目标时段有多节课时，无法直接互换' };
  }

  root.querySelectorAll('.lesson-card').forEach((card) => {
    card.addEventListener('click', () => {
      if (Date.now() - lastDragEnd < 200) return;
      openLessonDetail(card.dataset.lessonId);
    });
    card.addEventListener('dragstart', (e) => {
      draggingId = card.dataset.lessonId;
      dragSourceEl = card;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', draggingId);
      requestAnimationFrame(() => card.classList.add('dragging'));
    });
    card.addEventListener('dragend', () => {
      draggingId = null;
      dragSourceEl?.classList.remove('dragging');
      dragSourceEl = null;
      lastDragEnd = Date.now();
      clearDropStates();
    });
  });

  root.querySelectorAll('.tt-cell').forEach((cell) => {
    cell.addEventListener('dragover', (e) => {
      if (!draggingId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const slot = cell.dataset.slot;
      if (hoverSlot === slot && hoverPreview) return;
      clearDropStates();
      const dragged = currentLessons(sem.id).find((l) => l.id === draggingId);
      if (!dragged) return;
      const preview = computePreview(dragged, Number(cell.dataset.day), Number(cell.dataset.period));
      hoverSlot = slot;
      hoverPreview = preview;
      cell.classList.add(preview.mode === 'same' ? 'drop-bad' : preview.mode === 'swap' && preview.valid ? 'drop-swap' : preview.valid ? 'drop-ok' : 'drop-bad');
      if (preview.mode !== 'same') {
        const hint = document.createElement('div');
        hint.className = 'drop-hint';
        hint.textContent = preview.hint;
        cell.appendChild(hint);
      }
    });
    cell.addEventListener('dragleave', (e) => {
      if (!cell.contains(e.relatedTarget) && hoverSlot === cell.dataset.slot) clearDropStates();
    });
    cell.addEventListener('drop', async (e) => {
      if (!draggingId) return;
      e.preventDefault();
      const dragged = currentLessons(sem.id).find((l) => l.id === draggingId);
      if (!dragged) return;
      const preview = computePreview(dragged, Number(cell.dataset.day), Number(cell.dataset.period));
      const notAllowedTitle = preview.mode === 'swap' ? '无法互换课时' : '无法移动课时';
      if (preview.mode === 'same') {
        clearDropStates();
        return;
      }
      if (!preview.valid) {
        const conflicts = preview.conflicts || [];
        clearDropStates();
        if (conflicts.length > 0) openConflictDialog(`${notAllowedTitle}：目标时段存在冲突`, conflicts);
        else toast(preview.hint, 'warning');
        return;
      }
      // 执行
      try {
        let res;
        if (preview.mode === 'move') {
          const n = preview.next;
          res = await api('PUT', `/api/lessons/${dragged.id}`, {
            classId: n.classId, activityId: n.activityId, teacherId: n.teacherId, venueId: n.venueId, day: n.day, period: n.period, note: n.note || '',
          });
          toast(`已移动至 ${dayName(n.day)} 第${n.period}节 · ${res.message}`, 'success', { title: '课时已调整' });
        } else {
          res = await api('POST', '/api/lessons/swap', { aId: dragged.id, bId: preview.target.id });
          toast(res.message, 'success', { title: '调课成功' });
        }
        clearDropStates();
        await refreshAll();
      } catch (err) {
        clearDropStates();
        showApiError(err, notAllowedTitle);
      }
    });
  });

  // 高亮课时定时淡出
  if (state.highlightLessonId) {
    setTimeout(() => {
      const id = state.highlightLessonId;
      state.highlightLessonId = null;
      document.querySelectorAll(`[data-lesson-id="${id}"]`).forEach((el) => el.classList.remove('is-highlight'));
    }, 4200);
  }
}
