import { INTENSITY } from '/shared/constants.js';
import { normalizeRules } from '/shared/utils.js';
import {
  api, esc, getSemester, icon, intensityBadge, navigate, refreshAll, renderView, setRulesDirty, showApiError, state, toast,
} from '../core.js';

let draft = null;
let baseline = null;
let saving = false;
let savedHint = null;

function serverSnapshot() {
  const sem = getSemester();
  return {
    rules: normalizeRules(sem.rules),
    grades: [...state.data.grades]
      .sort((a, b) => a.level - b.level)
      .map((g) => ({
        id: g.id, name: g.name, stage: g.stage, level: g.level,
        weeklyHours: g.weeklyHours,
        maxHighIntensityPerWeek: g.maxHighIntensityPerWeek,
        maxHighIntensityPerDay: g.maxHighIntensityPerDay,
        maxWeeklyLoad: g.maxWeeklyLoad,
      })),
  };
}

function serializeDraft() {
  return JSON.stringify({
    rules: normalizeRules(draft.rules),
    grades: draft.grades.map((g) => ({
      id: g.id,
      weeklyHours: Number(g.weeklyHours),
      maxHighIntensityPerWeek: Number(g.maxHighIntensityPerWeek),
      maxHighIntensityPerDay: Number(g.maxHighIntensityPerDay),
      maxWeeklyLoad: Number(g.maxWeeklyLoad),
    })),
  });
}

function isDirty() {
  if (!draft || !baseline) return false;
  return serializeDraft() !== baseline;
}

function ensureDraft(force = false) {
  if (force || !draft) {
    const snap = serverSnapshot();
    draft = JSON.parse(JSON.stringify(snap));
    // 基线直接取“草稿的序列化结果”，保证初始状态严格一致（键顺序、缺省值都不影响脏检查）
    baseline = serializeDraft();
    state.onRulesDiscard = () => {
      draft = null;
      baseline = null;
      savedHint = null;
    };
  }
}

function toggleHtml(id, checked, title, desc, enabled = true) {
  return `<div class="rule-row">
    <div class="rule-info">
      <div class="rule-name">${esc(title)}</div>
      <div class="rule-desc">${esc(desc)}</div>
    </div>
    <div class="rule-control">
      <label class="switch"><input type="checkbox" data-rule-toggle="${id}" ${checked ? 'checked' : ''} ${enabled ? '' : 'disabled'} /><span class="switch-track"></span><span class="switch-text">${checked ? '已开启' : '已关闭'}</span></label>
    </div>
  </div>`;
}

