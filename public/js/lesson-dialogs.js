import { analyzeSchedule } from '/shared/conflicts.js';
import { INTENSITY } from '/shared/constants.js';
import { activityVenueTypes, isTeacherQualified } from '/shared/utils.js';
import {
  api, closeModal, confirmDialog, conflictListHtml, currentLessons, currentRules, dayName, esc,
  getActivity, getClass, getGrade, getRequiredHours, getSemester, getTeacher, getVenue, hexToRgba,
  icon, intensityBadge, openConflictDialog, openModal, refreshAll, showApiError, state, toast,
} from './core.js';

function allTeachers() {
  return state.data.teachers || [];
}

function teacherBusy(teacher, day, period, busyLessons) {
  const slot = `${Number(day)}-${Number(period)}`;
  if ((teacher.unavailableSlots || []).includes(slot)) return true;
  return busyLessons.some((l) => l.teacherId === teacher.id && Number(l.day) === Number(day) && Number(l.period) === Number(period));
}

function venueBusy(venue, day, period, busyLessons) {
  const slot = `${Number(day)}-${Number(period)}`;
  if ((venue.unavailableSlots || []).includes(slot)) return true;
  return busyLessons.some((l) => l.venueId === venue.id && Number(l.day) === Number(day) && Number(l.period) === Number(period));
}

function previewAnalysis(candidateLesson, excludeId) {
  const sem = getSemester();
  const lessons = currentLessons().filter((l) => l.id !== excludeId);
  lessons.push(candidateLesson);
  const analysis = analyzeSchedule(state.data, sem, lessons);
  return {
    analysis,
    conflicts: analysis.conflicts.filter((c) => c.lessonIds.includes(candidateLesson.id)),
    coverage: analysis.coverage.classes.find((c) => c.classId === candidateLesson.classId) || null,
  };
}

export function lessonSummaryText(lesson) {
  const cls = getClass(lesson.classId);
  const act = getActivity(lesson.activityId);
  const t = getTeacher(lesson.teacherId);
  const v = getVenue(lesson.venueId);
  return `${dayName(lesson.day)}第${lesson.period}节 · ${cls?.name || '未知班级'} · 《${act?.name || '未知项目'}》 · ${t?.name || '未知教师'} / ${v?.name || '未知场地'}`;
}

// ---------------------------------------------------------------------------
// 课时详情
// ---------------------------------------------------------------------------
export function openLessonDetail(lessonId) {
  const lesson = state.data.lessons.find((l) => l.id === lessonId);
  if (!lesson) {
    toast('该课时已不存在，可能已被删除', 'warning');
    refreshAll();
    return;
  }
  const cls = getClass(lesson.classId);
  const grade = cls ? getGrade(cls.gradeId) : null;
  const act = getActivity(lesson.activityId);
  const teacher = getTeacher(lesson.teacherId);
  const venue = getVenue(lesson.venueId);
  const conflicts = (state.analysis?.conflicts || []).filter((c) => c.lessonIds.includes(lesson.id));
  const intensity = Number(act?.intensity) || 1;
  const load = INTENSITY[intensity]?.load ?? 1;
  const required = cls && grade ? getRequiredHours(cls, grade) : 0;
  const cov = state.analysis?.coverage?.classes.find((c) => c.classId === lesson.classId);
  const equipment = (act?.equipment || []).map((req) => {
    const eq = state.data.equipment.find((e) => e.id === req.equipmentId);
    return eq ? `${eq.name} × ${req.quantity}${eq.unit || ''}` : '未知器材';
  });
  const color = act?.color || '#2B63D9';
  const sub = lesson.substitution;
  const originalTeacher = sub ? getTeacher(sub.originalTeacherId) : null;

  const body = `
    <div class="lesson-detail-hero" style="background:${hexToRgba(color, 0.1)};border-color:${hexToRgba(color, 0.22)}">
      <div class="lesson-detail-badge" style="background:${color}">${icon('activity', 20)}</div>
      <div class="lesson-detail-hero-main">
        <div class="lesson-detail-title">${esc(act?.name || '未知项目')}</div>
        <div class="lesson-detail-sub">${esc(dayName(lesson.day))} 第${lesson.period}节 · ${esc(cls?.name || '未知班级')}${grade ? `（${esc(grade.name)}）` : ''}</div>
      </div>
      <div class="lesson-detail-tags">${intensityBadge(intensity)}<span class="badge badge-neutral">负荷 ${load} 分</span>${sub ? '<span class="badge badge-warn">代课中</span>' : ''}</div>
    </div>
    ${conflicts.length ? `<div class="preview-panel preview-bad" style="margin-top:12px"><div class="preview-head">${icon('alert', 15)} 这节课目前涉及 ${conflicts.length} 项冲突，请调整</div>${conflictListHtml(conflicts)}</div>` : ''}
    <div class="lesson-detail-grid">
      <div class="detail-tile">
        <div class="detail-tile-label">${icon('users', 13)} 授课教师</div>
        <div class="detail-tile-value">${esc(teacher?.name || '未知教师')}${sub ? ' <span class="badge badge-warn" style="vertical-align:1px">代课</span>' : ''}</div>
        <div class="detail-tile-sub">${sub ? `原教师：${esc(originalTeacher?.name || '未知')} · ${esc(sub.reason || '临时替换')}` : esc(teacher?.title || '体育教师')}</div>
      </div>
      <div class="detail-tile">
        <div class="detail-tile-label">${icon('mapPin', 13)} 上课场地</div>
        <div class="detail-tile-value">${esc(venue?.name || '未知场地')}</div>
        <div class="detail-tile-sub">${esc(venue?.type || '')} · 容量 ${venue?.capacity ?? '—'} 人 · 班级 ${cls?.studentCount ?? '—'} 人</div>
      </div>
      <div class="detail-tile">
        <div class="detail-tile-label">${icon('clock', 13)} 班级周课时</div>
        <div class="detail-tile-value">${cov ? `${cov.scheduled} / ${cov.required} 节` : `${required} 节`}</div>
        <div class="detail-tile-sub">${cov && cov.missing > 0 ? `还差 ${cov.missing} 节达到每周课时` : '已达到每周课时'}</div>
      </div>
      <div class="detail-tile">
        <div class="detail-tile-label">${icon('box', 13)} 所需器材</div>
        <div class="detail-tile-value" style="font-size:12.5px">${equipment.length ? esc(equipment.join('、')) : '无需器材'}</div>
        <div class="detail-tile-sub">${esc(act?.category || '')} · 适用 ${act?.minGrade ?? 1}–${act?.maxGrade ?? 12} 年级</div>
      </div>
    </div>
    ${act?.description ? `<div class="lesson-detail-desc">${icon('info', 14)} <span>${esc(act.description)}</span></div>` : ''}
    ${lesson.note ? `<div class="lesson-detail-note"><b>备注：</b>${esc(lesson.note)}</div>` : ''}`;

  const footer = `
    <div class="foot-left"><button class="btn btn-danger-soft btn-sm" type="button" id="ld-delete">${icon('trash', 14)} 删除课时</button></div>
    <button class="btn btn-ghost" type="button" data-modal-close>关闭</button>
    <button class="btn btn-soft" type="button" id="ld-swap">${icon('swap', 15)} 调课互换</button>
    <button class="btn btn-soft" type="button" id="ld-sub">${icon('userSwap', 15)} 临时替换教师</button>
    <button class="btn btn-primary" type="button" id="ld-edit">${icon('edit', 15)} 编辑课时</button>`;

  openModal({
    title: '课时详情',
    subtitle: '查看安排、发起调课或调整任一字段',
    iconName: 'calendar',
    size: 'lg',
    body,
    footer,
    onMount: ({ footer: footerEl }) => {
      footerEl.querySelector('#ld-edit').addEventListener('click', () => {
        closeModal();
        openLessonForm({ lesson });
      });
      footerEl.querySelector('#ld-swap').addEventListener('click', () => {
        closeModal();
        openAdjustModal({ tab: 'swap', lessonId: lesson.id });
      });
      footerEl.querySelector('#ld-sub').addEventListener('click', () => {
        closeModal();
        openAdjustModal({ tab: 'substitute', fromTeacherId: sub?.originalTeacherId || lesson.teacherId, selectedLessonId: lesson.id });
      });
      footerEl.querySelector('#ld-delete').addEventListener('click', () => {
        closeModal();
        deleteLessonFlow(lesson);
      });
    },
  });
}

