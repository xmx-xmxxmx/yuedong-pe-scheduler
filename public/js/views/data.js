import { analyzeSchedule } from '/shared/conflicts.js';
import { ACTIVITY_COLORS, CATEGORIES, INTENSITY, STAGE_LEVELS, STAGES, VENUE_TYPES, createDefaultPeriods } from '/shared/constants.js';
import { activityVenueTypes, deepClone } from '/shared/utils.js';
import {
  api, closeModal, confirmDialog, currentLessons, dayName, emptyState, esc, getSemester, icon,
  intensityBadge, openModal, refreshAll, renderApp, renderView, showApiError, state, toast,
} from '../core.js';

const LEVEL_LABELS = { 1: '一年级', 2: '二年级', 3: '三年级', 4: '四年级', 5: '五年级', 6: '六年级', 7: '初一', 8: '初二', 9: '初三', 10: '高一', 11: '高二', 12: '高三' };

const TABS = [
  { key: 'grades', label: '年级', iconName: 'graduation', collection: 'grades', addLabel: '新增年级', searchPh: '搜索年级或学段…' },
  { key: 'classes', label: '班级', iconName: 'school', collection: 'classes', addLabel: '新增班级', searchPh: '搜索班级或年级…' },
  { key: 'teachers', label: '教师', iconName: 'users', collection: 'teachers', addLabel: '新增教师', searchPh: '搜索教师、职称或专长…' },
  { key: 'activities', label: '体育项目', iconName: 'activity', collection: 'activities', addLabel: '新增项目', searchPh: '搜索项目或类别…' },
  { key: 'venues', label: '场地', iconName: 'mapPin', collection: 'venues', addLabel: '新增场地', searchPh: '搜索场地或类型…' },
  { key: 'equipment', label: '器材', iconName: 'box', collection: 'equipment', addLabel: '新增器材', searchPh: '搜索器材…' },
  { key: 'semesters', label: '学期', iconName: 'calendar', collection: 'semesters', addLabel: '新建学期', searchPh: '搜索学期…' },
];

function tabMeta(key) {
  return TABS.find((t) => t.key === key) || TABS[0];
}

function gradeNameOf(id) {
  return state.data.grades.find((g) => g.id === id)?.name || '未设置年级';
}

// ---------------------------------------------------------------------------
// 通用：保存与提示（含保存后的冲突/课时变化提醒）
// ---------------------------------------------------------------------------
async function saveEntity({ method, path, payload, onSaved = null }) {
  const beforeConflicts = new Set((state.analysis?.conflicts || []).map((c) => c.id));
  const beforeGap = state.analysis?.coverage?.incompleteClasses || 0;
  let res;
  try {
    res = await api(method, path, payload);
  } catch (err) {
    showApiError(err, '保存失败');
    return null;
  }
  closeModal();
  await refreshAll();
  if (onSaved) onSaved(res);
  const newConf = (state.analysis?.conflicts || []).filter((c) => !beforeConflicts.has(c.id));
  const gapNow = state.analysis?.coverage?.incompleteClasses || 0;
  if (newConf.length > 0) {
    toast(`已保存，但当前课表新增 ${newConf.length} 项冲突（如 ${newConf[0].label}），请前往「冲突检测」处理。`, 'warning', { title: '已保存，课表需要关注', duration: 7000 });
  } else if (gapNow > beforeGap) {
    toast(`已保存；目前有 ${gapNow} 个班级课时未排满，可前往「自动排课」补排或到课表手动添加。`, 'warning', { title: '已保存，课时覆盖有变化', duration: 6500 });
  } else {
    toast(res?.message || '已保存', 'success');
  }
  return res;
}

async function deleteEntity(tabKey, item) {
  const meta = tabMeta(tabKey);
  const extra = tabKey === 'grades'
    ? '删除年级前需先移走其下的班级；若已有班级，系统会阻止删除。'
    : '若该数据已被课表或课表存档引用，系统会阻止删除并说明原因；也可以改用“停用”。';
  const ok = await confirmDialog({
    title: `删除${meta.label}「${item.name}」？`,
    message: `删除后不可恢复。`,
    detail: extra,
    confirmText: '确认删除',
    cancelText: '取消',
    tone: 'danger',
    iconName: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api('DELETE', `/api/${meta.collection}/${item.id}`);
    await refreshAll();
    toast(res.message, 'success');
  } catch (err) {
    showApiError(err, '删除失败');
  }
}

// ---------------------------------------------------------------------------
// 时段不可用网格
// ---------------------------------------------------------------------------
function slotGridHtml(days, periods, selected) {
  let cells = `<div class="slot-head">节次</div>${Array.from({ length: days }, (_, i) => `<div class="slot-head">${dayName(i + 1)}</div>`).join('')}`;
  periods.forEach((p, pi) => {
    const last = pi === periods.length - 1 ? ' slot-row-last' : '';
    cells += `<div class="slot-label${last}">${esc(String(p.label || pi + 1).replace(/^第/, '').replace(/节$/, ''))}</div>`;
    for (let d = 1; d <= days; d += 1) {
      const key = `${d}-${pi + 1}`;
      const blocked = selected.has(key);
      cells += `<button type="button" class="slot-cell ${blocked ? 'blocked' : ''}${last}" data-slot-key="${key}" aria-pressed="${blocked}" title="${dayName(d)} ${esc(p.label)} ${esc(p.start || '')}–${esc(p.end || '')}，点击切换可用/不可用">${blocked ? '×' : ''}</button>`;
    }
  });
  return `<div class="slot-grid"><div class="slot-grid-inner" style="--days:${days}">${cells}</div></div>`;
}

function bindSlotGrid(container, selected, countEl) {
  container.querySelectorAll('.slot-cell').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.slotKey;
      if (selected.has(key)) selected.delete(key);
      else selected.add(key);
      const blocked = selected.has(key);
      btn.classList.toggle('blocked', blocked);
      btn.textContent = blocked ? '×' : '';
      btn.setAttribute('aria-pressed', String(blocked));
      if (countEl) countEl.textContent = `已标记 ${selected.size} 个不可用时段`;
    });
  });
}

function formFooter(saveLabel = '保存') {
  return `<button class="btn btn-ghost" type="button" data-modal-close>取消</button><button class="btn btn-primary" type="button" id="form-save">${icon('save', 15)} ${saveLabel}</button>`;
}

function bindFormSave(footer, handler, saveLabel = '保存') {
  const btn = footer.querySelector('#form-save');
  let busy = false;
  btn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner spinner-sm spinner-light"></span> 保存中…`;
    const ok = await handler();
    busy = false;
    if (!ok) {
      btn.disabled = false;
      btn.innerHTML = `${icon('save', 15)} ${saveLabel}`;
    }
  });
  return btn;
}

// ---------------------------------------------------------------------------
// 年级表单
// ---------------------------------------------------------------------------
function levelOptionsHtml(stage, selected) {
  return STAGE_LEVELS[stage].map((n) => `<option value="${n}" ${Number(n) === Number(selected) ? 'selected' : ''}>${LEVEL_LABELS[n]}（${n} 级）</option>`).join('');
}

