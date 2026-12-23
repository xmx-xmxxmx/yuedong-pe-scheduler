import {
  CONFLICT_TYPES, dayName, emptyState, esc, getActivity, getClass, getTeacher, getVenue, icon,
  intensityBadge, navigate, renderView, state,
} from '../core.js';
import { openLessonForm, openSnapshotModal } from '../lesson-dialogs.js';

const DIM_ICONS = { teacher: 'users', class: 'school', venue: 'mapPin', equipment: 'box', intensity: 'activity', hours: 'clock' };

function firstLessonOf(conflict) {
  return state.data.lessons.find((l) => l.id === conflict.lessonIds?.[0]) || null;
}

function locateLesson(lesson) {
  if (!lesson) return;
  const related = state.analysis?.conflicts.find((c) => c.lessonIds.includes(lesson.id));
  const dim = related?.dimension || CONFLICT_TYPES[related?.type]?.dimension;
  let view = { type: 'class', id: lesson.classId };
  if (dim === 'teacher') view = { type: 'teacher', id: lesson.teacherId };
  else if (dim === 'venue') view = { type: 'venue', id: lesson.venueId };
  navigate('timetable', { scheduleView: view, highlightLessonId: lesson.id });
}

function lessonPill(lesson) {
  const cls = getClass(lesson.classId);
  const act = getActivity(lesson.activityId);
  return `<button class="conf-lesson-pill" type="button" data-conf-lesson="${esc(lesson.id)}" title="查看课时详情">${icon('calendar', 12)} ${esc(cls?.name || '未知班级')} · ${esc(dayName(lesson.day))}第${lesson.period}节 · 《${esc(act?.name || '未知项目')}》</button>`;
}