export async function deleteLessonFlow(lesson) {
  const cls = getClass(lesson.classId);
  const cov = state.analysis?.coverage?.classes.find((c) => c.classId === lesson.classId);
  const gapAfter = cov ? cov.missing + 1 : 1;
  const ok = await confirmDialog({
    title: '删除这节课时？',
    message: `将删除 ${lessonSummaryText(lesson)}。`,
    detail: `删除后，${cls?.name || '该班级'} 将还差 ${gapAfter} 节达到每周课时；操作会记录到「存档与记录」，但不会自动补回。`,
    confirmText: '确认删除',
    cancelText: '保留课时',
    tone: 'danger',
    iconName: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api('DELETE', `/api/lessons/${lesson.id}`);
    await refreshAll();
    const hasGap = (res.analysis?.coverage?.classes || []).some((c) => c.classId === lesson.classId && c.missing > 0);
    toast(res.message, hasGap ? 'warning' : 'success', { title: hasGap ? '课时已删除，注意课时缺口' : '课时已删除' });
  } catch (err) {
    showApiError(err, '删除课时失败');
  }
}

// ---------------------------------------------------------------------------
// 新增 / 编辑课时（带实时冲突预览）
// ---------------------------------------------------------------------------
export function openLessonForm({ lesson = null, defaults = {}, onSaved = null } = {}) {
  const sem = getSemester();
  if (!sem) return toast('请先选择学期', 'warning');
  const editing = Boolean(lesson);
  const previewId = lesson?.id || '__preview_new__';
  const rules = currentRules();
  const form = {
    classId: lesson?.classId || defaults.classId || state.data.classes.find((c) => c.enabled !== false)?.id || '',
    activityId: lesson?.activityId || defaults.activityId || '',
    teacherId: lesson?.teacherId || defaults.teacherId || '',
    venueId: lesson?.venueId || defaults.venueId || '',
    day: Number(lesson?.day || defaults.day || 1),
    period: Number(lesson?.period || defaults.period || 2),
    note: lesson?.note || '',
  };

  const getCls = () => getClass(form.classId);
  const getGradeOfForm = () => {
    const c = getCls();
    return c ? getGrade(c.gradeId) : null;
  };

  function allowedActivities() {
    const cls = getCls();
    const grade = cls ? getGrade(cls.gradeId) : null;
    if (!grade) return [];
    return state.data.activities.filter((a) => {
      if (a.id === lesson?.activityId) return true;
      if (a.enabled === false) return false;
      return Number(grade.level) >= Number(a.minGrade ?? 1) && Number(grade.level) <= Number(a.maxGrade ?? 12);
    });
  }

  function allowedTeachers() {
    const list = state.data.teachers.filter((t) => t.enabled !== false || t.id === lesson?.teacherId);
    return list;
  }

  function teacherOptions() {
    const actId = form.activityId;
    const base = allowedTeachers();
    const qualified = base.filter((t) => isTeacherQualified(t, actId));
    const others = rules.requireSpecialty ? [] : base.filter((t) => !isTeacherQualified(t, actId));
    return { qualified, others: others.filter((t) => t.id !== lesson?.teacherId) };
  }

  function matchingVenues() {
    const act = getActivity(form.activityId);
    const cls = getCls();
    if (!act || !cls || !act) return [];
    const types = activityVenueTypes(act);
    return state.data.venues.filter((v) => {
      if (v.enabled === false && v.id !== lesson?.venueId) return false;
      if (v.id === lesson?.venueId && (types.includes(v.type) || true)) {
        // 当前场地若仍匹配则正常参与；不匹配时也保留在列表中供用户看到
      }
      return types.includes(v.type) && Number(v.capacity) >= Number(cls.studentCount || 0);
    });
  }

  function pickResources({ keepTeacher = false, keepVenue = false } = {}) {
    const act = getActivity(form.activityId);
    const cls = getCls();
    if (!act || !cls) return;
    const busy = currentLessons().filter((l) => l.id !== lesson?.id);
    const tOpts = teacherOptions();
    const tPool = [...tOpts.qualified, ...tOpts.others.filter((t) => !tOpts.qualified.some((q) => q.id === t.id))];
    if (!keepTeacher || !tPool.some((t) => t.id === form.teacherId)) {
      const chosen = tPool.find((t) => !teacherBusy(t, form.day, form.period, busy)) || tPool[0];
      form.teacherId = chosen?.id || '';
    }
    const types = activityVenueTypes(act);
    const vPool = state.data.venues
      .filter((v) => v.enabled !== false && types.includes(v.type) && Number(v.capacity) >= Number(cls.studentCount || 0))
      .sort((a, b) => (types.indexOf(a.type) - types.indexOf(b.type)) || (Number(a.capacity) - Number(b.capacity)));
    if (!keepVenue || !vPool.some((v) => v.id === form.venueId)) {
      const chosen = vPool.find((v) => !venueBusy(v, form.day, form.period, busy)) || vPool[0];
      form.venueId = chosen?.id || '';
    }
  }

  function normalizeSelection() {
    const acts = allowedActivities();
    if (!acts.some((a) => a.id === form.activityId)) form.activityId = acts[0]?.id || '';
  }

  if (!editing) {
    // 初始默认：保留外部指定的教师/场地（例如从教师或场地视图点空白格添加）
    normalizeSelection();
    const keepTeacher = Boolean(defaults.teacherId && allowedTeachers().some((t) => t.id === defaults.teacherId));
    const act = getActivity(form.activityId);
    const types = act ? activityVenueTypes(act) : [];
    const keepVenue = Boolean(defaults.venueId && state.data.venues.some((v) => v.id === defaults.venueId && types.includes(v.type)));
    pickResources({ keepTeacher, keepVenue });
  }

  let preview = { status: 'pending', conflicts: [], message: '' };
  let saving = false;

  const modal = openModal({
    title: editing ? '编辑课时' : '新增课时',
    subtitle: editing ? '修改任一字段都会即时重新检测冲突，存在冲突时无法保存' : '系统已按年级适配、场地类型与容量筛选可选项目与场地',
    iconName: editing ? 'edit' : 'plus',
    size: 'lg',
    body: '',
    footer: `
      <span class="foot-note" id="lf-foot-note">${editing ? '修改后将自动记录操作日志' : '保存后自动记录操作日志'}</span>
      <button class="btn btn-ghost" type="button" data-modal-close>取消</button>
      <button class="btn btn-primary" type="button" id="lf-save">${icon('save', 15)} ${editing ? '保存修改' : '添加课时'}</button>`,
    onMount: ({ body, footer }) => {
      const saveBtn = footer.querySelector('#lf-save');
      const footNote = footer.querySelector('#lf-foot-note');

      function renderSelects() {
        const semNow = getSemester();
        const cls = getCls();
        const grade = cls ? getGrade(cls.gradeId) : null;
        const acts = allowedActivities();
        const act = getActivity(form.activityId);
        const classes = state.data.classes.filter((c) => c.enabled !== false || c.id === lesson?.classId);
        if (!classes.some((c) => c.id === form.classId) && classes[0]) form.classId = classes[0].id;

        const classOpts = classes.map((c) => `<option value="${c.id}" ${c.id === form.classId ? 'selected' : ''}>${esc(c.name)}${c.enabled === false ? '（已停用）' : ''}</option>`).join('');
        const actOpts = acts.length
          ? acts.map((a) => {
              const fit = grade && Number(grade.level) >= Number(a.minGrade ?? 1) && Number(grade.level) <= Number(a.maxGrade ?? 12);
              return `<option value="${a.id}" ${a.id === form.activityId ? 'selected' : ''}>${esc(a.name)} · ${INTENSITY[Number(a.intensity) || 1].short}强度${fit ? '' : '（不适配当前年级）'}</option>`;
            }).join('')
          : '<option value="">当前年级没有可选项目</option>';

        const tOpts = teacherOptions();
        const optT = (t) => `<option value="${t.id}" ${t.id === form.teacherId ? 'selected' : ''}>${esc(t.name)}${t.title ? `（${esc(t.title)}）` : ''}${isTeacherQualified(t, form.activityId) ? ' · 擅长' : ''}${t.enabled === false ? ' · 已停用' : ''}</option>`;
        let teacherOpts = '';
        if (tOpts.qualified.length) teacherOpts += `<optgroup label="擅长该项目（优先）">${tOpts.qualified.map(optT).join('')}</optgroup>`;
        if (tOpts.others.length) teacherOpts += `<optgroup label="其他教师（规则不强制专长）">${tOpts.others.map(optT).join('')}</optgroup>`;
        // 已选教师若不在列表中（如规则变更后不匹配），仍列出以便预览提示
        if (form.teacherId && !teacherOpts.includes(`value="${form.teacherId}"`)) {
          const t = getTeacher(form.teacherId);
          if (t) teacherOpts = `<optgroup label="当前教师">${optT(t)}</optgroup>` + teacherOpts;
        }

        const vList = matchingVenues();
        const currentV = getVenue(form.venueId);
        const currentVMatch = currentV && act && vList.some((v) => v.id === currentV.id);
        let venueOpts = vList.length
          ? vList.map((v) => `<option value="${v.id}" ${v.id === form.venueId ? 'selected' : ''}>${esc(v.name)} · ${esc(v.type)} · 容纳 ${v.capacity} 人${v.enabled === false ? '（已停用）' : ''}</option>`).join('')
          : `<option value="">没有匹配的场地（类型/容量不足）</option>`;
        if (form.venueId && !currentVMatch && currentV) {
          venueOpts = `<optgroup label="当前场地（与项目或人数不匹配）"><option value="${currentV.id}" selected>${esc(currentV.name)} · ${esc(currentV.type)} · 容纳 ${currentV.capacity} 人</option></optgroup>` + venueOpts;
        }
        if (!editing && form.venueId && !vList.some((v) => v.id === form.venueId) && currentV) {
          form.venueId = currentV.id;
        }

        const dayOpts = Array.from({ length: semNow.daysPerWeek }, (_, i) => i + 1)
          .map((d) => `<option value="${d}" ${d === Number(form.day) ? 'selected' : ''}>${dayName(d)}</option>`).join('');
        const periodOpts = semNow.periods.map((p, i) => {
          const idx = i + 1;
          return `<option value="${idx}" ${idx === Number(form.period) ? 'selected' : ''}>${esc(p.label)}${p.start ? `（${p.start}–${p.end}）` : ''}</option>`;
        }).join('');

        const intensity = Number(act?.intensity) || 1;
        const clsCovBefore = state.analysis?.coverage?.classes.find((c) => c.classId === form.classId);
        const required = cls && grade ? getRequiredHours(cls, grade) : 0;

        body.innerHTML = `
          <div class="lf-topline">
            ${intensityBadge(intensity)}
            <span class="badge badge-neutral">负荷 ${INTENSITY[intensity].load} 分</span>
            <span class="badge badge-neutral">${esc(grade?.name || '未设置年级')} · 每周 ${required} 节</span>
            ${clsCovBefore ? `<span class="badge ${clsCovBefore.missing > 0 ? 'badge-warn' : 'badge-ok'}">当前已排 ${clsCovBefore.scheduled} / ${clsCovBefore.required} 节</span>` : ''}
          </div>
          <div class="form-grid">
            <div class="field">
              <label class="field-label" for="lf-class">班级 <span class="req">*</span></label>
              <select class="select" id="lf-class">${classOpts}</select>
            </div>
            <div class="field">
              <label class="field-label" for="lf-activity">体育项目 <span class="req">*</span></label>
              <select class="select" id="lf-activity">${actOpts}</select>
              <div class="field-hint">${grade ? `已按 ${esc(grade.name)} 适配筛选：${acts.filter((a) => Number(grade.level) >= Number(a.minGrade ?? 1) && Number(grade.level) <= Number(a.maxGrade ?? 12)).length} 个项目可选` : '请先为班级设置年级'}</div>
            </div>
            <div class="field">
              <label class="field-label" for="lf-teacher">授课教师 <span class="req">*</span></label>
              <select class="select" id="lf-teacher">${teacherOpts || '<option value="">暂无可选教师</option>'}</select>
              <div class="field-hint">${rules.requireSpecialty ? '当前规则要求教师须任教擅长项目' : '优先推荐擅长该项目的教师，并避开已有课的时段'}</div>
            </div>
            <div class="field">
              <label class="field-label" for="lf-venue">上课场地 <span class="req">*</span></label>
              <select class="select" id="lf-venue">${venueOpts}</select>
              <div class="field-hint">${act ? `匹配场地类型：${esc(activityVenueTypes(act).join(' / '))}，容量需 ≥ ${cls?.studentCount ?? '—'} 人` : ''}</div>
            </div>
            <div class="field">
              <label class="field-label" for="lf-day">星期 <span class="req">*</span></label>
              <select class="select" id="lf-day">${dayOpts}</select>
            </div>
            <div class="field">
              <label class="field-label" for="lf-period">节次 <span class="req">*</span></label>
              <select class="select" id="lf-period">${periodOpts}</select>
            </div>
            <div class="field span-full">
              <label class="field-label" for="lf-note">备注 <span class="muted" style="font-weight:400">（选填，最多 200 字）</span></label>
              <textarea class="textarea" id="lf-note" maxlength="200" placeholder="例如：室外课，遇雨天改至综合体育馆；需提前 5 分钟集合。">${esc(form.note || '')}</textarea>
            </div>
          </div>
          <div id="lf-preview"></div>`;

        // 事件绑定
        body.querySelector('#lf-class').addEventListener('change', (e) => {
          form.classId = e.target.value;
          normalizeSelection();
          pickResources();
          renderSelects();
          updatePreview();
        });
        body.querySelector('#lf-activity').addEventListener('change', (e) => {
          form.activityId = e.target.value;
          pickResources();
          renderSelects();
          updatePreview();
        });
        body.querySelector('#lf-teacher').addEventListener('change', (e) => { form.teacherId = e.target.value; updatePreview(); });
        body.querySelector('#lf-venue').addEventListener('change', (e) => { form.venueId = e.target.value; updatePreview(); });
        body.querySelector('#lf-day').addEventListener('change', (e) => { form.day = Number(e.target.value); updatePreview(); });
        body.querySelector('#lf-period').addEventListener('change', (e) => { form.period = Number(e.target.value); updatePreview(); });
        body.querySelector('#lf-note').addEventListener('input', (e) => { form.note = e.target.value; });
      }

      function currentCandidate() {
        return {
          id: previewId,
          semesterId: getSemester().id,
          classId: form.classId,
          activityId: form.activityId,
          teacherId: form.teacherId,
          venueId: form.venueId,
          day: Number(form.day),
          period: Number(form.period),
          note: form.note || '',
        };
      }

      function updatePreview() {
        const el = body.querySelector('#lf-preview');
        if (!el) return;
        if (!form.classId || !form.activityId || !form.teacherId || !form.venueId) {
          preview = { status: 'incomplete', conflicts: [], message: '请补全班级、项目、教师与场地后再保存。' };
          el.innerHTML = `<div class="preview-panel preview-neutral"><div class="preview-head">${icon('info', 15)} 暂时无法检测冲突</div><div style="margin-top:3px">缺少可选的${!form.teacherId ? '教师' : '场地'}，请检查教师专长、场地类型与容量配置，或先在「基础数据」中补充。</div></div>`;
          setSaveEnabled(false);
          return;
        }
        const candidate = currentCandidate();
        const { conflicts, coverage } = previewAnalysis(candidate, lesson?.id || null);
        if (conflicts.length > 0) {
          preview = { status: 'bad', conflicts, message: conflicts[0].message };
          el.innerHTML = `<div class="preview-panel preview-bad">
            <div class="preview-head">${icon('alert', 15)} 发现 ${conflicts.length} 项冲突，暂不能保存</div>
            ${conflictListHtml(conflicts)}
          </div>`;
          setSaveEnabled(false);
          return;
        }
        const act = getActivity(form.activityId);
        const covText = coverage ? `保存后 ${coverage.className} 本周 ${coverage.scheduled + (editing && lesson?.classId === form.classId ? 0 : 0)} / ${coverage.required} 节` : '';
        // 注意：previewAnalysis 已用候选替换旧课时，coverage 即保存后的结果
        preview = { status: 'ok', conflicts: [], message: `${act?.name || ''} · ${dayName(form.day)}第${form.period}节，无教师、班级、场地、器材冲突，年级适配与强度规则均通过` };
        el.innerHTML = `<div class="preview-panel preview-ok">
          <div class="preview-head">${icon('check', 15)} 冲突检测通过，可以保存</div>
          <div style="margin-top:3px">${esc(dayName(form.day))}第${form.period}节 · ${esc(act?.name || '')} · ${esc(getTeacher(form.teacherId)?.name || '')} / ${esc(getVenue(form.venueId)?.name || '')}${covText ? ` · ${esc(covText)}` : ''}</div>
        </div>`;
        setSaveEnabled(true);
      }

      function setSaveEnabled(enabled) {
        saveBtn.disabled = !enabled || saving;
        footNote.textContent = saving ? '正在保存并复核冲突…' : enabled ? '冲突检测通过，保存后将写入课表' : '请先解决冲突或补全信息';
      }

      saveBtn.addEventListener('click', async () => {
        if (saving || preview.status !== 'ok') return;
        saving = true;
        setSaveEnabled(false);
        saveBtn.innerHTML = `<span class="spinner spinner-sm spinner-light"></span> 保存中…`;
        const candidate = currentCandidate();
        const payload = {
          classId: candidate.classId, activityId: candidate.activityId, teacherId: candidate.teacherId, venueId: candidate.venueId,
          day: candidate.day, period: candidate.period, note: candidate.note,
        };
        try {
          let res;
          if (editing) res = await api('PUT', `/api/lessons/${lesson.id}`, payload);
          else res = await api('POST', '/api/lessons', { ...payload, semesterId: getSemester().id });
          closeModal();
          await refreshAll();
          toast(res.message, 'success', { title: editing ? '课时修改已保存' : '课时已添加' });
          if (onSaved) onSaved(res);
        } catch (err) {
          saving = false;
          saveBtn.innerHTML = `${icon('save', 15)} ${editing ? '保存修改' : '添加课时'}`;
          const el = body.querySelector('#lf-preview');
          if (err.conflicts && err.conflicts.length > 0) {
            preview = { status: 'bad', conflicts: err.conflicts, message: err.message };
            if (el) el.innerHTML = `<div class="preview-panel preview-bad"><div class="preview-head">${icon('alert', 15)} ${esc(err.message)}</div>${conflictListHtml(err.conflicts)}</div>`;
            setSaveEnabled(false);
            toast(err.message, 'error', { title: '保存未完成：存在冲突' });
          } else {
            showApiError(err, '保存课时失败');
            updatePreview();
          }
        }
      });

      renderSelects();
      updatePreview();
    },
  });
  return modal;
}

// ---------------------------------------------------------------------------
// 调课与临时替换
// ---------------------------------------------------------------------------
export function openAdjustModal({ tab = 'swap', lessonId = null, fromTeacherId = null, selectedLessonId = null } = {}) {
  const sem = getSemester();
  const lessons = currentLessons().sort((a, b) => (Number(a.day) - Number(b.day)) || (Number(a.period) - Number(b.period)) || String(getClass(a.classId)?.name || '').localeCompare(String(getClass(b.classId)?.name || ''), 'zh'));
  let activeTab = tab === 'substitute' ? 'substitute' : 'swap';
  let busy = false;

  const modal = openModal({
    title: '调课与临时替换',
    subtitle: '互换两节课时，或为请假教师安排代课教师；所有调整即时校验冲突并记录到操作日志',
    iconName: 'swap',
    iconTone: 'brand',
    size: 'lg',
    body: `
      <div class="adjust-tabs" role="tablist">
        <button class="adjust-tab" type="button" data-adj-tab="swap">${icon('swap', 16)} 课时互换（调课）</button>
        <button class="adjust-tab" type="button" data-adj-tab="substitute">${icon('userSwap', 16)} 教师代课（临时替换）</button>
      </div>
      <div id="adj-content"></div>`,
    footer: `<div class="foot-left"><span class="foot-note" id="adj-foot-note"></span></div><button class="btn btn-ghost" type="button" data-modal-close>取消</button><button class="btn btn-primary" type="button" id="adj-confirm">确认</button>`,
    onMount: ({ body, footer }) => {
      const content = body.querySelector('#adj-content');
      const confirmBtn = footer.querySelector('#adj-confirm');
      const footNote = footer.querySelector('#adj-foot-note');

      const setTabs = () => {
        body.querySelectorAll('[data-adj-tab]').forEach((b) => b.classList.toggle('active', b.dataset.adjTab === activeTab));
      };
      body.querySelectorAll('[data-adj-tab]').forEach((b) => b.addEventListener('click', () => {
        if (busy) return;
        activeTab = b.dataset.adjTab;
        renderTab();
      }));

      function optionLabel(l) {
        return `${dayName(l.day)} 第${l.period}节 · ${getClass(l.classId)?.name || '未知'} · 《${getActivity(l.activityId)?.name || '未知'}》 · ${getTeacher(l.teacherId)?.name || '未知'}`;
      }

      // ---------- 课时互换 ----------
      function renderSwap() {
        if (lessons.length < 2) {
          content.innerHTML = `<div class="empty-state">${icon('swap', 26)}<div class="empty-title">课时数量不足</div><div class="empty-desc">当前学期至少需要 2 节课时才能进行互换调课。</div></div>`;
          confirmBtn.textContent = '确认调课';
          confirmBtn.disabled = true;
          footNote.textContent = '暂无可调课时';
          return;
        }
        let aId = lessons.some((l) => l.id === lessonId) ? lessonId : lessons[0].id;
        let bId = lessons.find((l) => l.id !== aId)?.id || '';
        const opts = (selected) => lessons.map((l) => `<option value="${l.id}" ${l.id === selected ? 'selected' : ''}>${esc(optionLabel(l))}</option>`).join('');
        content.innerHTML = `
          <div class="form-grid">
            <div class="field">
              <label class="field-label" for="adj-swap-a">课时 A（原安排）</label>
              <select class="select" id="adj-swap-a">${opts(aId)}</select>
            </div>
            <div class="field">
              <label class="field-label" for="adj-swap-b">课时 B（与 A 互换时段）</label>
              <select class="select" id="adj-swap-b">${opts(bId)}</select>
            </div>
          </div>
          <div class="lesson-option-meta">互换规则：两节课时保留各自的班级、项目、教师与场地，只交换上课的星期与节次；系统会按互换后的完整课表重新检测冲突。</div>
          <div id="adj-preview"></div>`;
        const selA = content.querySelector('#adj-swap-a');
        const selB = content.querySelector('#adj-swap-b');
        const previewEl = content.querySelector('#adj-preview');

        function evaluate() {
          aId = selA.value;
          bId = selB.value;
          confirmBtn.textContent = '确认调课';
          if (aId === bId) {
            previewEl.innerHTML = `<div class="preview-panel preview-bad"><div class="preview-head">${icon('alert', 15)} 不能与同一节课互换</div><div style="margin-top:3px">请为课时 B 选择另一节课。</div></div>`;
            confirmBtn.disabled = true;
            footNote.textContent = '请选择两节不同的课时';
            return;
          }
          const a = lessons.find((l) => l.id === aId);
          const b = lessons.find((l) => l.id === bId);
          if (Number(a.day) === Number(b.day) && Number(a.period) === Number(b.period)) {
            previewEl.innerHTML = `<div class="preview-panel preview-neutral"><div class="preview-head">${icon('info', 15)} 两节课位于同一时段</div><div style="margin-top:3px">它们已经在同一时间，无需互换，请选择其他课时。</div></div>`;
            confirmBtn.disabled = true;
            footNote.textContent = '请选择不同时段的课时';
            return;
          }
          const current = currentLessons();
          const oldAnalysis = analyzeSchedule(state.data, sem, current);
          const oldIds = new Set(oldAnalysis.conflicts.map((c) => c.id));
          const nextA = { ...a, day: b.day, period: b.period };
          const nextB = { ...b, day: a.day, period: a.period };
          const candidate = current.map((l) => (l.id === a.id ? nextA : l.id === b.id ? nextB : l));
          const analysis = analyzeSchedule(state.data, sem, candidate);
          const introduced = analysis.conflicts.filter((c) => !oldIds.has(c.id));
          const beforeAfter = `
            <div class="swap-summary">
              <div class="swap-col"><div class="swap-col-label">课时 A 调整后</div><div class="swap-col-main">${esc(optionLabel(nextA))}</div></div>
              <div class="swap-col"><div class="swap-col-label">课时 B 调整后</div><div class="swap-col-main">${esc(optionLabel(nextB))}</div></div>
            </div>`;
          if (introduced.length > 0) {
            previewEl.innerHTML = `${beforeAfter}<div class="preview-panel preview-bad"><div class="preview-head">${icon('alert', 15)} 互换后会产生 ${introduced.length} 项冲突，无法调课</div>${conflictListHtml(introduced)}</div>`;
            confirmBtn.disabled = true;
            footNote.textContent = '互换后存在冲突，请更换课时';
          } else {
            previewEl.innerHTML = `${beforeAfter}<div class="preview-panel preview-ok"><div class="preview-head">${icon('check', 15)} 互换后无冲突，可以调课</div><div style="margin-top:3px">点击「确认调课」后，班级、教师、场地三视图会同步更新，并写入操作记录。</div></div>`;
            confirmBtn.disabled = false;
            footNote.textContent = '互换后冲突检测通过';
          }
        }
        selA.addEventListener('change', evaluate);
        selB.addEventListener('change', evaluate);
        confirmBtn.onclick = async () => {
          if (busy || confirmBtn.disabled) return;
          busy = true;
          confirmBtn.disabled = true;
          confirmBtn.innerHTML = `<span class="spinner spinner-sm spinner-light"></span> 正在调课…`;
          try {
            const res = await api('POST', '/api/lessons/swap', { aId, bId });
            closeModal();
            await refreshAll();
            toast(res.message, 'success', { title: '调课成功' });
          } catch (err) {
            busy = false;
            confirmBtn.innerHTML = '确认调课';
            evaluate();
            if (err.conflicts && err.conflicts.length > 0) {
              previewEl.innerHTML = `<div class="preview-panel preview-bad"><div class="preview-head">${icon('alert', 15)} ${esc(err.message)}</div>${conflictListHtml(err.conflicts)}</div>`;
              confirmBtn.disabled = true;
              toast(err.message, 'error', { title: '调课未保存' });
            } else {
              showApiError(err, '调课失败');
            }
          }
        };
        evaluate();
      }

      // ---------- 教师代课 ----------
      function renderSubstitute() {
        const teachers = (state.data.teachers || []).filter((t) => t.enabled !== false || t.id === fromTeacherId);
        if (teachers.length < 2) {
          content.innerHTML = `<div class="empty-state">${icon('users', 26)}<div class="empty-title">教师数量不足</div><div class="empty-desc">至少需要两位启用的体育教师才能安排代课。</div></div>`;
          confirmBtn.textContent = '确认代课'; confirmBtn.disabled = true; footNote.textContent = '暂无可代课教师';
          return;
        }
        const teachersWithLessons = teachers.filter((t) => lessons.some((l) => l.teacherId === t.id));
        const initialFrom = [fromTeacherId, selectedLessonId ? lessons.find((l) => l.id === selectedLessonId)?.teacherId : null, teachersWithLessons[0]?.id, teachers[0].id].find((id) => id && teachers.some((t) => t.id === id));
        let fromId = initialFrom;
        let toId = teachers.find((t) => t.id !== fromId)?.id || '';
        let day = '';
        let reason = '';

        const teacherOpts = (selected) => teachers.map((t) => `<option value="${t.id}" ${t.id === selected ? 'selected' : ''}>${esc(t.name)}${t.title ? `（${esc(t.title)}）` : ''}</option>`).join('');
        const dayOpts = `<option value="">全周（所有星期）</option>${Array.from({ length: sem.daysPerWeek }, (_, i) => i + 1).map((d) => `<option value="${d}">仅${dayName(d)}</option>`).join('')}`;
        content.innerHTML = `
          <div class="form-grid">
            <div class="field">
              <label class="field-label" for="adj-sub-from">请假 / 原教师 <span class="req">*</span></label>
              <select class="select" id="adj-sub-from">${teacherOpts(fromId)}</select>
            </div>
            <div class="field">
              <label class="field-label" for="adj-sub-to">代课教师 <span class="req">*</span></label>
              <select class="select" id="adj-sub-to">${teacherOpts(toId)}</select>
            </div>
            <div class="field">
              <label class="field-label" for="adj-sub-day">适用范围</label>
              <select class="select" id="adj-sub-day">${dayOpts}</select>
            </div>
            <div class="field">
              <label class="field-label" for="adj-sub-reason">替换原因</label>
              <input class="input" id="adj-sub-reason" maxlength="60" placeholder="如：事假、病假、公出、校内培训" />
              <div class="sub-reason-chips">
                ${['事假', '病假', '公出', '校内培训'].map((r) => `<button type="button" class="reason-chip" data-reason="${r}">${r}</button>`).join('')}
              </div>
            </div>
          </div>
          <div id="adj-sub-info"></div>
          <div id="adj-preview"></div>`;
        const selFrom = content.querySelector('#adj-sub-from');
        const selTo = content.querySelector('#adj-sub-to');
        const selDay = content.querySelector('#adj-sub-day');
        const reasonInput = content.querySelector('#adj-sub-reason');
        const infoEl = content.querySelector('#adj-sub-info');
        const previewEl = content.querySelector('#adj-preview');
        content.querySelectorAll('.reason-chip').forEach((chip) => chip.addEventListener('click', () => {
          reason = chip.dataset.reason;
          reasonInput.value = reason;
          evaluate();
        }));

        function affectedFor(fId, dayVal) {
          return lessons.filter((l) => l.teacherId === fId && (dayVal === '' || Number(l.day) === Number(dayVal)));
        }

        function evaluate() {
          fromId = selFrom.value;
          toId = selTo.value;
          day = selDay.value;
          reason = reasonInput.value.trim();
          confirmBtn.textContent = '确认安排代课';
          const fromT = getTeacher(fromId);
          const toT = getTeacher(toId);
          const affected = affectedFor(fromId, day);
          const existingSubs = lessons.filter((l) => l.substitution?.originalTeacherId === fromId);

          const subBox = existingSubs.length > 0
            ? `<div class="sub-existing"><div>${icon('info', 14)} ${esc(fromT?.name || '')} 老师目前有 <b>${existingSubs.length}</b> 节课由他人代课（${esc([...new Set(existingSubs.map((l) => getTeacher(l.teacherId)?.name || '未知'))].join('、'))}）。</div><button class="btn btn-ghost btn-sm" type="button" id="adj-revert">${icon('undo', 14)} 恢复原教师</button></div>`
            : '';
          infoEl.innerHTML = subBox;

          const revertBtn = infoEl.querySelector('#adj-revert');
          if (revertBtn) revertBtn.addEventListener('click', async () => {
            if (busy) return;
            busy = true;
            try {
              const res = await api('POST', '/api/lessons/revert-substitution', { semesterId: sem.id, originalTeacherId: fromId, day: day === '' ? null : Number(day) });
              closeModal();
              await refreshAll();
              toast(res.message, 'success', { title: '已恢复原教师' });
            } catch (err) {
              busy = false;
              if (err.conflicts && err.conflicts.length > 0) openConflictDialog(err.message, err.conflicts);
              else showApiError(err, '恢复原教师失败');
            }
          });

          if (fromId === toId) {
            previewEl.innerHTML = `<div class="preview-panel preview-bad"><div class="preview-head">${icon('alert', 15)} 代课教师不能与原教师相同</div><div style="margin-top:3px">请选择另一位教师接替课程。</div></div>`;
            confirmBtn.disabled = true; footNote.textContent = '请选择不同的代课教师';
            return;
          }
          if (toT && toT.enabled === false) {
            previewEl.innerHTML = `<div class="preview-panel preview-bad"><div class="preview-head">${icon('alert', 15)} 代课教师「${esc(toT.name)}」已停用</div><div style="margin-top:3px">请选择启用状态的教师。</div></div>`;
            confirmBtn.disabled = true; footNote.textContent = '代课教师已停用';
            return;
          }
          if (affected.length === 0) {
            previewEl.innerHTML = `<div class="preview-panel preview-neutral"><div class="preview-head">${icon('info', 15)} 所选范围内没有可替换的课时</div><div style="margin-top:3px">${esc(fromT?.name || '该教师')} 老师在${day === '' ? '全周' : dayName(day)}没有排课，请更换教师或适用范围。</div></div>`;
            confirmBtn.disabled = true; footNote.textContent = '没有需要替换的课时';
            return;
          }

          const current = currentLessons();
          const oldAnalysis = analyzeSchedule(state.data, sem, current);
          const oldIds = new Set(oldAnalysis.conflicts.map((c) => c.id));
          const affectedIds = new Set(affected.map((l) => l.id));
          const now = new Date().toISOString();
          const candidate = current.map((l) => {
            if (!affectedIds.has(l.id)) return l;
            return {
              ...l,
              teacherId: toId,
              substitution: { originalTeacherId: l.substitution?.originalTeacherId || fromId, reason: reason || '临时替换', at: now },
            };
          });
          const analysis = analyzeSchedule(state.data, sem, candidate);
          const introduced = analysis.conflicts.filter((c) => !oldIds.has(c.id));
          const listHtml = affected.slice(0, 6).map((l) => `<div class="sub-lesson-line"><span class="sub-lesson-slot">${esc(dayName(l.day))} 第${l.period}节</span><span>${esc(getClass(l.classId)?.name || '')} · 《${esc(getActivity(l.activityId)?.name || '')}》 · ${esc(getVenue(l.venueId)?.name || '')}</span></div>`).join('');
          const more = affected.length > 6 ? `<div class="sub-lesson-more">…以及另外 ${affected.length - 6} 节课时</div>` : '';
          const affectedBox = `<div class="sub-affected"><div class="sub-affected-head">${icon('users', 14)} 将替换 ${esc(fromT?.name || '')} 老师的 <b>${affected.length}</b> 节课时，由 ${esc(toT?.name || '')} 老师接替：</div>${listHtml}${more}</div>`;

          if (introduced.length > 0) {
            previewEl.innerHTML = `${affectedBox}<div class="preview-panel preview-bad"><div class="preview-head">${icon('alert', 15)} 替换后会产生 ${introduced.length} 项冲突，无法安排</div>${conflictListHtml(introduced)}</div>`;
            confirmBtn.disabled = true; footNote.textContent = '代课教师在该时段已有课或超出负荷，请更换教师/范围';
          } else {
            previewEl.innerHTML = `${affectedBox}<div class="preview-panel preview-ok"><div class="preview-head">${icon('check', 15)} 替换后无冲突，可以安排代课</div><div style="margin-top:3px">课表中将标注「代课」标签，操作会记入日志，可随时恢复原教师。</div></div>`;
            confirmBtn.disabled = false; footNote.textContent = `将为 ${affected.length} 节课时安排代课`;
          }
        }

        selFrom.addEventListener('change', () => {
          fromId = selFrom.value;
          if (selTo.value === fromId) {
            toId = teachers.find((t) => t.id !== fromId)?.id || '';
            selTo.value = toId;
          }
          evaluate();
        });
        selTo.addEventListener('change', evaluate);
        selDay.addEventListener('change', evaluate);
        reasonInput.addEventListener('input', evaluate);
        confirmBtn.onclick = async () => {
          if (busy || confirmBtn.disabled) return;
          busy = true;
          confirmBtn.disabled = true;
          confirmBtn.innerHTML = `<span class="spinner spinner-sm spinner-light"></span> 正在保存…`;
          try {
            const res = await api('POST', '/api/lessons/substitute', {
              semesterId: sem.id, fromTeacherId: fromId, toTeacherId: toId, day: day === '' ? null : Number(day), reason: reason || '临时替换',
            });
            closeModal();
            await refreshAll();
            toast(res.message, 'success', { title: '代课安排已保存' });
          } catch (err) {
            busy = false;
            confirmBtn.innerHTML = '确认安排代课';
            if (err.conflicts && err.conflicts.length > 0) {
              previewEl.innerHTML = `<div class="preview-panel preview-bad"><div class="preview-head">${icon('alert', 15)} ${esc(err.message)}</div>${conflictListHtml(err.conflicts)}</div>`;
              confirmBtn.disabled = true;
              toast(err.message, 'error', { title: '代课未保存' });
            } else {
              showApiError(err, '安排代课失败');
              evaluate();
            }
          }
        };
        evaluate();
      }

      function renderTab() {
        setTabs();
        confirmBtn.onclick = null;
        confirmBtn.disabled = false;
        confirmBtn.innerHTML = activeTab === 'swap' ? '确认调课' : '确认安排代课';
        if (activeTab === 'swap') renderSwap();
        else renderSubstitute();
      }
      renderTab();
    },
  });
  return modal;
}

// ---------------------------------------------------------------------------
// 课表存档
// ---------------------------------------------------------------------------
export function openSnapshotModal({ onSaved = null } = {}) {
  const sem = getSemester();
  const analysis = state.analysis;
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const defaultName = `${sem.name} 课表存档 ${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
  const missing = analysis?.coverage?.classes.filter((c) => c.missing > 0).length || 0;
  let busy = false;
  const modal = openModal({
    title: '保存课表存档',
    subtitle: '为当前课表保存一份可随时恢复的快照，便于对照与回退',
    iconName: 'save',
    size: 'md',
    body: `
      <div class="snapshot-summary">
        <div class="snapshot-stat"><div class="snapshot-stat-num">${analysis?.coverage?.totalScheduled ?? 0}</div><div class="snapshot-stat-label">课时总数</div></div>
        <div class="snapshot-stat"><div class="snapshot-stat-num ${analysis?.conflictCount ? 'bad' : 'ok'}">${analysis?.conflictCount ?? 0}</div><div class="snapshot-stat-label">当前冲突</div></div>
        <div class="snapshot-stat"><div class="snapshot-stat-num ${missing ? 'warn' : 'ok'}">${missing}</div><div class="snapshot-stat-label">未排满班级</div></div>
      </div>
      ${analysis?.conflictCount ? `<div class="banner banner-warn" style="margin-bottom:12px"><span class="banner-icon">${icon('alert', 16)}</span><div class="banner-main"><div class="banner-title">当前课表存在 ${analysis.conflictCount} 项冲突</div><div class="banner-desc">存档会如实记录冲突状态；若规则未变，冲突未解决前无法直接恢复该存档。</div></div></div>` : ''}
      <div class="field">
        <label class="field-label" for="snap-name">存档名称 <span class="req">*</span></label>
        <input class="input" id="snap-name" maxlength="60" value="${esc(defaultName)}" />
      </div>
      <div class="field" style="margin-top:12px">
        <label class="field-label" for="snap-note">备注 <span class="muted" style="font-weight:400">（选填）</span></label>
        <textarea class="textarea" id="snap-note" maxlength="120" placeholder="例如：自动排课初稿、教务处审核版、运动会周调整前"></textarea>
      </div>`,
    footer: `<span class="foot-note">存档保存在本机数据文件中</span><button class="btn btn-ghost" type="button" data-modal-close>取消</button><button class="btn btn-primary" type="button" id="snap-save">${icon('save', 15)} 保存存档</button>`,
    onMount: ({ body, footer }) => {
      const nameInput = body.querySelector('#snap-name');
      const noteInput = body.querySelector('#snap-note');
      const btn = footer.querySelector('#snap-save');
      btn.addEventListener('click', async () => {
        if (busy) return;
        const name = nameInput.value.trim();
        if (!name) {
          nameInput.focus();
          toast('请填写存档名称', 'warning');
          return;
        }
        busy = true;
        btn.disabled = true;
        btn.innerHTML = `<span class="spinner spinner-sm spinner-light"></span> 保存中…`;
        try {
          const res = await api('POST', '/api/revisions', { semesterId: sem.id, name, note: noteInput.value.trim() });
          closeModal();
          await refreshAll();
          toast(res.message, 'success', { title: '课表存档已保存' });
          if (onSaved) onSaved(res);
        } catch (err) {
          busy = false;
          btn.disabled = false;
          btn.innerHTML = `${icon('save', 15)} 保存存档`;
          showApiError(err, '保存存档失败');
        }
      });
    },
  });
  return modal;
}

export { openModal as _openModal };