function openGradeForm(item = null) {
  const editing = Boolean(item);
  const base = item || { name: '', stage: '小学', level: 1, weeklyHours: 3, maxHighIntensityPerWeek: 1, maxHighIntensityPerDay: 1, maxWeeklyLoad: 10 };
  let stage = base.stage;
  let level = base.level;
  openModal({
    title: editing ? `编辑年级 · ${item.name}` : '新增年级',
    subtitle: '年级决定默认每周课时与活动强度上限，同一级别的年级唯一',
    iconName: 'graduation',
    size: 'md',
    body: `
      <div class="form-grid">
        <div class="field">
          <label class="field-label" for="gf-name">年级名称 <span class="req">*</span></label>
          <input class="input" id="gf-name" maxlength="30" value="${esc(base.name)}" placeholder="如：三年级" />
        </div>
        <div class="field">
          <label class="field-label" for="gf-stage">学段 <span class="req">*</span></label>
          <select class="select" id="gf-stage">${STAGES.map((s) => `<option value="${s}" ${s === base.stage ? 'selected' : ''}>${s}</option>`).join('')}</select>
        </div>
        <div class="field">
          <label class="field-label" for="gf-level">年级级别 <span class="req">*</span></label>
          <select class="select" id="gf-level">${levelOptionsHtml(stage, level)}</select>
          <div class="field-hint">对应体育项目“适用年级”的 1–12 级</div>
        </div>
        <div class="field">
          <label class="field-label" for="gf-weekly">每周课时 <span class="req">*</span></label>
          <div class="input-affix"><input class="input" type="number" id="gf-weekly" min="1" max="20" value="${base.weeklyHours}" /><span class="input-affix-unit">节 / 周</span></div>
          <div class="field-hint">班级未单独设置时继承此值</div>
        </div>
      </div>
      <div class="form-section-label">${icon('activity', 14)} 活动强度控制上限 <span class="badge badge-hard" style="font-weight:600">硬约束</span></div>
      <div class="form-grid-3">
        <div class="field">
          <label class="field-label" for="gf-highweek">高强度周上限</label>
          <div class="input-affix"><input class="input" type="number" id="gf-highweek" min="0" max="20" value="${base.maxHighIntensityPerWeek}" /><span class="input-affix-unit">节</span></div>
        </div>
        <div class="field">
          <label class="field-label" for="gf-highday">单日高强度上限</label>
          <div class="input-affix"><input class="input" type="number" id="gf-highday" min="0" max="10" value="${base.maxHighIntensityPerDay}" /><span class="input-affix-unit">节</span></div>
        </div>
        <div class="field">
          <label class="field-label" for="gf-load">周活动负荷上限</label>
          <div class="input-affix"><input class="input" type="number" id="gf-load" min="0" max="80" value="${base.maxWeeklyLoad}" /><span class="input-affix-unit">分</span></div>
        </div>
      </div>
      <div class="field-hint" style="margin-top:8px">负荷分值：低强度 = 1 分、中强度 = 2 分、高强度 = 3 分。小学 1–2 年级建议高强度周上限设为 0；修改后当前课表会立即按新上限重检。</div>`,
    footer: formFooter(editing ? '保存年级' : '新增年级'),
    onMount: ({ body, footer }) => {
      const stageSel = body.querySelector('#gf-stage');
      const levelSel = body.querySelector('#gf-level');
      stageSel.addEventListener('change', () => {
        stage = stageSel.value;
        level = STAGE_LEVELS[stage][0];
        levelSel.innerHTML = levelOptionsHtml(stage, level);
      });
      bindFormSave(footer, async () => {
        const name = body.querySelector('#gf-name').value.trim();
        if (!name) { toast('请填写年级名称', 'warning'); body.querySelector('#gf-name').focus(); return false; }
        const payload = {
          name, stage, level: Number(levelSel.value),
          weeklyHours: Number(body.querySelector('#gf-weekly').value),
          maxHighIntensityPerWeek: Number(body.querySelector('#gf-highweek').value),
          maxHighIntensityPerDay: Number(body.querySelector('#gf-highday').value),
          maxWeeklyLoad: Number(body.querySelector('#gf-load').value),
        };
        const res = await saveEntity({ method: editing ? 'PUT' : 'POST', path: editing ? `/api/grades/${item.id}` : '/api/grades', payload });
        return Boolean(res);
      }, editing ? '保存年级' : '新增年级');
    },
  });
}

// ---------------------------------------------------------------------------
// 班级表单
// ---------------------------------------------------------------------------
function openClassForm(item = null) {
  const editing = Boolean(item);
  const grades = [...state.data.grades].sort((a, b) => a.level - b.level);
  if (grades.length === 0) return toast('请先创建至少一个年级', 'warning');
  const base = item || { name: '', gradeId: grades[0].id, studentCount: 45, weeklyHoursOverride: null, enabled: true, note: '' };
  openModal({
    title: editing ? `编辑班级 · ${item.name}` : '新增班级',
    subtitle: '班级人数会影响场地容量校验；每周课时默认继承年级，也可单独覆盖',
    iconName: 'school',
    size: 'md',
    body: `
      <div class="form-grid">
        <div class="field">
          <label class="field-label" for="cf-name">班级名称 <span class="req">*</span></label>
          <input class="input" id="cf-name" maxlength="40" value="${esc(base.name)}" placeholder="如：三年级(3)班" />
        </div>
        <div class="field">
          <label class="field-label" for="cf-grade">所属年级 <span class="req">*</span></label>
          <select class="select" id="cf-grade">${grades.map((g) => `<option value="${g.id}" ${g.id === base.gradeId ? 'selected' : ''}>${esc(g.name)} · ${esc(g.stage)} · 默认每周 ${g.weeklyHours} 节</option>`).join('')}</select>
        </div>
        <div class="field">
          <label class="field-label" for="cf-count">班级人数 <span class="req">*</span></label>
          <div class="input-affix"><input class="input" type="number" id="cf-count" min="1" max="200" value="${base.studentCount}" /><span class="input-affix-unit">人</span></div>
          <div class="field-hint">场地容量小于班级人数时无法排入该场地</div>
        </div>
        <div class="field">
          <label class="field-label" for="cf-override">自定义每周课时 <span class="muted" style="font-weight:400">（留空继承年级）</span></label>
          <div class="input-affix"><input class="input" type="number" id="cf-override" min="1" max="20" placeholder="继承" value="${base.weeklyHoursOverride ?? ''}" /><span class="input-affix-unit">节 / 周</span></div>
          <div class="field-hint" id="cf-inherit-hint"></div>
        </div>
        <div class="field span-full">
          <label class="field-label" for="cf-note">备注</label>
          <textarea class="textarea" id="cf-note" maxlength="200" placeholder="如：含 2 名随班就读学生，需安排同伴互助。">${esc(base.note || '')}</textarea>
        </div>
        <div class="field span-full">
          <label class="switch"><input type="checkbox" id="cf-enabled" ${base.enabled !== false ? 'checked' : ''} /><span class="switch-track"></span><span class="switch-text">启用该班级（参与自动排课与课时统计）</span></label>
        </div>
      </div>`,
    footer: formFooter(editing ? '保存班级' : '新增班级'),
    onMount: ({ body, footer }) => {
      const gradeSel = body.querySelector('#cf-grade');
      const overrideInput = body.querySelector('#cf-override');
      const hint = body.querySelector('#cf-inherit-hint');
      const updateHint = () => {
        const g = state.data.grades.find((x) => x.id === gradeSel.value);
        const ov = overrideInput.value.trim();
        hint.textContent = ov ? `将按自定义 ${ov} 节 / 周排课（覆盖年级默认 ${g?.weeklyHours ?? '—'} 节）` : `继承「${g?.name || ''}」默认每周 ${g?.weeklyHours ?? '—'} 节`;
      };
      gradeSel.addEventListener('change', updateHint);
      overrideInput.addEventListener('input', updateHint);
      updateHint();
      bindFormSave(footer, async () => {
        const name = body.querySelector('#cf-name').value.trim();
        if (!name) { toast('请填写班级名称', 'warning'); body.querySelector('#cf-name').focus(); return false; }
        const ovRaw = overrideInput.value.trim();
        const payload = {
          name, gradeId: gradeSel.value,
          studentCount: Number(body.querySelector('#cf-count').value),
          weeklyHoursOverride: ovRaw === '' ? null : Number(ovRaw),
          enabled: body.querySelector('#cf-enabled').checked,
          note: body.querySelector('#cf-note').value.trim(),
        };
        const res = await saveEntity({ method: editing ? 'PUT' : 'POST', path: editing ? `/api/classes/${item.id}` : '/api/classes', payload });
        return Boolean(res);
      }, editing ? '保存班级' : '新增班级');
    },
  });
}