export function renderConflicts(root) {
  const analysis = state.analysis;
  if (!analysis) return;
  const health = state.health || [];
  const conflicts = analysis.conflicts;
  const gaps = analysis.coverage.classes.filter((c) => c.missing > 0 || c.excess > 0 || c.gradeMissing);
  const activeFilter = state.conflictFilter || 'all';
  const dimCounts = Object.fromEntries(health.map((h) => [h.key, h.count]));
  const totalIssues = conflicts.length + gaps.length;

  const filterDefs = [
    { key: 'all', label: '全部', count: conflicts.length + gaps.length },
    ...health.map((h) => ({ key: h.key, label: h.dimensionShort || h.label.replace(/与.*$/, ''), count: h.count, fullLabel: h.label })),
  ];
  // 让“器材数量”在筛选条里显示为“器材”等短名
  const shortNames = { teacher: '教师', class: '班级', venue: '场地', equipment: '器材', intensity: '年级与强度', hours: '课时' };
  filterDefs.forEach((f) => { if (shortNames[f.key]) f.label = shortNames[f.key]; });

  let filteredConflicts = conflicts;
  if (activeFilter !== 'all' && activeFilter !== 'hours') {
    filteredConflicts = conflicts.filter((c) => (c.dimension || CONFLICT_TYPES[c.type]?.dimension) === activeFilter);
  } else if (activeFilter === 'hours') {
    filteredConflicts = conflicts.filter((c) => (c.dimension || CONFLICT_TYPES[c.type]?.dimension) === 'hours');
  }

  const cardsHtml = filteredConflicts.map((c) => {
    const meta = CONFLICT_TYPES[c.type] || { label: c.label || c.type, dimension: c.dimension || 'hours' };
    const dim = c.dimension || meta.dimension || 'hours';
    const lessons = (c.lessonIds || []).map((id) => state.data.lessons.find((l) => l.id === id)).filter(Boolean);
    const first = lessons[0] || null;
    return `<article class="conf-card" data-conf-id="${esc(c.id)}">
      <div class="conf-card-icon">${icon(DIM_ICONS[dim] || 'alert', 17)}</div>
      <div class="conf-card-main">
        <div class="conf-card-head">
          <span class="conf-card-type">${esc(meta.label || c.label)}</span>
          ${c.day ? `<span class="conf-card-slot">${esc(dayName(c.day))}${c.period != null ? ` 第${c.period}节` : ' 全天'}</span>` : ''}
          <span class="badge badge-neutral">${esc(meta.short || '冲突')}</span>
        </div>
        <div class="conf-card-msg">${esc(c.message)}</div>
        ${lessons.length ? `<div class="conf-card-lessons">${lessons.slice(0, 4).map(lessonPill).join('')}${lessons.length > 4 ? `<span class="conf-lesson-pill">…等 ${lessons.length} 节</span>` : ''}</div>` : ''}
        <div class="conf-card-actions">
          ${first ? `<button class="btn btn-soft btn-sm" type="button" data-conf-locate="${esc(first.id)}">${icon('eye', 14)} 定位课表</button>
          <button class="btn btn-ghost btn-sm" type="button" data-conf-edit="${esc(first.id)}">${icon('edit', 14)} 编辑课时</button>` : ''}
        </div>
      </div>
    </article>`;
  }).join('');

  const gapsHtml = gaps.length ? `<div class="gap-section">
    <div class="section-head" style="margin:16px 0 8px">
      <div>
        <div class="section-title">${icon('clock', 17)} 课时未满 / 超额班级（${gaps.length}）</div>
        <div class="section-desc">缺课时不计入冲突，但说明课表尚未达到每周课时要求；可在课表中手动补排，或到自动排课选择“仅补排未满课时”。</div>
      </div>
    </div>
    ${gaps.map((c) => {
      const cls = getClass(c.classId);
      return `<div class="gap-item">
        <div class="gap-main">
          <div class="gap-name">${esc(c.className)} <span class="muted" style="font-weight:500;font-size:11.5px">${esc(c.gradeName)}</span></div>
          <div class="gap-desc">${c.gradeMissing ? '未关联有效年级，无法计算应排课时' : c.excess > 0 ? `已排 ${c.scheduled} 节，超出每周课时 ${c.excess} 节` : `已排 ${c.scheduled} / ${c.required} 节，还差 ${c.missing} 节达到每周课时`}</div>
        </div>
        <span class="badge ${c.gradeMissing || c.excess > 0 ? 'badge-danger' : 'badge-warn'}">${c.gradeMissing ? '缺年级' : c.excess > 0 ? `超出 ${c.excess} 节` : `还差 ${c.missing} 节`}</span>
        <button class="btn btn-ghost btn-sm" type="button" data-gap-class="${esc(c.classId)}">${icon('calendar', 14)} 去课表查看</button>
      </div>`;
    }).join('')}
  </div>` : '';

  const dimListHtml = health.map((h) => `<div class="dim-row ${h.ok ? '' : 'bad'} clickable" data-filter-key="${h.key}" role="button" tabindex="0">
    <div class="dim-icon">${icon(h.ok ? 'check' : DIM_ICONS[h.key] || 'alert', 15)}</div>
    <div class="dim-main">
      <div class="dim-title">${esc(h.label)}<span class="badge ${h.ok ? 'badge-ok' : 'badge-danger'}">${h.ok ? '通过' : `${h.count} 项`}</span></div>
      <div class="dim-desc">${esc(h.detail)}</div>
    </div>
  </div>`).join('');

  const filteredGaps = activeFilter === 'all' || activeFilter === 'hours';
  const emptyFiltered = filteredConflicts.length === 0 && !(filteredGaps && gaps.length > 0);

  root.innerHTML = `
    <div class="view-enter conflicts-view">
      <section class="health-hero ${conflicts.length ? 'bad' : 'ok'}">
        <div class="health-hero-icon">${icon(conflicts.length ? 'alert' : 'shield', 26)}</div>
        <div class="health-hero-main">
          <div class="health-hero-title">${conflicts.length ? `发现 ${conflicts.length} 项冲突，需处理后才能导出正式课表` : gaps.length ? `未发现冲突，但有 ${gaps.length} 个班级课时未排满` : '课表状态良好，未发现任何冲突'}</div>
          <div class="health-hero-desc">${conflicts.length
            ? `涉及 ${analysis.affectedLessonIds.length} 节课时。冲突可能由排课规则或基础数据（教师时段、场地容量、器材库存、年级上限等）调整引起；解决后系统会自动重检。`
            : gaps.length
              ? '教师、班级、场地、器材、年级适配与强度六个维度全部通过；补足未满课时后即可保存存档并打印。'
              : `教师时间、班级时间、场地时间、器材数量、年级适配与活动强度六个维度全部通过，覆盖 ${analysis.coverage.totalScheduled} 节课时。`}</div>
        </div>
        <div class="health-hero-actions">
          <button class="btn ${conflicts.length ? 'btn-primary' : 'btn-ghost'}" type="button" data-nav="scheduler">${icon('sparkles', 15)} ${conflicts.length || gaps.length ? '重新自动排课' : '自动排课'}</button>
          ${gaps.length ? `<button class="btn btn-ghost" type="button" data-nav="scheduler">${icon('plus', 15)} 补排未满课时</button>` : ''}
          <button class="btn btn-ghost" type="button" id="conf-snapshot">${icon('save', 15)} 保存课表存档</button>
        </div>
      </section>

      <div class="conf-grid">
        <div class="conf-main">
          <div class="conf-filter" role="tablist" aria-label="按维度筛选">
            ${filterDefs.map((f) => `<button class="filter-chip ${activeFilter === f.key ? 'active' : ''}" type="button" data-filter="${f.key}">${esc(f.label)}<span class="n">${f.count}</span></button>`).join('')}
          </div>

          ${cardsHtml ? `<div class="conf-list" style="display:flex;flex-direction:column;gap:10px">${cardsHtml}</div>` : ''}

          ${emptyFiltered && conflicts.length === 0 ? `<div class="card card-pad conf-empty">
            <div class="conf-empty-icon">${icon('check', 26)}</div>
            <div class="conf-empty-title">${gaps.length ? '六个维度全部通过，没有冲突' : '太棒了，当前课表零冲突'}</div>
            <div class="conf-empty-desc">${gaps.length ? '剩余待办是补足未排满的课时，请查看下方的班级清单。' : '可以放心在「周课表」中导出 CSV 或打印课表；每次调整后这里都会自动重检。'}</div>
            <div class="empty-action"><button class="btn btn-soft" type="button" data-nav="timetable">${icon('calendar', 15)} 查看周课表</button><button class="btn btn-ghost" type="button" data-nav="scheduler">${icon('sparkles', 15)} 自动排课</button></div>
          </div>` : ''}
          ${emptyFiltered && conflicts.length > 0 ? `<div class="card card-pad">${emptyState('shield', '该维度没有冲突', activeFilter === 'all' ? '' : '切换到其他维度或“全部”查看其余问题。')}</div>` : ''}

          ${filteredGaps ? gapsHtml : ''}
          ${activeFilter !== 'all' && activeFilter !== 'hours' && gaps.length > 0 ? `<div class="muted" style="font-size:12px">另有 ${gaps.length} 个班级课时未排满，切换到“全部”或“课时”查看。</div>` : ''}
        </div>

        <aside class="conf-side">
          <section class="card card-pad">
            <div class="card-head" style="margin-bottom:6px">
              <div>
                <div class="card-title">${icon('shield', 17)} 六大维度体检</div>
                <div class="card-sub">点击任一维度可筛选左侧问题</div>
              </div>
              <span class="badge ${totalIssues === 0 ? 'badge-ok' : 'badge-danger'}">${totalIssues === 0 ? '全部通过' : `${totalIssues} 项待办`}</span>
            </div>
            <div class="dim-list">${dimListHtml}</div>
          </section>
          <section class="card card-pad">
            <div class="card-head" style="margin-bottom:8px">
              <div>
                <div class="card-title">${icon('lightbulb', 17)} 处理建议</div>
                <div class="card-sub">常见冲突的推荐处理方式</div>
              </div>
            </div>
            <div class="tip-list">
              <div class="tip-item"><span class="tip-num">1</span><span>规则或基础数据调整后已有课表不会自动重排，点击“重新自动排课”可一键修复大多数冲突。</span></div>
              <div class="tip-item"><span class="tip-num">2</span><span>局部问题可点“编辑课时”改时段、教师或场地；存在冲突的修改会被拦截并说明原因。</span></div>
              <div class="tip-item"><span class="tip-num">3</span><span>器材冲突可减少同时段开班数、调整项目配比，或在基础数据中补充器材库存。</span></div>
              <div class="tip-item"><span class="tip-num">4</span><span>年级适配与强度冲突：检查项目适用年级、年级高强度上限与周负荷上限是否被调得过紧。</span></div>
            </div>
          </section>
        </aside>
      </div>
    </div>`;

  // 事件
  root.querySelectorAll('[data-filter]').forEach((btn) => btn.addEventListener('click', () => {
    state.conflictFilter = btn.dataset.filter;
    renderView();
  }));
  root.querySelectorAll('[data-filter-key]').forEach((row) => {
    const apply = () => {
      state.conflictFilter = row.dataset.filterKey;
      renderView();
    };
    row.addEventListener('click', apply);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); apply(); } });
  });
  root.querySelector('#conf-snapshot').addEventListener('click', () => openSnapshotModal());
  root.querySelectorAll('[data-conf-lesson]').forEach((el) => el.addEventListener('click', async () => {
    const { openLessonDetail } = await import('../lesson-dialogs.js');
    openLessonDetail(el.dataset.confLesson);
  }));
  root.querySelectorAll('[data-conf-locate]').forEach((el) => el.addEventListener('click', () => {
    const lesson = state.data.lessons.find((l) => l.id === el.dataset.confLocate);
    if (lesson) locateLesson(lesson);
  }));
  root.querySelectorAll('[data-conf-edit]').forEach((el) => el.addEventListener('click', () => {
    const lesson = state.data.lessons.find((l) => l.id === el.dataset.confEdit);
    if (lesson) openLessonForm({ lesson });
  }));
  root.querySelectorAll('[data-gap-class]').forEach((el) => el.addEventListener('click', () => {
    navigate('timetable', { scheduleView: { type: 'class', id: el.dataset.gapClass }, highlightLessonId: null });
  }));
}
