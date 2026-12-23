import { activityVenueTypes } from '/shared/utils.js';
import {
  api, confirmDialog, currentLessons, currentRules, emptyState, esc, getActivity, getClass, getGrade,
  getRequiredHours, getSemester, icon, refreshAll, renderView, ruleSummaryChips, showApiError, state, toast, navigate,
} from '../core.js';

function computeReadiness() {
  const sem = getSemester();
  const rules = currentRules();
  const data = state.data;
  const activeClasses = data.classes.filter((c) => c.enabled !== false);
  const activeTeachers = data.teachers.filter((t) => t.enabled !== false);
  const activeVenues = data.venues.filter((v) => v.enabled !== false);
  const activeActivities = data.activities.filter((a) => a.enabled !== false);
  const activeEquipment = data.equipment || [];
  const issues = [];

  // 班级可排性检查
  for (const cls of activeClasses) {
    const grade = getGrade(cls.gradeId);
    if (!grade) {
      issues.push(`班级「${cls.name}」未关联有效年级`);
      continue;
    }
    const required = getRequiredHours(cls, grade);
    const maxByDays = sem.daysPerWeek * Math.max(1, Number(rules.maxDailyPePerClass) || 1);
    if (required > maxByDays) {
      issues.push(`${cls.name} 每周 ${required} 节，超过 ${sem.daysPerWeek} 天 × 每天 ${rules.maxDailyPePerClass} 节的上限`);
      continue;
    }
    const eligible = activeActivities.filter((a) => {
      const level = Number(grade.level);
      if (level < Number(a.minGrade ?? 1) || level > Number(a.maxGrade ?? 12)) return false;
      const types = activityVenueTypes(a);
      const hasVenue = activeVenues.some((v) => types.includes(v.type) && Number(v.capacity) >= Number(cls.studentCount || 0));
      const hasTeacher = activeTeachers.some((t) => {
        if (rules.requireSpecialty) {
          const ids = t.activityIds || [];
          if (ids.length > 0 && !ids.includes(a.id)) return false;
        }
        const lim = Number(t.maxWeeklyPeriods);
        return !Number.isFinite(lim) || lim > 0;
      });
      return hasVenue && hasTeacher;
    });
    if (eligible.length === 0) issues.push(`${cls.name} 没有同时满足年级适配、师资与场地条件的项目`);
  }

  const items = [];
  items.push({
    key: 'classes',
    title: '班级与每周课时',
    iconName: 'graduation',
    status: issues.length === 0 ? 'ok' : 'bad',
    badge: issues.length === 0 ? '通过' : `${issues.length} 项待处理`,
    desc: issues.length === 0
      ? `${activeClasses.length} 个班级均已设置年级与周课时，按当前规则均可排满`
      : issues.slice(0, 2).join('；') + (issues.length > 2 ? ` 等 ${issues.length} 项` : ''),
  });

  // 教师资源
  let teacherCoverageIssue = '';
  if (activeTeachers.length === 0) teacherCoverageIssue = '没有启用的体育教师';
  else {
    const uncovered = activeActivities.filter((a) => !activeTeachers.some((t) => {
      const ids = t.activityIds || [];
      return rules.requireSpecialty ? (ids.length === 0 || ids.includes(a.id)) : true;
    }));
    if (rules.requireSpecialty && uncovered.length > 0) teacherCoverageIssue = `${uncovered.map((a) => `《${a.name}》`).join('、')} 缺少登记专长的教师`;
  }
  const teacherWeekCapacity = activeTeachers.reduce((sum, t) => sum + (Number(t.maxWeeklyPeriods) || 0), 0);
  items.push({
    key: 'teachers',
    title: '教师资源与专长',
    iconName: 'users',
    status: activeTeachers.length === 0 ? 'bad' : teacherCoverageIssue ? 'warn' : 'ok',
    badge: activeTeachers.length === 0 ? '缺少教师' : teacherCoverageIssue ? '需关注' : '通过',
    desc: activeTeachers.length === 0
      ? '请先在「基础数据 → 教师」中添加体育教师'
      : teacherCoverageIssue || `${activeTeachers.length} 位启用教师，周课时容量合计 ${teacherWeekCapacity} 节；${rules.requireSpecialty ? '按专长严格匹配' : '优先匹配专长教师'}`,
  });

  // 场地资源
  const venueTypeSet = new Set(activeVenues.map((v) => v.type));
  const noVenueActs = activeActivities.filter((a) => !activityVenueTypes(a).some((t) => venueTypeSet.has(t)));
  items.push({
    key: 'venues',
    title: '场地类型与容量',
    iconName: 'mapPin',
    status: activeVenues.length === 0 || noVenueActs.length > 0 ? 'bad' : 'ok',
    badge: activeVenues.length === 0 ? '缺少场地' : noVenueActs.length > 0 ? `${noVenueActs.length} 项无场地` : '通过',
    desc: activeVenues.length === 0
      ? '请先在「基础数据 → 场地」中添加场地'
      : noVenueActs.length > 0
        ? `${noVenueActs.map((a) => `《${a.name}》`).join('、')} 找不到匹配类型的启用场地`
        : `${activeVenues.length} 块启用场地，覆盖 ${venueTypeSet.size} 种类型，可容纳各班人数`,
  });

  // 器材
  const problemEq = [];
  for (const act of activeActivities) {
    for (const req of act.equipment || []) {
      const eq = activeEquipment.find((e) => e.id === req.equipmentId);
      if (!eq) problemEq.push(`《${act.name}》引用了已删除的器材`);
      else if (Number(eq.quantity) < 1) problemEq.push(`《${act.name}》所需「${eq.name}」库存为 0`);
    }
  }
  items.push({
    key: 'equipment',
    title: '器材库存',
    iconName: 'box',
    status: problemEq.length > 0 ? 'warn' : 'ok',
    badge: problemEq.length > 0 ? `${problemEq.length} 项提醒` : '通过',
    desc: problemEq.length > 0
      ? [...new Set(problemEq)].slice(0, 2).join('；') + '，可能影响项目排入'
      : `${activeEquipment.length} 类器材已登记库存，将在排课时按同时段需求校验`,
  });

  // 当前课表
  const lessons = currentLessons(sem.id);
  const analysis = state.analysis;
  const conflicts = analysis?.conflictCount || 0;
  const gaps = analysis?.coverage?.incompleteClasses || 0;
  items.push({
    key: 'current',
    title: '当前课表状态',
    iconName: 'calendar',
    status: conflicts > 0 ? 'warn' : 'ok',
    badge: conflicts > 0 ? `${conflicts} 项冲突` : lessons.length ? '状态良好' : '尚未排课',
    desc: !lessons.length
      ? '当前学期还没有课时，建议选择「重新排全部」'
      : conflicts > 0
        ? `当前有 ${conflicts} 项冲突${gaps ? `、${gaps} 个班级未排满` : ''}；重新排全部可自动修复，补排前需先解决冲突`
        : gaps > 0
          ? `已有 ${lessons.length} 节课时且无冲突，但有 ${gaps} 个班级未排满，可选择「仅补排未满课时」`
          : `已有 ${lessons.length} 节课时，零冲突且全部班级已排满`,
  });

  const blocking = activeClasses.length === 0 || activeTeachers.length === 0 || activeVenues.length === 0 || activeActivities.length === 0 || issues.length > 0;
  return { items, blocking, blockingReason: activeClasses.length === 0 ? '请先在基础数据中添加班级' : activeTeachers.length === 0 ? '请先在基础数据中添加体育教师' : activeVenues.length === 0 ? '请先在基础数据中添加场地' : activeActivities.length === 0 ? '请先在基础数据中配置体育项目' : issues[0] || '' };
}