// ---------------------------------------------------------------------------
// 教师表单
// ---------------------------------------------------------------------------
function openTeacherForm(item = null) {
  const editing = Boolean(item);
  const sem = getSemester();
  const days = sem?.daysPerWeek || 5;
  const periods = sem?.periods || createDefaultPeriods();
  const base = item || { name: '', title: '', phone: '', activityIds: [], maxWeeklyPeriods: 16, maxDailyPeriods: 4, unavailableSlots: [], enabled: true, note: '' };
  const selectedSlots = new Set(base.unavailableSlots || []);
  const acts = state.data.activities || [];
  const checkedActs = new Set(base.activityIds || []);
  openModal({
    title: editing ? `编辑教师 · ${item.name}` : '新增教师',
    subtitle: '设置任教学科专长、周/日课时上限与不可用时段；自动排课与冲突检测都会遵守',
    iconName: 'users',
    size: 'lg',
    body: `
      <div class="form-grid">
        <div class="field">
          <label class="field-label" for="tf-name">姓名 <span class="req">*</span></label>
          <input class="input" id="tf-name" maxlength="30" value="${esc(base.name)}" placeholder="如：王强" />
        </div>
        <div class="field">
          <label class="field-label" for="tf-title">职称 / 职务</label>
          <input class="input" id="tf-title" maxlength="30" value="${esc(base.title || '')}" placeholder="如：一级教师、教研组长" />
        </div>
        <div class="field">
          <label class="field-label" for="tf-phone">联系电话 <span class="muted" style="font-weight:400">（选填）</span></label>
          <input class="input" id="tf-phone" maxlength="30" value="${esc(base.phone || '')}" placeholder="办公室电话或手机" />
        </div>
        <div class="field">
          <label class="switch" style="margin-top:26px"><input type="checkbox" id="tf-enabled" ${base.enabled !== false ? 'checked' : ''} /><span class="switch-track"></span><span class="switch-text">启用该教师（参与排课）</span></label>
        </div>
        <div class="field">
          <label class="field-label" for="tf-weekly">周课时上限 <span class="req">*</span></label>
          <div class="input-affix"><input class="input" type="number" id="tf-weekly" min="1" max="60" value="${base.maxWeeklyPeriods}" /><span class="input-affix-unit">节 / 周</span></div>
        </div>
        <div class="field">
          <label class="field-label" for="tf-daily">日课时上限 <span class="req">*</span></label>
          <div class="input-affix"><input class="input" type="number" id="tf-daily" min="1" max="12" value="${base.maxDailyPeriods}" /><span class="input-affix-unit">节 / 天</span></div>
        </div>
      </div>

      <div class="form-section-label">${icon('activity', 14)} 擅长项目 <span class="muted" style="font-weight:400;font-size:11.5px">（不勾选 = 可任教任意项目）</span></div>
      ${acts.length ? `<div class="check-grid">${acts
        .map((a) => `<label class="check-chip"><input type="checkbox" data-act-id="${a.id}" ${checkedActs.has(a.id) ? 'checked' : ''} /><span class="dot" style="background:${a.color}"></span><span>${esc(a.name)}</span></label>`)
        .join('')}</div>` : '<div class="muted" style="font-size:12.5px">还没有体育项目，可保存教师后到「体育项目」中配置。</div>'}
      <div class="field-hint" style="margin-top:7px">自动排课优先选择擅长该项目的教师；若在「排课规则」开启“教师须任教擅长项目”，则未勾选任何项目的教师视为不限专长。</div>

      <div class="form-section-label" style="margin-top:18px">${icon('clock', 14)} 不可用时段 <span class="muted" style="font-weight:400;font-size:11.5px" id="tf-slot-count">已标记 ${selectedSlots.size} 个不可用时段</span></div>
      ${slotGridHtml(days, periods, selectedSlots)}
      <div class="field-hint" style="margin-top:7px">点击格子切换：红色斜纹表示不可排课（如教研、带队训练、病事假固定时段）。按当前学期作息显示，其他学期的时段设置会保留。</div>

      <div class="field" style="margin-top:14px">
        <label class="field-label" for="tf-note">备注</label>
        <textarea class="textarea" id="tf-note" maxlength="200" placeholder="如：校篮球队教练，周三下午带队训练。">${esc(base.note || '')}</textarea>
      </div>`,
    footer: formFooter(editing ? '保存教师' : '新增教师'),
    onMount: ({ body, footer }) => {
      bindSlotGrid(body, selectedSlots, body.querySelector('#tf-slot-count'));
      bindFormSave(footer, async () => {
        const name = body.querySelector('#tf-name').value.trim();
        if (!name) { toast('请填写教师姓名', 'warning'); body.querySelector('#tf-name').focus(); return false; }
        const activityIds = [...body.querySelectorAll('[data-act-id]:checked')].map((el) => el.dataset.actId);
        const payload = {
          name, title: body.querySelector('#tf-title').value.trim(), phone: body.querySelector('#tf-phone').value.trim(),
          activityIds,
          maxWeeklyPeriods: Number(body.querySelector('#tf-weekly').value),
          maxDailyPeriods: Number(body.querySelector('#tf-daily').value),
          unavailableSlots: [...selectedSlots],
          enabled: body.querySelector('#tf-enabled').checked,
          note: body.querySelector('#tf-note').value.trim(),
        };
        const res = await saveEntity({ method: editing ? 'PUT' : 'POST', path: editing ? `/api/teachers/${item.id}` : '/api/teachers', payload });
        return Boolean(res);
      }, editing ? '保存教师' : '新增教师');
    },
  });
}