export function renderRules(root) {
  const sem = getSemester();
  if (!sem) return;
  ensureDraft(false);
  const r = draft.rules;
  const dirty = isDirty();
  if (dirty !== state.rulesDirty) setRulesDirty(dirty);
  const dailyOptions = [...new Set([1, 2, 3, Number(r.maxDailyPePerClass) || 1])].filter((n) => n >= 1 && n <= 10).sort((a, b) => a - b);
  const analysis = state.analysis;
  const totalIssues = analysis.conflictCount + analysis.coverage.incompleteClasses;

  root.innerHTML = `
    <div class="view-enter rules-view">
      <div class="banner banner-neutral" style="margin-bottom:12px">
        <span class="banner-icon">${icon('info', 16)}</span>
        <div class="banner-main"><div class="banner-desc" style="margin-top:0;color:var(--ink-2)"><b>硬约束</b>会在自动排课、手动编辑、拖拽调课与代课中强制执行；<b>软偏好</b>只在自动排课时用于优选方案，不会阻止保存。所有规则仅作用于当前学期「${esc(sem.name)}」。</div></div>
      </div>

      <div class="rules-dirty-bar" id="rules-dirty-bar" style="${dirty ? '' : 'display:none'}">
        ${icon('edit', 15)} 规则有未保存的修改，保存后才会生效并重新检测课表。
        <span class="spacer"></span>
        <button class="btn btn-ghost btn-sm" type="button" data-rules-reset>放弃修改</button>
        <button class="btn btn-primary btn-sm" type="button" data-rules-save>${icon('save', 14)} 保存规则</button>
      </div>

      <div class="rules-layout">
        <div class="rules-main">
          <section class="card card-pad">
            <div class="rule-section-head">
              <div>
                <div class="rule-section-title"><span class="num">1</span> 课时与分布</div>
                <div class="rule-section-desc">控制每个班级每天/每周的体育课密度与项目多样性，并设定自动排课的分布偏好。</div>
              </div>
            </div>
            <div class="rule-list">
              <div class="rule-row">
                <div class="rule-info">
                  <div class="rule-name">每班每日体育课上限 <span class="badge badge-hard">硬约束</span></div>
                  <div class="rule-desc">同一班级一天内最多安排的体育课节数。默认 1 节，保证每天都有体育课且不挤占其他学科；设为 2 节时需同时留意场地与器材容量。</div>
                </div>
                <div class="rule-control">
                  <div class="seg" id="rules-daily-seg">
                    ${dailyOptions.map((n) => `<button type="button" class="seg-btn ${n === Number(r.maxDailyPePerClass) ? 'active' : ''}" data-max-daily="${n}">${n} 节</button>`).join('')}
                  </div>
                </div>
              </div>
              <div class="rule-row">
                <div class="rule-info">
                  <div class="rule-name">同一项目每周最多安排 <span class="badge badge-hard">硬约束</span></div>
                  <div class="rule-desc">限制同一班级一周内重复学习同一项目的次数，鼓励项目多样化；设为 0 表示不限制。自动排课会优先选择尚未出现的项目。</div>
                </div>
                <div class="rule-control">
                  <input class="input" type="number" id="rules-max-same" min="0" max="20" value="${r.maxSameActivityPerWeek}" aria-label="同一项目每周最多节数" />
                  <span class="muted" style="font-size:12px">节（0=不限）</span>
                </div>
              </div>
              <div class="rule-row">
                <div class="rule-info">
                  <div class="rule-name">同一天不重复同一项目 <span class="badge badge-hard">硬约束</span></div>
                  <div class="rule-desc">同一班级同一天内不安排两节相同项目，避免内容重复与局部负荷过大。</div>
                </div>
                <div class="rule-control"><label class="switch"><input type="checkbox" data-rule-toggle="noSameActivitySameDay" ${r.noSameActivitySameDay ? 'checked' : ''} /><span class="switch-track"></span><span class="switch-text">${r.noSameActivitySameDay ? '已开启' : '已关闭'}</span></label></div>
              </div>
              ${toggleHtml('avoidFirstPeriod', r.avoidFirstPeriod, '避免第 1 节安排体育课（软偏好）', '自动排课优先把体育课安排在第 2 节及以后，减少课间匆忙与空腹运动；当资源紧张时仍可排入第 1 节，不会判定为冲突。')}
              ${toggleHtml('balanceDays', r.balanceDays, '课时均衡分布到不同日期（软偏好）', '优先让每个班级的体育课分散在更多日期，避免连续多天无体育课或同一天扎堆；不满足时不会阻止保存。')}
            </div>
          </section>

          <section class="card card-pad">
            <div class="rule-section-head">
              <div>
                <div class="rule-section-title"><span class="num">2</span> 年级适配与活动强度控制</div>
                <div class="rule-section-desc">项目只能排给适用年级范围内的班级（始终生效）；开启强度控制后，各年级还必须满足高强度频次与周活动负荷上限。</div>
              </div>
            </div>
            ${toggleHtml('enforceIntensity', r.enforceIntensity, '执行年级强度上限（硬约束）', '开启后，超出年级“高强度周上限 / 单日高强度上限 / 周活动负荷上限”的排课会被判定为冲突，自动排课也会严格遵守。关闭仅建议用于特殊实验场景。')}
            <div class="intensity-legend">
              ${[1, 2, 3].map((i) => `<span class="intensity-legend-item"><span class="intensity-legend-dot" style="background:${INTENSITY[i].color}"></span>${INTENSITY[i].label} · 负荷 ${INTENSITY[i].load} 分 · ${esc(INTENSITY[i].desc)}</span>`).join('')}
            </div>
            <div class="rules-table-wrap">
              <table class="rules-table">
                <thead><tr><th>年级</th><th>每周课时</th><th>高强度周上限</th><th>单日高强度上限</th><th>周活动负荷上限</th></tr></thead>
                <tbody>
                  ${draft.grades.map((g) => `<tr data-grade-row="${g.id}">
                    <td><span class="grade-name">${esc(g.name)}</span><span class="grade-stage">${esc(g.stage)} · ${g.level} 级</span></td>
                    <td><input class="input" type="number" min="1" max="20" data-grade-field="weeklyHours" value="${g.weeklyHours}" aria-label="${esc(g.name)}每周课时" /></td>
                    <td><input class="input" type="number" min="0" max="20" data-grade-field="maxHighIntensityPerWeek" value="${g.maxHighIntensityPerWeek}" aria-label="${esc(g.name)}高强度周上限" /></td>
                    <td><input class="input" type="number" min="0" max="10" data-grade-field="maxHighIntensityPerDay" value="${g.maxHighIntensityPerDay}" aria-label="${esc(g.name)}单日高强度上限" /></td>
                    <td><input class="input" type="number" min="0" max="80" data-grade-field="maxWeeklyLoad" value="${g.maxWeeklyLoad}" aria-label="${esc(g.name)}周活动负荷上限" /></td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>
            <div class="field-hint" style="margin-top:8px">修改“每周课时”后，现有课表可能变为未排满或超出课时（超出会计入冲突），保存后系统会立即重检并提示；可随后重新自动排课。</div>
          </section>

          <section class="card card-pad">
            <div class="rule-section-head">
              <div>
                <div class="rule-section-title"><span class="num">3</span> 教师与资源约束</div>
                <div class="rule-section-desc">教师时段/负荷、场地容量与可用时段、器材库存均在排课与调课时强制校验。</div>
              </div>
            </div>
            ${toggleHtml('requireSpecialty', r.requireSpecialty, '教师须任教擅长项目（硬约束）', '开启后，只有“擅长项目”包含该项目的教师（或未填写擅长项目的通用教师）才能被安排；关闭时优先选择擅长教师，但不强制，便于师资紧张时灵活排课。')}
            <div class="res-grid">
              <div class="res-card">
                <div class="res-card-title">${icon('users', 15)} 教师时段与负荷</div>
                <div class="res-card-desc">每位教师有周课时上限、日课时上限与不可用时段；同一教师同一时段不能同时上两个班的课。当前共 ${state.data.teachers.length} 位教师。</div>
                <div class="res-card-foot"><button class="btn btn-ghost btn-sm" type="button" data-rules-goto="teachers">${icon('edit', 13)} 管理教师</button></div>
              </div>
              <div class="res-card">
                <div class="res-card-title">${icon('mapPin', 15)} 场地容量与可用时段</div>
                <div class="res-card-desc">每块场地同一时段只安排一个班级，容量不得小于班级人数；维修、外借等时段可标记为不可用。当前共 ${state.data.venues.length} 块场地。</div>
                <div class="res-card-foot"><button class="btn btn-ghost btn-sm" type="button" data-rules-goto="venues">${icon('edit', 13)} 管理场地</button></div>
              </div>
              <div class="res-card">
                <div class="res-card-title">${icon('box', 15)} 器材库存</div>
                <div class="res-card-desc">同一时段多个班级的器材需求之和不得超过库存；每个项目的器材用量在项目资料中按“每班需求”配置。当前共 ${state.data.equipment.length} 类器材。</div>
                <div class="res-card-foot"><button class="btn btn-ghost btn-sm" type="button" data-rules-goto="equipment">${icon('edit', 13)} 管理器材</button></div>
              </div>
              <div class="res-card">
                <div class="res-card-title">${icon('activity', 15)} 项目适配与强度</div>
                <div class="res-card-desc">每个项目可设置适用年级范围、强度等级、场地类型与器材需求；修改项目资料同样会触发当前课表重检。当前共 ${state.data.activities.length} 个体育项目。</div>
                <div class="res-card-foot"><button class="btn btn-ghost btn-sm" type="button" data-rules-goto="activities">${icon('edit', 13)} 管理项目</button></div>
              </div>
            </div>
          </section>
        </div>

        <aside class="rules-side">
          <div class="card rules-save-card">
            <div class="rules-status ${dirty ? 'dirty' : 'saved'}" id="rules-status">
              ${icon(dirty ? 'edit' : 'check', 16)} <span>${dirty ? '有未保存的修改' : '当前规则已保存并生效'}</span>
            </div>
            <div class="rules-side-actions">
              <button class="btn btn-primary btn-block" type="button" data-rules-save ${dirty ? '' : 'disabled'}>${icon('save', 15)} 保存规则</button>
              <button class="btn btn-ghost btn-block" type="button" data-rules-reset ${dirty ? '' : 'disabled'}>${icon('undo', 15)} 重置修改</button>
            </div>
            <div class="rules-side-note">保存时会先校验所有字段，再一次性更新规则与年级上限；若当前课表出现冲突或课时不足，会立即提示，不会静默忽略。</div>
            <hr class="divider" />
            <div class="card-title" style="font-size:13px;margin-bottom:8px">${icon('shield', 15)} 当前课表体检</div>
            ${totalIssues === 0
              ? `<div class="rules-result ok">${icon('check', 14)} 当前课表无冲突，全部班级均已排满每周课时。</div>`
              : `<div class="rules-result warn">${icon('alert', 14)} 当前有 ${analysis.conflictCount} 项冲突、${analysis.coverage.incompleteClasses} 个班级课时未排满。保存规则后可按新规则重新排课。</div>`}
            <div style="display:flex;flex-direction:column;gap:6px">
              <button class="btn btn-soft btn-block btn-sm" type="button" data-nav="conflicts">${icon('shield', 14)} 查看冲突检测</button>
              <button class="btn btn-soft btn-block btn-sm" type="button" data-nav="scheduler">${icon('sparkles', 14)} 重新自动排课</button>
            </div>
          </div>
          <div class="card card-pad">
            <div class="card-title" style="font-size:13px;margin-bottom:6px">${icon('lightbulb', 15)} 默认值参考</div>
            <div class="field-hint" style="line-height:1.75">小学 1–2 年级：每周 4 节、高强度 0 节；小学 3–6 年级：每周 3 节、高强度不超过 1 节；初中：每周 3 节、高强度不超过 2 节；高中：每周 2 节。可按学校实际课程方案调整。</div>
          </div>
        </aside>
      </div>
    </div>`;

  // ---------- 状态同步 ----------
  function syncDirtyUI() {
    const nowDirty = isDirty();
    if (nowDirty !== state.rulesDirty) setRulesDirty(nowDirty);
    const bar = root.querySelector('#rules-dirty-bar');
    if (bar) bar.style.display = nowDirty ? '' : 'none';
    const status = root.querySelector('#rules-status');
    if (status) {
      status.className = `rules-status ${nowDirty ? 'dirty' : 'saved'}`;
      status.innerHTML = `${icon(nowDirty ? 'edit' : 'check', 16)} <span>${nowDirty ? '有未保存的修改' : '当前规则已保存并生效'}</span>`;
    }
    root.querySelectorAll('[data-rules-save], [data-rules-reset]').forEach((btn) => { btn.disabled = !nowDirty || saving; });
  }

  function markChanged() {
    syncDirtyUI();
  }

  // 每日上限分段
  root.querySelectorAll('[data-max-daily]').forEach((btn) => btn.addEventListener('click', () => {
    draft.rules.maxDailyPePerClass = Number(btn.dataset.maxDaily);
    root.querySelectorAll('#rules-daily-seg .seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.maxDaily) === draft.rules.maxDailyPePerClass));
    markChanged();
  }));
  const maxSame = root.querySelector('#rules-max-same');
  maxSame.addEventListener('input', () => {
    draft.rules.maxSameActivityPerWeek = maxSame.value === '' ? '' : Number(maxSame.value);
    markChanged();
  });

  // 开关
  root.querySelectorAll('[data-rule-toggle]').forEach((input) => input.addEventListener('change', () => {
    const key = input.dataset.ruleToggle;
    draft.rules[key] = input.checked;
    const text = input.closest('.switch')?.querySelector('.switch-text');
    if (text) text.textContent = input.checked ? '已开启' : '已关闭';
    markChanged();
  }));

  // 年级上限输入
  root.querySelectorAll('[data-grade-row]').forEach((row) => {
    const gid = row.dataset.gradeRow;
    row.querySelectorAll('[data-grade-field]').forEach((input) => input.addEventListener('input', () => {
      const rowDraft = draft.grades.find((g) => g.id === gid);
      if (rowDraft) rowDraft[input.dataset.gradeField] = input.value === '' ? '' : Number(input.value);
      markChanged();
    }));
  });

  // 保存
  async function doSave() {
    if (saving) return;
    if (!isDirty()) {
      toast('没有需要保存的修改', 'info');
      return;
    }
    const errors = [];
    const maxSameNum = Number(draft.rules.maxSameActivityPerWeek);
    if (!Number.isInteger(maxSameNum) || maxSameNum < 0 || maxSameNum > 20) errors.push('“同一项目每周最多”需为 0–20 的整数');
    if (![1, 2, 3, 4, 5, 6, 7, 8, 9, 10].includes(Number(draft.rules.maxDailyPePerClass))) errors.push('“每班每日体育课上限”设置无效');
    const limits = [];
    for (const g of draft.grades) {
      const vals = {
        weeklyHours: Number(g.weeklyHours), maxHighIntensityPerWeek: Number(g.maxHighIntensityPerWeek),
        maxHighIntensityPerDay: Number(g.maxHighIntensityPerDay), maxWeeklyLoad: Number(g.maxWeeklyLoad),
      };
      const bad = [];
      if (!Number.isInteger(vals.weeklyHours) || vals.weeklyHours < 1 || vals.weeklyHours > 20) bad.push('每周课时需为 1–20 的整数');
      if (!Number.isInteger(vals.maxHighIntensityPerWeek) || vals.maxHighIntensityPerWeek < 0 || vals.maxHighIntensityPerWeek > 20) bad.push('高强度周上限需为 0–20 的整数');
      if (!Number.isInteger(vals.maxHighIntensityPerDay) || vals.maxHighIntensityPerDay < 0 || vals.maxHighIntensityPerDay > 10) bad.push('单日高强度上限需为 0–10 的整数');
      if (!Number.isInteger(vals.maxWeeklyLoad) || vals.maxWeeklyLoad < 0 || vals.maxWeeklyLoad > 80) bad.push('周活动负荷上限需为 0–80 的整数');
      if (bad.length) errors.push(`${g.name}：${bad[0]}`);
      limits.push({ id: g.id, ...vals });
    }
    if (errors.length) {
      toast(errors[0], 'warning', { title: '请检查填写内容' });
      return;
    }
    saving = true;
    syncDirtyUI();
    const buttons = root.querySelectorAll('[data-rules-save]');
    const orig = [...buttons].map((b) => b.innerHTML);
    buttons.forEach((b) => {
      b.disabled = true;
      b.innerHTML = `<span class="spinner spinner-sm spinner-light"></span> 保存并重检中…`;
    });
    try {
      const payload = {
        rules: { ...draft.rules, maxSameActivityPerWeek: maxSameNum, maxDailyPePerClass: Number(draft.rules.maxDailyPePerClass) },
        gradeLimits: limits,
      };
      await api('PUT', `/api/semesters/${sem.id}/rules`, payload);
      saving = false;
      setRulesDirty(false);
      draft = null;
      baseline = null;
      state.onRulesDiscard = null;
      state.lastAutoReport = null;
      await refreshAll();
      const a = state.analysis;
      if (a.conflictCount > 0) {
        toast(`规则已保存，但当前课表出现 ${a.conflictCount} 项冲突，已用红框标记。可重新自动排课或逐项调整。`, 'warning', { title: '规则已生效，课表需要处理', duration: 7000 });
      } else if (a.coverage.incompleteClasses > 0) {
        toast(`规则已保存，当前课表无冲突，但有 ${a.coverage.incompleteClasses} 个班级课时未排满（多为每周课时调整所致），可重新自动排课补足。`, 'warning', { title: '规则已生效，存在课时缺口', duration: 7000 });
      } else {
        toast('规则已保存并生效，当前课表仍符合全部规则，无需重新排课。', 'success', { title: '保存成功' });
      }
    } catch (err) {
      saving = false;
      buttons.forEach((b, i) => { b.innerHTML = orig[i]; });
      syncDirtyUI();
      showApiError(err, '保存规则失败');
    }
  }

  function doReset() {
    if (!isDirty()) return;
    draft = null;
    baseline = null;
    setRulesDirty(false);
    savedHint = null;
    renderView();
    toast('已放弃未保存的规则修改', 'info');
  }

  root.querySelectorAll('[data-rules-save]').forEach((btn) => btn.addEventListener('click', doSave));
  root.querySelectorAll('[data-rules-reset]').forEach((btn) => btn.addEventListener('click', doReset));
  root.querySelectorAll('[data-rules-goto]').forEach((btn) => btn.addEventListener('click', async () => {
    if (isDirty()) {
      const ok = await import('../core.js').then((m) => m.confirmDialog({
        title: '放弃未保存的规则修改？',
        message: '前往基础数据管理前，需要放弃当前未保存的规则修改。',
        confirmText: '放弃并前往', cancelText: '继续编辑', tone: 'danger', iconName: 'alert',
      }));
      if (!ok) return;
      draft = null;
      baseline = null;
      state.rulesDirty = false;
      setRulesDirty(false);
    }
    navigate('data', { dataTab: btn.dataset.rulesGoto });
  }));
}