function reportHtml(report) {
  if (!report) return '';
  if (report.success) {
    const stats = report.stats || {};
    const lessons = report.lessons || [];
    const total = stats.totalRequired ?? lessons.length;
    const byClass = stats.byClass || [];
    const classesHtml = byClass
      .map((c) => {
        const p = c.required > 0 ? Math.min(100, Math.round((c.scheduled / c.required) * 100)) : 100;
        return `<div class="report-class-row">
          <span class="report-class-name" title="${esc(c.className)}">${esc(c.className)}</span>
          <div class="bar"><div class="bar-fill" style="width:${p}%"></div></div>
          <span class="report-class-count">${c.scheduled}/${c.required} 节</span>
        </div>`;
      })
      .join('');
    return `<section class="card report-card" id="sched-report">
      <div class="report-head ok">
        <div class="report-badge">${icon('check', 22)}</div>
        <div>
          <div class="report-title">${report.mode === 'fill' ? '自动补排完成' : '自动排课完成'}，已写入课表</div>
          <div class="report-sub">${esc(report.message || '')}</div>
        </div>
      </div>
      <div class="report-body">
        <div class="report-stats">
          <div class="report-stat"><div class="report-stat-num green">${report.addedCount ?? stats.newlyPlaced ?? 0}</div><div class="report-stat-label">${report.mode === 'fill' ? '本次补排课时' : '新排入课时'}</div></div>
          <div class="report-stat"><div class="report-stat-num">${lessons.length}<span style="font-size:12px;color:var(--ink-3);font-weight:600"> / ${total}</span></div><div class="report-stat-label">当前课表 / 应排课时</div></div>
          <div class="report-stat"><div class="report-stat-num">${stats.firstPeriodCount ?? 0}</div><div class="report-stat-label">排在第 1 节的课时</div></div>
          <div class="report-stat"><div class="report-stat-num">${stats.elapsedMs ?? 0}<span style="font-size:12px;color:var(--ink-3);font-weight:600"> ms</span></div><div class="report-stat-label">耗时 · 第 ${stats.attempts ?? 1} 次尝试</div></div>
        </div>
        <div class="card-title" style="font-size:13px">${icon('graduation', 15)} 各班排课结果</div>
        <div class="report-classes">${classesHtml || '<span class="muted">暂无班级</span>'}</div>
        <div class="chip-list" style="margin-top:10px">
          <span class="badge badge-ok">${icon('check', 12)} 年级适配通过</span>
          <span class="badge badge-ok">${icon('check', 12)} 活动强度与频次达标</span>
          <span class="badge badge-ok">${icon('check', 12)} 教师 / 班级 / 场地无时间冲突</span>
          <span class="badge badge-ok">${icon('check', 12)} 器材同时段需求未超库存</span>
          <span class="badge badge-neutral">随机种子 ${stats.seed ?? '—'}（同数据可复现）</span>
        </div>
        <div class="report-actions">
          <button class="btn btn-primary" type="button" data-nav="timetable">${icon('calendar', 15)} 查看生成的课表 ${icon('arrowRight', 14)}</button>
          <button class="btn btn-ghost" type="button" data-nav="records">${icon('save', 15)} 保存为课表存档</button>
          <button class="btn btn-ghost" type="button" id="sched-goto-rules">${icon('sliders', 15)} 查看排课规则</button>
        </div>
      </div>
    </section>`;
  }
  const unscheduled = report.unscheduled || [];
  const diagnostics = report.diagnostics || [];
  return `<section class="card report-card" id="sched-report">
    <div class="report-head fail">
      <div class="report-badge">${icon('alert', 22)}</div>
      <div>
        <div class="report-title">未能完成排课，当前课表未被修改</div>
        <div class="report-sub">${esc(report.message || '请根据下方原因调整后重试。')}</div>
      </div>
    </div>
    <div class="report-body">
      ${unscheduled.length ? `<div class="card-title" style="font-size:13px;margin-bottom:4px">${icon('list', 15)} 未排入的课时（${unscheduled.length} 项）</div>
        <div class="fail-list">${unscheduled.map((u) => `<div class="fail-item"><b>${esc(u.className)}${u.gradeName ? `（${esc(u.gradeName)}）` : ''}${u.count ? ` · ${u.count} 节` : ''}：</b>${esc(u.reason)}</div>`).join('')}</div>` : ''}
      ${diagnostics.length ? `<div class="card-title" style="font-size:13px;margin:14px 0 2px">${icon('lightbulb', 15)} 调整建议</div>
        <ul class="diag-list">${diagnostics.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}
      <div class="report-actions">
        <button class="btn btn-primary" type="button" id="sched-retry">${icon('refresh', 15)} 重新尝试</button>
        <button class="btn btn-ghost" type="button" data-nav="rules">${icon('sliders', 15)} 调整排课规则</button>
        <button class="btn btn-ghost" type="button" data-nav="data">${icon('database', 15)} 检查基础数据</button>
      </div>
    </div>
  </section>`;
}

export function renderScheduler(root) {
  const sem = getSemester();
  if (!sem) return;
  const rules = currentRules();
  const lessons = currentLessons(sem.id);
  const analysis = state.analysis;
  const gaps = analysis.coverage.incompleteClasses;
  const { items, blocking, blockingReason } = computeReadiness();
  const mode = state.autoMode || 'replace';
  const report = state.lastAutoReport || null;
  const days = sem.daysPerWeek;

  root.innerHTML = `
    <div class="view-enter scheduler">
      <div class="sched-layout">
        <div class="sched-main">
          <section class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">${icon('shield', 17)} 排课前检查</div>
                <div class="card-sub">系统会先核对班级、师资、场地、器材与当前课表状态，再开始计算</div>
              </div>
              <span class="badge ${blocking ? 'badge-danger' : 'badge-ok'}">${blocking ? `${items.filter((i) => i.status === 'bad').length || 1} 项需先处理` : '可以开始排课'}</span>
            </div>
            <div class="readiness-grid">
              ${items.map((it) => `<div class="readiness-item ${it.status === 'ok' ? 'ok' : it.status === 'warn' ? 'warn' : 'bad'}">
                <div class="readiness-icon">${icon(it.status === 'ok' ? 'check' : it.status === 'warn' ? 'alert' : 'x', 14)}</div>
                <div class="readiness-main">
                  <div class="readiness-title">${esc(it.title)}<span class="badge ${it.status === 'ok' ? 'badge-ok' : it.status === 'warn' ? 'badge-warn' : 'badge-danger'}" style="font-size:10px;padding:1px 6px">${esc(it.badge)}</span></div>
                  <div class="readiness-desc">${esc(it.desc)}</div>
                </div>
              </div>`).join('')}
            </div>
            ${blocking ? `<div class="banner banner-danger" style="margin-top:11px"><span class="banner-icon">${icon('alert', 16)}</span><div class="banner-main"><div class="banner-title">暂时无法排课</div><div class="banner-desc">${esc(blockingReason)}。请先到「基础数据」修复后再试。</div></div><div class="banner-actions"><button class="btn btn-danger btn-sm" type="button" data-nav="data">前往基础数据</button></div></div>` : ''}
          </section>

          <section class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">${icon('sliders', 17)} 选择排课方式</div>
                <div class="card-sub">当前学期：${esc(sem.name)} · 每周 ${days} 天 × 每天 ${sem.periods.length} 节</div>
              </div>
            </div>
            <div class="mode-grid">
              <label class="mode-card">
                <input type="radio" name="sched-mode" value="replace" ${mode === 'replace' ? 'checked' : ''} ${blocking ? 'disabled' : ''} />
                <div class="mode-title">${icon('refresh', 15)} 重新排全部 <span class="badge badge-brand" style="font-size:10px;padding:1px 6px">推荐</span></div>
                <div class="mode-desc">按当前规则与基础数据，为所有班级重新生成完整课表${lessons.length ? `，将替换现有 ${lessons.length} 节课时` : ''}。适合首次排课或大范围调整。</div>
              </label>
              <label class="mode-card">
                <input type="radio" name="sched-mode" value="fill" ${mode === 'fill' ? 'checked' : ''} ${blocking ? 'disabled' : ''} />
                <div class="mode-title">${icon('plus', 15)} 仅补排未满课时 ${analysis.conflictCount > 0 ? '<span class="badge badge-danger" style="font-size:10px;padding:1px 6px">当前有冲突</span>' : ''}</div>
                <div class="mode-desc">保留现有 ${lessons.length} 节课时与手动调整，只为未达周课时的班级补排。当前课表有冲突时需先解决冲突或改用“重新排全部”。</div>
              </label>
            </div>
            <div class="rule-summary">
              ${ruleSummaryChips(rules)}
              <span class="spacer"></span>
              <button class="link-btn" type="button" data-nav="rules">${icon('sliders', 13)} 调整规则</button>
            </div>
            <div class="sched-cta">
              <button class="btn btn-primary btn-lg" type="button" id="sched-run" ${blocking ? 'disabled' : ''}>${icon('sparkles', 18)} 开始智能排课</button>
              <div class="sched-note">${blocking ? esc(blockingReason) : mode === 'fill' && analysis.conflictCount > 0 ? '补排前会先校验现有课表，存在冲突时不会写入任何改动。' : '排课过程完全在本机完成；若无法排满，系统会列出未排班级与原因，不会写入半成品课表。'}</div>
            </div>
            <div id="sched-running-slot"></div>
          </section>

          ${reportHtml(report)}
        </div>

        <aside class="sched-side">
          <section class="card card-pad">
            <div class="card-head" style="margin-bottom:10px">
              <div>
                <div class="card-title">${icon('zap', 17)} 排课引擎如何工作</div>
                <div class="card-sub">约束优先，再优化分布与体验</div>
              </div>
            </div>
            <div class="engine-steps">
              <div class="engine-step"><div class="engine-step-icon">1</div><div><div class="engine-step-title">年级适配筛选</div><div class="engine-step-desc">只选年级范围匹配、且有可用教师、场地与器材的项目。</div></div></div>
              <div class="engine-step"><div class="engine-step-icon">2</div><div><div class="engine-step-title">强度与频次配比</div><div class="engine-step-desc">为每班挑选多样化项目组合，满足高强度周/日上限与周负荷上限。</div></div></div>
              <div class="engine-step"><div class="engine-step-icon">3</div><div><div class="engine-step-title">约束回溯排入</div><div class="engine-step-desc">均衡分布到不同日期，优先避开第 1 节与教师超负荷，冲突时自动回溯换方案。</div></div></div>
              <div class="engine-step"><div class="engine-step-icon">4</div><div><div class="engine-step-title">全量冲突复核</div><div class="engine-step-desc">用与手动调课相同的引擎复核六个维度，全部通过才写入课表。</div></div></div>
            </div>
          </section>

          <section class="card card-pad">
            <div class="card-head" style="margin-bottom:4px">
              <div>
                <div class="card-title">${icon('calendar', 17)} 当前课表快照</div>
                <div class="card-sub">自动排课前的基线状态</div>
              </div>
            </div>
            <div class="stat-line"><span>已排课时</span><b>${lessons.length} 节</b></div>
            <div class="stat-line"><span>应排课时</span><b>${analysis.coverage.totalRequired} 节</b></div>
            <div class="stat-line"><span>当前冲突</span><b style="color:${analysis.conflictCount ? 'var(--red)' : 'var(--green)'}">${analysis.conflictCount} 项</b></div>
            <div class="stat-line"><span>未排满班级</span><b style="color:${gaps ? '#a8620d' : 'var(--green)'}">${gaps} 个</b></div>
            <div class="stat-line"><span>启用教师 / 场地</span><b>${state.data.teachers.filter((t) => t.enabled !== false).length} 位 / ${state.data.venues.filter((v) => v.enabled !== false).length} 块</b></div>
            <div style="margin-top:12px"><button class="btn btn-ghost btn-sm btn-block" type="button" data-nav="timetable">${icon('eye', 14)} 查看当前周课表</button></div>
          </section>
        </aside>
      </div>
    </div>`;

  // 绑定
  root.querySelectorAll('input[name="sched-mode"]').forEach((radio) => radio.addEventListener('change', (e) => {
    state.autoMode = e.target.value;
    renderView();
  }));

  async function runSchedule() {
    const currentMode = state.autoMode || document.querySelector('input[name="sched-mode"]:checked')?.value || 'replace';
    if (blocking) {
      toast(blockingReason, 'warning');
      return;
    }
    if (currentMode === 'replace' && lessons.length > 0) {
      const ok = await confirmDialog({
        title: '重新生成全部课时？',
        message: `将按当前规则重新排出全部 ${analysis.coverage.totalRequired} 节课时，现有 ${lessons.length} 节课时（含手动调整）会被替换。`,
        detail: '如果当前课表已经过人工微调，建议先到「存档与记录」保存一份课表存档；若排课失败，现有课表不会被修改。',
        confirmText: '重新排课',
        cancelText: '取消',
        tone: 'primary',
        iconName: 'sparkles',
      });
      if (!ok) return;
    }
    const runBtn = root.querySelector('#sched-run');
    const slot = root.querySelector('#sched-running-slot');
    const radios = root.querySelectorAll('input[name="sched-mode"]');
    if (runBtn) {
      runBtn.disabled = true;
      runBtn.innerHTML = `<span class="spinner spinner-sm spinner-light"></span> 正在计算最优课表…`;
    }
    radios.forEach((r) => { r.disabled = true; });
    if (slot) {
      slot.innerHTML = `<div class="sched-running"><span class="spinner"></span><div><div>正在为 ${state.data.classes.filter((c) => c.enabled !== false).length} 个班级匹配项目、教师、场地与器材…</div><div style="font-weight:500;font-size:12px;margin-top:2px;opacity:.85">${currentMode === 'fill' ? '保留现有课表，只为未满课时寻找合法位置' : '生成项目配比 → 均衡分布日期 → 回溯排入 → 全量复核'}</div></div></div>`;
    }
    try {
      const res = await api('POST', '/api/schedule/auto', { semesterId: sem.id, mode: currentMode });
      state.lastAutoReport = res;
      await refreshAll();
      if (res.success) {
        toast(res.message, 'success', { title: currentMode === 'fill' ? '自动补排完成' : '自动排课完成' });
        const reportEl = document.getElementById('sched-report');
        if (reportEl) reportEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else {
        toast(res.message || '未能完成排课，请查看原因', 'error', { title: '未能完成排课' });
      }
    } catch (err) {
      showApiError(err, '自动排课请求失败');
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.innerHTML = `${icon('sparkles', 18)} 开始智能排课`;
      }
      radios.forEach((r) => { r.disabled = false; });
      if (slot) slot.innerHTML = '';
      toast(err?.message || '自动排课请求失败，请稍后重试', 'error');
    }
  }

  root.querySelector('#sched-run')?.addEventListener('click', runSchedule);
  root.querySelector('#sched-retry')?.addEventListener('click', runSchedule);
  root.querySelector('#sched-goto-rules')?.addEventListener('click', () => navigate('rules'));
}