// ---------------------------------------------------------------------------
// 体育项目表单
// ---------------------------------------------------------------------------
function openActivityForm(item = null) {
  const editing = Boolean(item);
  const base = item || {
    name: '', category: '田径', intensity: 1, minGrade: 1, maxGrade: 12,
    venueTypes: ['田径场'], equipment: [], color: ACTIVITY_COLORS[0], enabled: true, description: '',
  };
  let intensity = Number(base.intensity) || 1;
  let color = base.color || ACTIVITY_COLORS[0];
  let equipment = deepClone(base.equipment || []);
  const eqAll = state.data.equipment || [];
  const checkedVenues = new Set(base.venueTypes || []);

  const modal = openModal({
    title: editing ? `编辑体育项目 · ${item.name}` : '新增体育项目',
    subtitle: '配置类别、强度、适用年级、场地类型与器材需求；这些字段共同参与年级适配与冲突检测',
    iconName: 'activity',
    size: 'lg',
    body: `
      <div class="form-grid">
        <div class="field">
          <label class="field-label" for="af-name">项目名称 <span class="req">*</span></label>
          <input class="input" id="af-name" maxlength="40" value="${esc(base.name)}" placeholder="如：篮球乐园" />
        </div>
        <div class="field">
          <label class="field-label" for="af-category">项目类别 <span class="req">*</span></label>
          <select class="select" id="af-category">${CATEGORIES.map((c) => `<option value="${c}" ${c === base.category ? 'selected' : ''}>${c}</option>`).join('')}</select>
        </div>
        <div class="field">
          <label class="field-label" for="af-min">最低适用年级</label>
          <select class="select" id="af-min">${Array.from({ length: 12 }, (_, i) => i + 1).map((n) => `<option value="${n}" ${n === Number(base.minGrade) ? 'selected' : ''}>${LEVEL_LABELS[n]}（${n} 级）</option>`).join('')}</select>
        </div>
        <div class="field">
          <label class="field-label" for="af-max">最高适用年级</label>
          <select class="select" id="af-max">${Array.from({ length: 12 }, (_, i) => i + 1).map((n) => `<option value="${n}" ${n === Number(base.maxGrade) ? 'selected' : ''}>${LEVEL_LABELS[n]}（${n} 级）</option>`).join('')}</select>
        </div>
      </div>

      <div class="form-section-label">${icon('zap', 14)} 活动强度 <span class="badge badge-hard" style="font-weight:600">影响年级强度上限</span></div>
      <div class="seg" id="af-intensity">
        ${[1, 2, 3].map((i) => `<button type="button" class="seg-btn ${i === intensity ? 'active' : ''}" data-intensity="${i}">${icon('activity', 13)} ${INTENSITY[i].label} · ${INTENSITY[i].load} 分</button>`).join('')}
      </div>
      <div class="field-hint" id="af-intensity-hint" style="margin-top:6px">${esc(INTENSITY[intensity].desc)}</div>

      <div class="form-section-label">${icon('mapPin', 14)} 可使用的场地类型 <span class="req" style="color:var(--red)">*</span></div>
      <div class="check-grid" id="af-venues">
        ${VENUE_TYPES.map((t) => `<label class="check-chip"><input type="checkbox" value="${esc(t)}" ${checkedVenues.has(t) ? 'checked' : ''} /><span>${esc(t)}</span></label>`).join('')}
      </div>
      <div class="field-hint" style="margin-top:6px">自动排课与手动排课时，只允许选择类型在此列表内、且容量不小于班级人数的启用场地。</div>

      <div class="form-section-label">${icon('box', 14)} 每班器材需求</div>
      <div class="eq-rows" id="af-eq-rows"></div>
      <button class="btn btn-ghost btn-sm" type="button" id="af-add-eq" style="margin-top:8px">${icon('plus', 14)} 添加器材需求</button>
      <div class="field-hint" style="margin-top:6px">同一时段多个班级同时上课时，各项目器材需求之和不得超过库存数量。</div>

      <div class="form-section-label">${icon('edit', 14)} 展示颜色与说明</div>
      <div class="color-swatches" id="af-colors">
        ${ACTIVITY_COLORS.map((c) => `<button type="button" class="color-swatch ${c.toUpperCase() === color.toUpperCase() ? 'active' : ''}" data-color="${c}" style="background:${c}" title="${c}" aria-label="选择颜色 ${c}"></button>`).join('')}
      </div>
      <div class="form-grid" style="margin-top:12px">
        <div class="field span-full">
          <label class="field-label" for="af-desc">项目说明</label>
          <textarea class="textarea" id="af-desc" maxlength="300" placeholder="如：运球、传接球与分组对抗，运动强度较高，注意控制负荷。">${esc(base.description || '')}</textarea>
        </div>
        <div class="field span-full">
          <label class="switch"><input type="checkbox" id="af-enabled" ${base.enabled !== false ? 'checked' : ''} /><span class="switch-track"></span><span class="switch-text">启用该项目（参与自动排课与手动选择）</span></label>
        </div>
      </div>`,
    footer: formFooter(editing ? '保存项目' : '新增项目'),
    onMount: ({ body, footer }) => {
      // 强度切换
      body.querySelectorAll('#af-intensity [data-intensity]').forEach((btn) => btn.addEventListener('click', () => {
        intensity = Number(btn.dataset.intensity);
        body.querySelectorAll('#af-intensity .seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.intensity) === intensity));
        body.querySelector('#af-intensity-hint').textContent = INTENSITY[intensity].desc;
      }));
      // 颜色
      body.querySelectorAll('#af-colors .color-swatch').forEach((btn) => btn.addEventListener('click', () => {
        color = btn.dataset.color;
        body.querySelectorAll('#af-colors .color-swatch').forEach((b) => b.classList.toggle('active', b.dataset.color === color));
      }));
      // 器材行
      const eqWrap = body.querySelector('#af-eq-rows');
      function renderEqRows() {
        if (!eqAll.length) {
          eqWrap.innerHTML = '<div class="muted" style="font-size:12.5px">还没有登记任何器材，请先到「器材」页添加。</div>';
          return;
        }
        if (equipment.length === 0) {
          eqWrap.innerHTML = '<div class="muted" style="font-size:12.5px;padding:6px 0">暂未配置器材需求（可点击下方按钮添加）。</div>';
          return;
        }
        eqWrap.innerHTML = equipment.map((row, i) => {
          const usedElse = new Set(equipment.filter((_, j) => j !== i).map((r) => r.equipmentId));
          const opts = eqAll.map((e) => `<option value="${e.id}" ${e.id === row.equipmentId ? 'selected' : ''} ${usedElse.has(e.id) ? 'disabled' : ''}>${esc(e.name)}（库存 ${e.quantity}${esc(e.unit || '')}）</option>`).join('');
          return `<div class="eq-row">
            <select class="select input-sm" data-eq-select="${i}">${opts}</select>
            <div class="input-affix"><input class="input input-sm" type="number" min="1" max="999" data-eq-qty="${i}" value="${Number(row.quantity) || 1}" /><span class="input-affix-unit">每班</span></div>
            <button type="button" class="icon-btn danger" data-eq-remove="${i}" title="移除该器材">${icon('x', 16)}</button>
          </div>`;
        }).join('');
        eqWrap.querySelectorAll('[data-eq-select]').forEach((sel) => sel.addEventListener('change', () => {
          equipment[Number(sel.dataset.eqSelect)].equipmentId = sel.value;
          renderEqRows();
        }));
        eqWrap.querySelectorAll('[data-eq-qty]').forEach((inp) => inp.addEventListener('input', () => {
          equipment[Number(inp.dataset.eqQty)].quantity = Number(inp.value) || 1;
        }));
        eqWrap.querySelectorAll('[data-eq-remove]').forEach((btn) => btn.addEventListener('click', () => {
          equipment.splice(Number(btn.dataset.eqRemove), 1);
          renderEqRows();
        }));
      }
      renderEqRows();
      body.querySelector('#af-add-eq').addEventListener('click', () => {
        if (!eqAll.length) return toast('请先到「器材」页添加器材', 'warning');
        if (equipment.length >= 8) return toast('最多配置 8 种器材需求', 'warning');
        const used = new Set(equipment.map((r) => r.equipmentId));
        const next = eqAll.find((e) => !used.has(e.id));
        if (!next) return toast('所有器材都已添加', 'warning');
        equipment.push({ equipmentId: next.id, quantity: next.name.includes('球拍') ? 20 : 10 });
        renderEqRows();
      });

      bindFormSave(footer, async () => {
        const name = body.querySelector('#af-name').value.trim();
        if (!name) { toast('请填写项目名称', 'warning'); body.querySelector('#af-name').focus(); return false; }
        const minGrade = Number(body.querySelector('#af-min').value);
        const maxGrade = Number(body.querySelector('#af-max').value);
        if (minGrade > maxGrade) { toast('最低适用年级不能高于最高适用年级', 'warning'); return false; }
        const venueTypes = [...body.querySelectorAll('#af-venues input:checked')].map((el) => el.value);
        if (venueTypes.length === 0) { toast('请至少选择一种场地类型', 'warning'); return false; }
        const eqIds = equipment.map((r) => r.equipmentId);
        if (new Set(eqIds).size !== eqIds.length) { toast('同一器材只需配置一次', 'warning'); return false; }
        const payload = {
          name, category: body.querySelector('#af-category').value, intensity, minGrade, maxGrade, venueTypes,
          equipment: equipment.map((r) => ({ equipmentId: r.equipmentId, quantity: Number(r.quantity) || 1 })),
          color, enabled: body.querySelector('#af-enabled').checked, description: body.querySelector('#af-desc').value.trim(),
        };
        const res = await saveEntity({ method: editing ? 'PUT' : 'POST', path: editing ? `/api/activities/${item.id}` : '/api/activities', payload });
        return Boolean(res);
      }, editing ? '保存项目' : '新增项目');
    },
  });
  return modal;
}

// ---------------------------------------------------------------------------
// 场地表单
// ---------------------------------------------------------------------------
function openVenueForm(item = null) {
  const editing = Boolean(item);
  const sem = getSemester();
  const days = sem?.daysPerWeek || 5;
  const periods = sem?.periods || createDefaultPeriods();
  const base = item || { name: '', type: '篮球场', capacity: 50, indoor: false, enabled: true, unavailableSlots: [], note: '' };
  const selectedSlots = new Set(base.unavailableSlots || []);
  openModal({
    title: editing ? `编辑场地 · ${item.name}` : '新增场地',
    subtitle: '场地是排课的基本占用单位：同一时段只能安排一个班级，容量不得小于班级人数',
    iconName: 'mapPin',
    size: 'md',
    body: `
      <div class="form-grid">
        <div class="field">
          <label class="field-label" for="vf-name">场地名称 <span class="req">*</span></label>
          <input class="input" id="vf-name" maxlength="40" value="${esc(base.name)}" placeholder="如：篮球场C" />
        </div>
        <div class="field">
          <label class="field-label" for="vf-type">场地类型 <span class="req">*</span></label>
          <select class="select" id="vf-type">${VENUE_TYPES.map((t) => `<option value="${t}" ${t === base.type ? 'selected' : ''}>${t}</option>`).join('')}</select>
          <div class="field-hint">体育项目按场地类型匹配可用场地</div>
        </div>
        <div class="field">
          <label class="field-label" for="vf-cap">可容纳人数 <span class="req">*</span></label>
          <div class="input-affix"><input class="input" type="number" id="vf-cap" min="1" max="2000" value="${base.capacity}" /><span class="input-affix-unit">人</span></div>
        </div>
        <div class="field">
          <label class="field-label">场地环境</label>
          <div style="display:flex;gap:16px;align-items:center;height:40px;flex-wrap:wrap">
            <label class="switch"><input type="checkbox" id="vf-indoor" ${base.indoor ? 'checked' : ''} /><span class="switch-track"></span><span class="switch-text">室内场地</span></label>
            <label class="switch"><input type="checkbox" id="vf-enabled" ${base.enabled !== false ? 'checked' : ''} /><span class="switch-track"></span><span class="switch-text">启用</span></label>
          </div>
        </div>
      </div>
      <div class="form-section-label">${icon('clock', 14)} 场地不可用时段 <span class="muted" style="font-weight:400;font-size:11.5px" id="vf-slot-count">已标记 ${selectedSlots.size} 个不可用时段</span></div>
      ${slotGridHtml(days, periods, selectedSlots)}
      <div class="field-hint" style="margin-top:7px">如场地维修、校队训练或外借时段，点击对应格子标记为不可用（红色斜纹）。</div>
      <div class="field" style="margin-top:12px">
        <label class="field-label" for="vf-note">备注</label>
        <textarea class="textarea" id="vf-note" maxlength="200" placeholder="如：室外塑胶全场，雨天不可用。">${esc(base.note || '')}</textarea>
      </div>`,
    footer: formFooter(editing ? '保存场地' : '新增场地'),
    onMount: ({ body, footer }) => {
      bindSlotGrid(body, selectedSlots, body.querySelector('#vf-slot-count'));
      bindFormSave(footer, async () => {
        const name = body.querySelector('#vf-name').value.trim();
        if (!name) { toast('请填写场地名称', 'warning'); body.querySelector('#vf-name').focus(); return false; }
        const payload = {
          name, type: body.querySelector('#vf-type').value,
          capacity: Number(body.querySelector('#vf-cap').value),
          indoor: body.querySelector('#vf-indoor').checked,
          enabled: body.querySelector('#vf-enabled').checked,
          unavailableSlots: [...selectedSlots],
          note: body.querySelector('#vf-note').value.trim(),
        };
        const res = await saveEntity({ method: editing ? 'PUT' : 'POST', path: editing ? `/api/venues/${item.id}` : '/api/venues', payload });
        return Boolean(res);
      }, editing ? '保存场地' : '新增场地');
    },
  });
}

// ---------------------------------------------------------------------------
// 器材表单
// ---------------------------------------------------------------------------
function openEquipmentForm(item = null) {
  const editing = Boolean(item);
  const base = item || { name: '', quantity: 30, unit: '个', note: '' };
  openModal({
    title: editing ? `编辑器材 · ${item.name}` : '新增器材',
    subtitle: '库存数量是同一时段多个班级器材需求之和的上限',
    iconName: 'box',
    size: 'sm',
    body: `
      <div class="form-grid">
        <div class="field span-full">
          <label class="field-label" for="ef-name">器材名称 <span class="req">*</span></label>
          <input class="input" id="ef-name" maxlength="40" value="${esc(base.name)}" placeholder="如：篮球" />
        </div>
        <div class="field">
          <label class="field-label" for="ef-qty">库存数量 <span class="req">*</span></label>
          <input class="input" type="number" id="ef-qty" min="0" max="9999" value="${base.quantity}" />
        </div>
        <div class="field">
          <label class="field-label" for="ef-unit">计量单位 <span class="req">*</span></label>
          <input class="input" id="ef-unit" maxlength="8" value="${esc(base.unit || '个')}" placeholder="个 / 副 / 根 / 块" />
        </div>
        <div class="field span-full">
          <label class="field-label" for="ef-note">备注</label>
          <textarea class="textarea" id="ef-note" maxlength="200" placeholder="如：标准 7 号/5 号球，分两个球筐存放。">${esc(base.note || '')}</textarea>
        </div>
      </div>`,
    footer: formFooter(editing ? '保存器材' : '新增器材'),
    onMount: ({ body, footer }) => {
      bindFormSave(footer, async () => {
        const name = body.querySelector('#ef-name').value.trim();
        if (!name) { toast('请填写器材名称', 'warning'); body.querySelector('#ef-name').focus(); return false; }
        const payload = {
          name, quantity: Number(body.querySelector('#ef-qty').value), unit: body.querySelector('#ef-unit').value.trim(),
          note: body.querySelector('#ef-note').value.trim(),
        };
        const res = await saveEntity({ method: editing ? 'PUT' : 'POST', path: editing ? `/api/equipment/${item.id}` : '/api/equipment', payload });
        return Boolean(res);
      }, editing ? '保存器材' : '新增器材');
    },
  });
}

// ---------------------------------------------------------------------------
// 学期表单（含作息时间编辑）
// ---------------------------------------------------------------------------
function addMinutes(hhmm, minutes) {
  const [h, m] = String(hhmm || '08:00').split(':').map(Number);
  const total = Math.min(23 * 60 + 59, Math.max(0, (h || 0) * 60 + (m || 0) + minutes));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function openSemesterForm(item = null) {
  const editing = Boolean(item);
  const cur = getSemester();
  const base = item || {
    name: '', startDate: '', endDate: '', daysPerWeek: cur?.daysPerWeek || 5,
    periods: deepClone(cur?.periods || createDefaultPeriods()),
  };
  const periods = deepClone(base.periods && base.periods.length ? base.periods : createDefaultPeriods());
  const dayChoices = [...new Set([3, 4, 5, 6, Number(base.daysPerWeek) || 5])].filter((n) => n >= 1 && n <= 7).sort((a, b) => a - b);

  const modal = openModal({
    title: editing ? `编辑学期 · ${item.name}` : '新建学期',
    subtitle: editing ? '调整学期名称、日期与作息时间；缩减天数或节次前需确保已有课表能容纳' : '新学期会继承当前学期的排课规则；创建后可分别维护各自的课表',
    iconName: 'calendar',
    size: 'lg',
    body: `
      ${!editing ? `<div class="banner banner-info" style="margin-bottom:13px"><span class="banner-icon">${icon('info', 16)}</span><div class="banner-main"><div class="banner-title">继承自「${esc(cur?.name || '默认设置')}」</div><div class="banner-desc">新学期的排课规则与作息时间默认复制当前学期；新学期的课表为空，可单独自动排课，不会影响原学期。</div></div></div>` : ''}
      <div class="form-grid">
        <div class="field span-2">
          <label class="field-label" for="sf-name">学期名称 <span class="req">*</span></label>
          <input class="input" id="sf-name" maxlength="60" value="${esc(base.name)}" placeholder="如：2026—2027学年 第二学期" />
        </div>
        <div class="field">
          <label class="field-label" for="sf-start">开学日期</label>
          <input class="input" id="sf-start" type="date" value="${esc(base.startDate || '')}" />
        </div>
        <div class="field">
          <label class="field-label" for="sf-end">放假日期</label>
          <input class="input" id="sf-end" type="date" value="${esc(base.endDate || '')}" />
        </div>
        <div class="field">
          <label class="field-label" for="sf-days">每周上课天数 <span class="req">*</span></label>
          <select class="select" id="sf-days">${dayChoices.map((n) => `<option value="${n}" ${n === Number(base.daysPerWeek) ? 'selected' : ''}>${n} 天（${Array.from({ length: n }, (_, i) => dayName(i + 1)).join('、')}）</option>`).join('')}</select>
        </div>
        <div class="field">
          <label class="field-label">每天节次数</label>
          <div class="input-affix"><input class="input" id="sf-period-count" value="${periods.length} 节" disabled /><span class="input-affix-unit">含上午 / 下午</span></div>
        </div>
        ${!editing ? `<div class="field span-2"><label class="switch"><input type="checkbox" id="sf-activate" checked /><span class="switch-track"></span><span class="switch-text">创建后立即设为当前学期</span></label></div>` : ''}
      </div>
      <div class="form-section-label" style="margin-top:16px">${icon('clock', 14)} 作息时间表 <span class="muted" style="font-weight:400;font-size:11.5px">（每天 1–12 节，结束时间需晚于开始时间）</span></div>
      <div class="period-editor" id="sf-periods"></div>
      <button class="btn btn-ghost btn-sm" type="button" id="sf-add-period" style="margin-top:8px">${icon('plus', 14)} 添加一节</button>
      <div class="field-hint" style="margin-top:7px">调整节次时间不会影响已排课时段；若减少上课天数或节次数，已有课表中超出范围的课时会阻止保存并提示数量。</div>`,
    footer: formFooter(editing ? '保存学期' : '创建学期'),
    onMount: ({ body, footer }) => {
      const wrap = body.querySelector('#sf-periods');
      const countEl = body.querySelector('#sf-period-count');
      function renderPeriods() {
        wrap.innerHTML = periods.map((p, i) => `<div class="period-row" data-pi="${i}">
          <span class="period-no">${i + 1}</span>
          <input class="input input-sm" data-p-field="label" maxlength="12" value="${esc(p.label || '')}" placeholder="节次名称" aria-label="第 ${i + 1} 节名称" />
          <input class="input input-sm" type="time" data-p-field="start" value="${esc(p.start || '')}" aria-label="第 ${i + 1} 节开始时间" />
          <span class="period-dash">–</span>
          <input class="input input-sm" type="time" data-p-field="end" value="${esc(p.end || '')}" aria-label="第 ${i + 1} 节结束时间" />
          <button type="button" class="icon-btn danger" data-p-remove="${i}" title="删除该节次" ${periods.length <= 1 ? 'disabled' : ''}>${icon('trash', 15)}</button>
        </div>`).join('');
        countEl.value = `${periods.length} 节`;
        wrap.querySelectorAll('[data-p-field]').forEach((inp) => inp.addEventListener('input', () => {
          const i = Number(inp.closest('[data-pi]').dataset.pi);
          periods[i][inp.dataset.pField] = inp.value;
        }));
        wrap.querySelectorAll('[data-p-remove]').forEach((btn) => btn.addEventListener('click', () => {
          if (periods.length <= 1) return;
          periods.splice(Number(btn.dataset.pRemove), 1);
          renderPeriods();
        }));
        const addBtn = body.querySelector('#sf-add-period');
        if (addBtn) addBtn.disabled = periods.length >= 12;
      }
      renderPeriods();
      body.querySelector('#sf-add-period').addEventListener('click', () => {
        if (periods.length >= 12) return toast('每天最多设置 12 节', 'warning');
        const last = periods[periods.length - 1];
        const start = last?.end ? addMinutes(last.end, 10) : '08:00';
        const end = last?.end ? addMinutes(start, 45) : '08:45';
        periods.push({ label: `第${periods.length + 1}节`, start, end });
        renderPeriods();
      });

      bindFormSave(footer, async () => {
        const name = body.querySelector('#sf-name').value.trim();
        if (!name) { toast('请填写学期名称', 'warning'); body.querySelector('#sf-name').focus(); return false; }
        for (let i = 0; i < periods.length; i += 1) {
          const p = periods[i];
          if (!String(p.label || '').trim()) { toast(`请填写第 ${i + 1} 节名称`, 'warning'); return false; }
          if (!p.start || !p.end) { toast(`请补全第 ${i + 1} 节的开始与结束时间`, 'warning'); return false; }
          if (p.start >= p.end) { toast(`第 ${i + 1} 节的结束时间必须晚于开始时间`, 'warning'); return false; }
        }
        const startDate = body.querySelector('#sf-start').value;
        const endDate = body.querySelector('#sf-end').value;
        if (startDate && endDate && startDate > endDate) { toast('放假日期不能早于开学日期', 'warning'); return false; }
        const payload = { name, startDate, endDate, daysPerWeek: Number(body.querySelector('#sf-days').value), periods: periods.map((p) => ({ label: p.label.trim(), start: p.start, end: p.end })) };
        if (!editing) {
          payload.copyFromSemesterId = cur?.id;
          payload.activate = body.querySelector('#sf-activate').checked;
        }
        const res = await saveEntity({
          method: editing ? 'PUT' : 'POST',
          path: editing ? `/api/semesters/${item.id}` : '/api/semesters',
          payload,
          onSaved: (saved) => {
            if (!editing && saved.semester?.isActive) {
              state.semesterId = saved.semester.id;
              state.scheduleView = { type: state.scheduleView.type, id: null };
              state.lastAutoReport = null;
              renderApp();
            }
          },
        });
        return Boolean(res);
      }, editing ? '保存学期' : '创建学期');
    },
  });
  return modal;
}

// ---------------------------------------------------------------------------
// 表格渲染
// ---------------------------------------------------------------------------
function addButtonFor(tabKey) {
  return `<button class="btn btn-primary btn-sm" type="button" data-add-main>${icon('plus', 15)} ${tabMeta(tabKey).addLabel}</button>`;
}

function gradeRows() {
  const counts = new Map();
  for (const c of state.data.classes) counts.set(c.gradeId, (counts.get(c.gradeId) || 0) + 1);
  return [...state.data.grades].sort((a, b) => a.level - b.level).map((g) => `
    <tr>
      <td><div class="name-cell"><div class="name-mark">${esc(LEVEL_LABELS[g.level]?.[0] || '年')}</div><div><div class="cell-strong">${esc(g.name)}</div><div class="cell-sub">${LEVEL_LABELS[g.level] || ''} · ${g.level} 级</div></div></div></td>
      <td><span class="stage-pill stage-${esc(g.stage)}">${esc(g.stage)}</span></td>
      <td><span class="num-strong">${g.weeklyHours}</span> 节</td>
      <td>${g.maxHighIntensityPerWeek} 节</td>
      <td>${g.maxHighIntensityPerDay} 节</td>
      <td>${g.maxWeeklyLoad} 分</td>
      <td>${counts.get(g.id) || 0} 个</td>
      <td class="col-actions"><div class="actions"><button class="icon-btn" type="button" data-edit-id="${g.id}" title="编辑年级" aria-label="编辑年级">${icon('edit', 16)}</button><button class="icon-btn danger" type="button" data-del-id="${g.id}" title="删除年级" aria-label="删除年级">${icon('trash', 16)}</button></div></td>
    </tr>`).join('');
}

function classRows() {
  const grades = new Map(state.data.grades.map((g) => [g.id, g]));
  return state.data.classes.map((c) => {
    const g = grades.get(c.gradeId);
    const hasOverride = c.weeklyHoursOverride !== null && c.weeklyHoursOverride !== undefined;
    return `<tr>
      <td><div class="cell-strong">${esc(c.name)}</div><div class="cell-sub">${esc(c.note || '标准班额')}</div></td>
      <td>${esc(g?.name || '未设置')}<div class="cell-sub">${esc(g?.stage || '')}</div></td>
      <td><span class="num-strong">${c.studentCount}</span> 人</td>
      <td>${hasOverride ? `<span class="num-strong">${c.weeklyHoursOverride}</span> 节 <span class="badge badge-info">自定义</span>` : `<span class="num-strong">${g?.weeklyHours ?? '—'}</span> 节 <span class="badge badge-neutral">继承年级</span>`}</td>
      <td>${c.enabled === false ? '<span class="badge badge-neutral">停用</span>' : '<span class="badge badge-ok">启用</span>'}</td>
      <td class="col-actions"><div class="actions"><button class="icon-btn" type="button" data-edit-id="${c.id}" title="编辑班级" aria-label="编辑班级">${icon('edit', 16)}</button><button class="icon-btn danger" type="button" data-del-id="${c.id}" title="删除班级" aria-label="删除班级">${icon('trash', 16)}</button></div></td>
    </tr>`;
  }).join('');
}

function teacherRows() {
  const actMap = new Map(state.data.activities.map((a) => [a.id, a]));
  const lessonCount = new Map();
  for (const l of currentLessons()) lessonCount.set(l.teacherId, (lessonCount.get(l.teacherId) || 0) + 1);
  const sem = getSemester();
  return state.data.teachers.map((t) => {
    const acts = (t.activityIds || []).map((id) => actMap.get(id)).filter(Boolean);
    const actsHtml = acts.length
      ? `<div class="chip-list">${acts.slice(0, 3).map((a) => `<span class="chip"><span class="chip-dot" style="background:${a.color}"></span>${esc(a.name)}</span>`).join('')}${acts.length > 3 ? `<span class="chip">+${acts.length - 3}</span>` : ''}</div>`
      : '<span class="badge badge-neutral">不限项目</span>';
    const slots = t.unavailableSlots || [];
    const slotText = slots.length
      ? slots.slice(0, 3).map((s) => { const [d, p] = s.split('-').map(Number); return `${dayName(d)}第${p}节`; }).join('、') + (slots.length > 3 ? ` 等 ${slots.length} 个` : '')
      : '无';
    return `<tr>
      <td><div class="name-cell"><div class="name-mark round">${esc((t.name || '师').slice(0, 1))}</div><div><div class="cell-strong">${esc(t.name)} ${t.enabled === false ? '<span class="badge badge-neutral">停用</span>' : ''}</div><div class="cell-sub">${esc(t.title || '体育教师')}${t.phone ? ` · ${esc(t.phone)}` : ''}</div></div></div></td>
      <td>${actsHtml}</td>
      <td><span class="num-strong">${t.maxWeeklyPeriods}</span> / 周<div class="cell-sub">${t.maxDailyPeriods} 节 / 天</div></td>
      <td>${slots.length ? `<span class="badge badge-warn" title="${esc(slots.map((s) => { const [d, p] = s.split('-').map(Number); return `${dayName(d)}第${p}节`; }).join('、'))}">${slots.length} 个时段</span><div class="cell-sub">${esc(slotText)}</div>` : '<span class="muted">无</span>'}</td>
      <td><span class="num-strong">${lessonCount.get(t.id) || 0}</span> 节<div class="cell-sub">${sem?.name ? '本学期' : ''}</div></td>
      <td class="col-actions"><div class="actions"><button class="icon-btn" type="button" data-edit-id="${t.id}" title="编辑教师" aria-label="编辑教师">${icon('edit', 16)}</button><button class="icon-btn danger" type="button" data-del-id="${t.id}" title="删除教师" aria-label="删除教师">${icon('trash', 16)}</button></div></td>
    </tr>`;
  }).join('');
}

function activityRows() {
  const eqMap = new Map(state.data.equipment.map((e) => [e.id, e]));
  const lessonCount = new Map();
  for (const l of currentLessons()) lessonCount.set(l.activityId, (lessonCount.get(l.activityId) || 0) + 1);
  return state.data.activities.map((a) => {
    const eqText = (a.equipment || []).map((r) => `${eqMap.get(r.equipmentId)?.name || '未知'}×${r.quantity}`).join('、') || '无';
    const venues = activityVenueTypes(a);
    return `<tr>
      <td><div class="name-cell"><div class="name-mark color" style="background:${a.color};border-radius:9px"></div><div><div class="cell-strong">${esc(a.name)} ${a.enabled === false ? '<span class="badge badge-neutral">停用</span>' : ''}</div><div class="cell-sub">${esc(a.category)} · ${esc(a.description || '')}</div></div></div></td>
      <td>${intensityBadge(a.intensity)}<div class="cell-sub">负荷 ${INTENSITY[Number(a.intensity) || 1].load} 分</div></td>
      <td><span class="num-strong">${a.minGrade}–${a.maxGrade}</span> 年级</td>
      <td><div class="chip-list">${venues.map((v) => `<span class="chip">${esc(v)}</span>`).join('')}</div></td>
      <td style="max-width:210px"><div class="cell-sub" style="margin-top:0;color:var(--ink-2)">${esc(eqText)}</div></td>
      <td><span class="num-strong">${lessonCount.get(a.id) || 0}</span> 节</td>
      <td class="col-actions"><div class="actions"><button class="icon-btn" type="button" data-edit-id="${a.id}" title="编辑项目" aria-label="编辑项目">${icon('edit', 16)}</button><button class="icon-btn danger" type="button" data-del-id="${a.id}" title="删除项目" aria-label="删除项目">${icon('trash', 16)}</button></div></td>
    </tr>`;
  }).join('');
}

function venueRows() {
  const lessonCount = new Map();
  for (const l of currentLessons()) lessonCount.set(l.venueId, (lessonCount.get(l.venueId) || 0) + 1);
  return state.data.venues.map((v) => {
    const slots = v.unavailableSlots || [];
    return `<tr>
      <td><div class="name-cell"><div class="name-mark" style="background:${v.indoor ? 'var(--blue-bg)' : 'var(--brand-50)'};color:${v.indoor ? 'var(--blue)' : 'var(--brand)'}">${icon(v.indoor ? 'school' : 'mapPin', 15)}</div><div><div class="cell-strong">${esc(v.name)} ${v.enabled === false ? '<span class="badge badge-neutral">停用</span>' : ''}</div><div class="cell-sub">${v.indoor ? '室内场地' : '室外场地'}${v.note ? ` · ${esc(v.note)}` : ''}</div></div></div></td>
      <td><span class="chip">${esc(v.type)}</span></td>
      <td><span class="num-strong">${v.capacity}</span> 人</td>
      <td>${slots.length ? `<span class="badge badge-warn">${slots.length} 个时段不可用</span>` : '<span class="muted">全天可用</span>'}</td>
      <td><span class="num-strong">${lessonCount.get(v.id) || 0}</span> 节</td>
      <td class="col-actions"><div class="actions"><button class="icon-btn" type="button" data-edit-id="${v.id}" title="编辑场地" aria-label="编辑场地">${icon('edit', 16)}</button><button class="icon-btn danger" type="button" data-del-id="${v.id}" title="删除场地" aria-label="删除场地">${icon('trash', 16)}</button></div></td>
    </tr>`;
  }).join('');
}

function equipmentRows() {
  const usedBy = new Map();
  for (const a of state.data.activities) {
    for (const r of a.equipment || []) {
      if (!usedBy.has(r.equipmentId)) usedBy.set(r.equipmentId, []);
      usedBy.get(r.equipmentId).push(a);
    }
  }
  return state.data.equipment.map((e) => {
    const acts = usedBy.get(e.id) || [];
    return `<tr>
      <td><div class="name-cell"><div class="name-mark">${icon('box', 16)}</div><div><div class="cell-strong">${esc(e.name)}</div><div class="cell-sub">${esc(e.note || '体育器材')}</div></div></div></td>
      <td><span class="num-strong">${e.quantity}</span> ${esc(e.unit || '')}${Number(e.quantity) === 0 ? ' <span class="badge badge-danger">库存为 0</span>' : ''}</td>
      <td>${acts.length ? `<div class="chip-list">${acts.slice(0, 4).map((a) => `<span class="chip"><span class="chip-dot" style="background:${a.color}"></span>${esc(a.name)}</span>`).join('')}${acts.length > 4 ? `<span class="chip">+${acts.length - 4}</span>` : ''}</div>` : '<span class="muted">未被项目使用</span>'}</td>
      <td class="col-actions"><div class="actions"><button class="icon-btn" type="button" data-edit-id="${e.id}" title="编辑器材" aria-label="编辑器材">${icon('edit', 16)}</button><button class="icon-btn danger" type="button" data-del-id="${e.id}" title="删除器材" aria-label="删除器材">${icon('trash', 16)}</button></div></td>
    </tr>`;
  }).join('');
}

function matchesQuery(tabKey, item, q) {
  if (!q) return true;
  const s = q.toLowerCase();
  if (tabKey === 'grades') return `${item.name} ${item.stage} ${item.level}`.toLowerCase().includes(s);
  if (tabKey === 'classes') return `${item.name} ${gradeNameOf(item.gradeId)}`.toLowerCase().includes(s);
  if (tabKey === 'teachers') {
    const names = (item.activityIds || []).map((id) => state.data.activities.find((a) => a.id === id)?.name || '').join(' ');
    return `${item.name} ${item.title || ''} ${item.phone || ''} ${names}`.toLowerCase().includes(s);
  }
  if (tabKey === 'activities') return `${item.name} ${item.category} ${item.description || ''}`.toLowerCase().includes(s);
  if (tabKey === 'venues') return `${item.name} ${item.type} ${item.note || ''}`.toLowerCase().includes(s);
  if (tabKey === 'equipment') return `${item.name} ${item.note || ''}`.toLowerCase().includes(s);
  return true;
}

const EMPTY_CONFIG = {
  grades: { iconName: 'graduation', title: '还没有年级', desc: '年级用于定义每周课时与活动强度上限，是排课规则的基础。', btn: '新增年级' },
  classes: { iconName: 'school', title: '还没有班级', desc: '添加班级并设置人数与每周课时后，才能为班级排课。', btn: '新增班级' },
  teachers: { iconName: 'users', title: '还没有体育教师', desc: '添加教师、专长与不可用时段，自动排课才能分配授课教师。', btn: '新增教师' },
  activities: { iconName: 'activity', title: '还没有体育项目', desc: '配置项目强度、适用年级、场地类型与器材需求。', btn: '新增项目' },
  venues: { iconName: 'mapPin', title: '还没有场地', desc: '添加田径场、球场、体育馆等场地，并设置容量与不可用时段。', btn: '新增场地' },
  equipment: { iconName: 'box', title: '还没有器材', desc: '登记篮球、跳绳等器材库存，系统会校验同时段使用量。', btn: '新增器材' },
};

function openFormFor(tabKey, item = null) {
  if (tabKey === 'grades') openGradeForm(item);
  else if (tabKey === 'classes') openClassForm(item);
  else if (tabKey === 'teachers') openTeacherForm(item);
  else if (tabKey === 'activities') openActivityForm(item);
  else if (tabKey === 'venues') openVenueForm(item);
  else if (tabKey === 'equipment') openEquipmentForm(item);
  else openSemesterForm(item);
}

function tableMeta(tabKey) {
  if (tabKey === 'grades') return { head: ['年级', '学段', '每周课时', '高强度周上限', '单日高强度上限', '周负荷上限', '班级数', '操作'], rows: gradeRows, note: '年级的每周课时与强度上限会实时参与自动排课与冲突检测，可在「排课规则」中统一调整。' };
  if (tabKey === 'classes') return { head: ['班级', '所属年级', '人数', '每周课时', '状态', '操作'], rows: classRows, note: '已排课的班级不能直接删除（含历史存档）；可先将“启用”关闭使其退出后续排课。' };
  if (tabKey === 'teachers') return { head: ['教师', '擅长项目', '周 / 日上限', '不可用时段', '本学期课时', '操作'], rows: teacherRows, note: '教师周/日上限与不可用时段是硬约束；已排课的教师不能删除，可停用。' };
  if (tabKey === 'activities') return { head: ['体育项目', '强度', '适用年级', '场地类型', '器材需求（每班）', '已排课时', '操作'], rows: activityRows, note: '修改强度、适用年级、场地或器材后，当前课表会立即重检并可能产生冲突。' };
  if (tabKey === 'venues') return { head: ['场地', '类型', '容量', '不可用时段', '本学期课时', '操作'], rows: venueRows, note: '同一场地同一时段只能安排一个班级；容量不足或时段不可用都会被冲突检测拦截。' };
  return { head: ['器材', '库存数量', '使用项目', '操作'], rows: equipmentRows, note: '库存数量是同一时段所有班级器材需求之和的上限；被项目引用的器材不能直接删除。' };
}

function semesterTabHtml() {
  const curId = state.semesterId;
  const cards = state.data.semesters.map((sem) => {
    const lessons = state.data.lessons.filter((l) => l.semesterId === sem.id);
    const analysis = sem.id === curId ? state.analysis : analyzeSchedule(state.data, sem, lessons);
    const revCount = state.data.revisions.filter((r) => r.semesterId === sem.id).length;
    const active = sem.id === curId || sem.isActive;
    const firstP = sem.periods?.[0];
    const lastP = sem.periods?.[sem.periods.length - 1];
    return `<div class="sem-card ${active ? 'active' : ''}">
      <div class="sem-card-head">
        <div>
          <div class="sem-card-name">${esc(sem.name)}</div>
          <div style="font-size:12px;color:var(--ink-3);margin-top:2px">${esc(sem.startDate || '未设置开学日期')} 至 ${esc(sem.endDate || '未设置放假日期')}</div>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end">${active ? `<span class="badge badge-brand">${icon('star', 11)} 当前学期</span>` : ''}${analysis.conflictCount > 0 ? `<span class="badge badge-danger">${analysis.conflictCount} 项冲突</span>` : ''}</div>
      </div>
      <div class="sem-card-meta">
        <span class="chip">${icon('calendar', 12)} 每周 ${sem.daysPerWeek} 天</span>
        <span class="chip">${icon('clock', 12)} 每天 ${sem.periods.length} 节</span>
        <span class="chip">${icon('clock', 12)} ${esc(firstP?.start || '—')}–${esc(lastP?.end || '—')}</span>
        <span class="chip">${icon('sliders', 12)} 每班每日 ≤ ${sem.rules?.maxDailyPePerClass ?? 1} 节</span>
      </div>
      <div class="sem-card-stats">
        <div><div class="sem-stat-num">${analysis.coverage.totalScheduled}<span style="font-size:12px;color:var(--ink-3);font-weight:600"> / ${analysis.coverage.totalRequired}</span></div><div class="sem-stat-label">已排 / 应排课时</div></div>
        <div><div class="sem-stat-num" style="color:${analysis.coverage.incompleteClasses ? '#b06b0c' : 'var(--green)'}">${analysis.coverage.incompleteClasses}</div><div class="sem-stat-label">未排满班级</div></div>
        <div><div class="sem-stat-num">${revCount}</div><div class="sem-stat-label">课表存档</div></div>
      </div>
      <div class="sem-card-actions">
        ${!active ? `<button class="btn btn-primary btn-sm" type="button" data-sem-enter="${sem.id}">${icon('arrowRight', 14)} 切换到该学期</button>` : `<button class="btn btn-soft btn-sm" type="button" data-nav="timetable">${icon('calendar', 14)} 查看课表</button>`}
        <button class="btn btn-ghost btn-sm" type="button" data-sem-edit="${sem.id}">${icon('edit', 14)} 编辑</button>
        <button class="btn btn-ghost btn-sm" type="button" data-sem-delete="${sem.id}">${icon('trash', 14)} 删除</button>
      </div>
    </div>`;
  }).join('');

  return `
    <div class="card card-pad settings-card">
      <div class="card-head" style="margin-bottom:10px">
        <div>
          <div class="card-title">${icon('school', 17)} 学校信息</div>
          <div class="card-sub">学校名称会显示在侧边栏和打印课表的表头</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;max-width:520px">
        <input class="input" id="school-name-input" maxlength="40" value="${esc(state.data.meta?.schoolName || '')}" placeholder="学校名称" style="flex:1;min-width:220px" />
        <button class="btn btn-soft" type="button" id="school-save">${icon('save', 15)} 保存学校名称</button>
      </div>
    </div>
    <div class="section-head" style="margin-top:4px">
      <div><div class="section-title">${icon('calendar', 17)} 学期列表（${state.data.semesters.length}）</div><div class="section-desc">每个学期拥有独立的课表、规则与存档；切换学期后所有页面都会展示该学期的数据。</div></div>
      <button class="btn btn-primary btn-sm" type="button" data-add-main>${icon('plus', 15)} 新建学期</button>
    </div>
    <div class="sem-grid">${cards}</div>`;
}

// ---------------------------------------------------------------------------
// 主渲染
// ---------------------------------------------------------------------------
export function renderData(root) {
  const tabKey = TABS.some((t) => t.key === state.dataTab) ? state.dataTab : 'grades';
  state.dataTab = tabKey;
  const meta = tabMeta(tabKey);
  const query = state.dataSearch[tabKey] || '';
  const counts = {
    grades: state.data.grades.length, classes: state.data.classes.length, teachers: state.data.teachers.length,
    activities: state.data.activities.length, venues: state.data.venues.length, equipment: state.data.equipment.length,
    semesters: state.data.semesters.length,
  };

  root.innerHTML = `
    <div class="view-enter data-view">
      <div class="card data-top toolbar-card">
        <div class="data-tabs" role="tablist" aria-label="基础数据分类">
          ${TABS.map((t) => `<button class="data-tab ${t.key === tabKey ? 'active' : ''}" type="button" role="tab" aria-selected="${t.key === tabKey}" data-datatable="${t.key}">${icon(t.iconName, 14)} ${t.label}<span class="count">${counts[t.key]}</span></button>`).join('')}
        </div>
        <div class="data-tools">
          ${tabKey === 'semesters' ? '' : `<div class="input-group data-search">${icon('search', 15)}<input class="input input-sm" id="data-search" type="search" placeholder="${esc(meta.searchPh)}" value="${esc(query)}" aria-label="搜索${esc(meta.label)}" /></div>`}
          <button class="btn btn-primary btn-sm" type="button" data-add-main>${icon('plus', 15)} ${meta.addLabel}</button>
        </div>
      </div>
      <div id="data-slot"></div>
    </div>`;

  const slot = root.querySelector('#data-slot');

  function renderSlot() {
    if (tabKey === 'semesters') {
      const q = (state.dataSearch.semesters || '').trim().toLowerCase();
      if (q) {
        // 学期页搜索时只显示匹配的学期卡片较复杂；这里直接提示并清空过滤由用户重新输入更佳，简单起见忽略过滤仅保留全部
      }
      slot.innerHTML = semesterTabHtml();
      bindSlot();
      return;
    }
    const q = (state.dataSearch[tabKey] || '').trim().toLowerCase();
    const all = state.data[meta.collection] || [];
    const filtered = all.filter((item) => matchesQuery(tabKey, item, q));
    const table = tableMeta(tabKey);
    if (all.length === 0) {
      const ec = EMPTY_CONFIG[tabKey];
      slot.innerHTML = `<div class="card table-card"><div class="table-empty">${emptyState(ec.iconName, ec.title, ec.desc, `<button class="btn btn-primary" type="button" data-empty-add>${icon('plus', 15)} ${ec.btn}</button>`)}</div></div>`;
      slot.querySelector('[data-empty-add]')?.addEventListener('click', () => openFormFor(tabKey, null));
      return;
    }
    if (filtered.length === 0) {
      slot.innerHTML = `<div class="card table-card"><div class="table-empty">${emptyState('search', '没有找到匹配的记录', `没有与“${q}”匹配的${meta.label}，换个关键词试试。`, `<button class="btn btn-ghost" type="button" id="clear-search">清空搜索</button>`)}</div></div>`;
      slot.querySelector('#clear-search')?.addEventListener('click', () => {
        state.dataSearch[tabKey] = '';
        const input = root.querySelector('#data-search');
        if (input) { input.value = ''; input.focus(); }
        renderSlot();
      });
      return;
    }
    const infoBanners = {
      grades: `${icon('info', 15)} <span>年级的每周课时与强度上限是排课规则的默认值；修改后会立即重检当前课表，出现未排满或超额会给出提示。</span>`,
      teachers: `${icon('info', 15)} <span>周/日课时上限与不可用时段为硬约束；“擅长项目”影响自动排课的教师选择，是否强制匹配由排课规则决定。</span>`,
      activities: `${icon('info', 15)} <span>项目强度分为低（1 分）、中（2 分）、高（3 分）；高强度项目受年级周/日上限约束，器材需求参与同时段库存校验。</span>`,
      venues: `${icon('info', 15)} <span>每块场地同一时段只安排一个班级；容量需不小于班级人数，不可用时段不会被自动排课选中。</span>`,
      equipment: `${icon('info', 15)} <span>器材按“每班需求 × 同时段开班数”汇总校验，总和超过库存时冲突检测会指出缺口数量。</span>`,
    };
    slot.innerHTML = `
      ${infoBanners[tabKey] ? `<div class="banner banner-neutral" style="margin-bottom:12px"><span class="banner-icon">${icon('info', 15)}</span><div class="banner-main"><div class="banner-desc" style="margin-top:0;color:var(--ink-2)">${infoBanners[tabKey].replace(/^<svg[\s\S]*?<\/svg>\s*<span>/, '').replace(/<\/span>$/, '')}</div></div></div>` : ''}
      <div class="card table-card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr>${table.head.map((h, i) => `<th ${i === table.head.length - 1 ? 'style="text-align:right"' : ''}>${h}</th>`).join('')}</tr></thead>
            <tbody>${table.rows()}</tbody>
          </table>
        </div>
        <div class="table-foot"><span>${q ? `找到 ${filtered.length} 条匹配记录（共 ${all.length} 条）` : `共 ${all.length} 条记录`}</span><span>${esc(table.note)}</span></div>
      </div>`;
    bindSlot();
  }

  function bindSlot() {
    slot.querySelectorAll('[data-add-main]').forEach((btn) => btn.addEventListener('click', () => openFormFor(tabKey, null)));
    slot.querySelectorAll('[data-edit-id]').forEach((btn) => btn.addEventListener('click', () => {
      const item = (state.data[meta.collection] || []).find((x) => x.id === btn.dataset.editId);
      if (item) openFormFor(tabKey, item);
    }));
    slot.querySelectorAll('[data-del-id]').forEach((btn) => btn.addEventListener('click', () => {
      const item = (state.data[meta.collection] || []).find((x) => x.id === btn.dataset.delId);
      if (item) deleteEntity(tabKey, item);
    }));
    // 学期卡片事件
    slot.querySelector('#school-save')?.addEventListener('click', async () => {
      const input = slot.querySelector('#school-name-input');
      const name = input.value.trim();
      if (!name) { toast('请填写学校名称', 'warning'); input.focus(); return; }
      try {
        const res = await api('PUT', '/api/meta', { schoolName: name });
        await refreshAll();
        toast(res.message || '学校名称已保存', 'success');
      } catch (err) { showApiError(err, '保存学校名称失败'); }
    });
    slot.querySelectorAll('[data-sem-edit]').forEach((btn) => btn.addEventListener('click', () => {
      const sem = state.data.semesters.find((s) => s.id === btn.dataset.semEdit);
      if (sem) openSemesterForm(sem);
    }));
    slot.querySelectorAll('[data-sem-delete]').forEach((btn) => btn.addEventListener('click', async () => {
      const sem = state.data.semesters.find((s) => s.id === btn.dataset.semDelete);
      if (!sem) return;
      const lessons = state.data.lessons.filter((l) => l.semesterId === sem.id).length;
      const revs = state.data.revisions.filter((r) => r.semesterId === sem.id).length;
      const ok = await confirmDialog({
        title: `删除学期「${sem.name}」？`,
        message: lessons > 0 || revs > 0 ? `该学期还有 ${lessons} 节课时、${revs} 份课表存档，系统会阻止直接删除。请先清空课表并删除存档。` : '删除后该学期的名称、作息时间与规则将不可恢复（不影响其他学期）。',
        detail: '至少需要保留一个学期。',
        confirmText: '确认删除', cancelText: '取消', tone: 'danger', iconName: 'trash',
      });
      if (!ok) return;
      try {
        const res = await api('DELETE', `/api/semesters/${sem.id}`);
        await refreshAll();
        toast(res.message, 'success');
      } catch (err) { showApiError(err, '删除学期失败'); }
    }));
    slot.querySelectorAll('[data-sem-enter]').forEach((btn) => btn.addEventListener('click', async () => {
      const sem = state.data.semesters.find((s) => s.id === btn.dataset.semEnter);
      if (!sem) return;
      try {
        const res = await api('POST', `/api/semesters/${sem.id}/activate`, {});
        state.semesterId = sem.id;
        state.scheduleView = { type: state.scheduleView.type, id: null };
        state.lastAutoReport = null;
        state.highlightLessonId = null;
        await refreshAll();
        toast(`已切换到「${sem.name}」，当前页面展示该学期数据`, 'success');
      } catch (err) { showApiError(err, '切换学期失败'); }
    }));
  }

  // 顶栏标签切换
  root.querySelectorAll('[data-datatable]').forEach((btn) => btn.addEventListener('click', () => {
    if (btn.dataset.datatable === tabKey) return;
    state.dataTab = btn.dataset.datatable;
    renderView();
  }));

  // 顶栏新增按钮
  root.querySelector('.data-top [data-add-main]')?.addEventListener('click', () => openFormFor(tabKey, null));

  // 搜索（仅替换插槽，保持输入框焦点）
  const searchInput = root.querySelector('#data-search');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      state.dataSearch[tabKey] = searchInput.value;
      renderSlot();
    });
  }

  renderSlot();
}
