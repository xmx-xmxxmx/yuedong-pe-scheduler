import {
  dayName, esc, fmtDateTime, getActivity, getClass, getTeacher, getVenue, getSemester, hexToRgba,
  icon, pct, state, renderView, getRequiredHours, logTypeMeta,
} from '../core.js';
import { openAdjustModal, openLessonDetail, openLessonForm, openSnapshotModal } from '../lesson-dialogs.js';

function greetingText() {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 9) return '早上好';
  if (h < 12) return '上午好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

function todayText() {
  const now = new Date();
  const week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][now.getDay()];
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${week}`;
}

export function renderDashboard(root) {
  const sem = getSemester();
  if (!sem) return;
  const rules = sem.rules || {};
  const lessons = state.data.lessons.filter((l) => l.semesterId === sem.id);
  const analysis = state.analysis;
  const coverage = analysis.coverage;
  const conflicts = analysis.conflictCount;
  const affected = new Set(analysis.affectedLessonIds || []);
  const completed = coverage.totalScheduled;
  const required = coverage.totalRequired;
  const percent = required > 0 ? Math.min(100, Math.round((completed / required) * 100)) : 0;
  const incomplete = coverage.classes.filter((c) => c.missing > 0 || c.excess > 0 || c.gradeMissing);
  const intensityRows = analysis.intensity.byClass || [];
  const compliant = intensityRows.filter((r) => r.ok).length;
  const activeClasses = state.data.classes.filter((c) => c.enabled !== false);
  const activeTeachers = state.data.teachers.filter((t) => t.enabled !== false);
  const activeVenues = state.data.venues.filter((v) => v.enabled !== false);
  const activeActivities = state.data.activities.filter((a) => a.enabled !== false);
  const logs = state.data.logs.filter((l) => !l.semesterId || l.semesterId === sem.id).slice(0, 5);

  // 迷你课表
  const miniClass = getClass(state.miniClassId) || activeClasses[0];
  if (miniClass && miniClass.id !== state.miniClassId) state.miniClassId = miniClass.id;
  const miniGrade = miniClass ? state.data.grades.find((g) => g.id === miniClass.gradeId) : null;
  const miniLessons = miniClass ? lessons.filter((l) => l.classId === miniClass.id) : [];
  const miniMap = new Map();
  for (const l of miniLessons) {
    const key = `${l.day}-${l.period}`;
    if (!miniMap.has(key)) miniMap.set(key, []);
    miniMap.get(key).push(l);
  }
  const classOptions = activeClasses.map((c) => `<option value="${c.id}" ${c.id === state.miniClassId ? 'selected' : ''}>${esc(c.name)}</option>`).join('');

  const days = sem.daysPerWeek;
  const periods = sem.periods;
  let miniHead = `<div class="mini-head">节次</div>` + Array.from({ length: days }, (_, i) => `<div class="mini-head">${dayName(i + 1)}</div>`).join('');
  let miniRows = '';
  periods.forEach((p, pi) => {
    const period = pi + 1;
    miniRows += `<div class="mini-period"><b>${period}</b><span>${esc((p.start || '').slice(0, 5))}</span></div>`;
    for (let d = 1; d <= days; d += 1) {
      const cellLessons = miniMap.get(`${d}-${period}`) || [];
      const rowLast = pi === periods.length - 1 ? ' row-last' : '';
      if (cellLessons.length === 0) {
        miniRows += `<div class="mini-cell${rowLast}"></div>`;
      } else {
        miniRows += `<div class="mini-cell${rowLast}">${cellLessons
          .map((l) => {
            const act = getActivity(l.activityId);
            const color = act?.color || '#2B63D9';
            const teacher = getTeacher(l.teacherId);
            const venue = getVenue(l.venueId);
            return `<div class="mini-lesson ${affected.has(l.id) ? 'conflict' : ''}" data-mini-lesson="${esc(l.id)}" style="--lesson-color:${color};--lesson-bg:${hexToRgba(color, 0.14)}" title="${esc(`${act?.name || ''} · ${teacher?.name || ''} · ${venue?.name || ''}`)}">
              <span>${esc(act?.name || '未知项目')}</span>
              <small>${esc(venue?.name || '')} · ${esc(teacher?.name || '')}</small>
            </div>`;
          })
          .join('')}</div>`;
      }
    }
  });

  // 健康检查
  const healthHtml = (state.health || [])
    .map((h) => `<div class="health-row ${h.ok ? '' : 'bad'}">
      <div class="health-dot">${icon(h.ok ? 'check' : 'alert', 15)}</div>
      <div class="health-main">
        <div class="health-name">${esc(h.label)}</div>
        <div class="health-detail">${esc(h.detail)}</div>
      </div>
      <span class="health-badge">${h.ok ? '通过' : `${h.count} 项`}</span>
    </div>`)
    .join('');

  // 最近动态
  const logsHtml = logs.length
    ? logs.map((log) => {
        const meta = logTypeMeta(log.type);
        return `<div class="log-mini">
          <div class="log-mini-icon tone-${meta.tone}">${icon(meta.iconName, 14)}</div>
          <div class="log-mini-main">
            <div class="log-mini-head"><span class="log-mini-title">${esc(log.title)}</span><span class="log-mini-time">${esc(fmtDateTime(log.at))}</span></div>
            <div class="log-mini-detail">${esc(log.detail)}</div>
          </div>
        </div>`;
      }).join('')
    : `<div class="muted" style="font-size:12.5px;padding:8px 0">暂无操作记录</div>`;

  // 班级进度
  const progressRows = coverage.classes.map((c) => {
    const barPct = c.required > 0 ? pct(Math.min(c.scheduled, c.required), c.required) : 100;
    const cls = getClass(c.classId);
    const grade = cls ? state.data.grades.find((g) => g.id === cls.gradeId) : null;
    let badge = '<span class="badge badge-ok">已排满</span>';
    let barCls = '';
    if (c.gradeMissing) {
      badge = '<span class="badge badge-danger">缺年级</span>'; barCls = 'bad';
    } else if (c.missing > 0) {
      badge = `<span class="badge badge-warn">还差 ${c.missing} 节</span>`; barCls = 'warn';
    } else if (c.excess > 0) {
      badge = `<span class="badge badge-danger">超出 ${c.excess} 节</span>`; barCls = 'bad';
    }
    return `<div class="cp-row">
      <div class="cp-name">${esc(c.className)}<small>${esc(grade?.name || '')}</small></div>
      <div class="cp-hours"><b>${c.scheduled}</b> / ${c.required} 节</div>
      <div class="bar"><div class="bar-fill ${barCls}" style="width:${barPct}%"></div></div>
      <div class="cp-status">${badge}</div>
    </div>`;
  }).join('');

  const ringR = 34;
  const circ = 2 * Math.PI * ringR;
  const dashOffset = circ * (1 - percent / 100);
  const firstPeriodCount = lessons.filter((l) => Number(l.period) === 1).length;
  const dailyAvg = days > 0 ? (completed / days).toFixed(1) : '0';
  const usedActivities = new Set(lessons.map((l) => l.activityId)).size;

  root.innerHTML = `
    <div class="view-enter dashboard">
      <section class="hero">
        <div class="hero-main">
          <div class="hero-eyebrow">${icon('calendar', 14)} ${esc(todayText())} · ${esc(sem.name)}</div>
          <h2 class="hero-title">${greetingText()}，<span class="accent">教务老师</span></h2>
          <p class="hero-sub">${esc(state.data.meta?.schoolName || '我校')}本学期共需安排 <b>${required}</b> 节体育课时，已排入 <b>${completed}</b> 节；${conflicts > 0 ? `当前有 <b>${conflicts}</b> 项冲突待处理。` : incomplete.length > 0 ? `${incomplete.length} 个班级尚未排满，可重新自动排课或手动补排。` : '课表零冲突、课时全排满，可以放心导出打印。'}</p>
          <div class="hero-actions">
            <button class="btn btn-accent" type="button" data-nav="scheduler">${icon('sparkles', 16)} 开始自动排课</button>
            <button class="btn btn-white" type="button" data-nav="timetable">${icon('calendar', 16)} 查看周课表</button>
            <button class="btn btn-white" type="button" id="dash-adjust">${icon('swap', 16)} 调课 / 代课</button>
          </div>
        </div>
        <div class="hero-side">
          <div class="hero-ring">
            <svg width="84" height="84" viewBox="0 0 84 84">
              <circle cx="42" cy="42" r="${ringR}" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="7"></circle>
              <circle cx="42" cy="42" r="${ringR}" fill="none" stroke="#D8F26F" stroke-width="7" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"></circle>
            </svg>
            <div class="hero-ring-text"><span class="hero-ring-num">${percent}%</span><span class="hero-ring-label">课时完成度</span></div>
          </div>
          <div>
            <div class="hero-side-title">本学期排课进度</div>
            <div class="hero-side-line"><b>${completed}</b> / ${required} 节已排入<br>${activeClasses.length} 个班级 · ${activeTeachers.length} 位教师 · ${activeVenues.length} 块场地</div>
          </div>
        </div>
      </section>

      ${conflicts > 0 ? `<div class="banner banner-danger" style="margin-bottom:12px">
        <span class="banner-icon">${icon('alert', 17)}</span>
        <div class="banner-main"><div class="banner-title">当前课表存在 ${conflicts} 项冲突</div><div class="banner-desc">可能由规则或基础数据调整引起，请尽快处理后再导出课表。</div></div>
        <div class="banner-actions"><button class="btn btn-danger btn-sm" type="button" data-kpi-go="conflicts">前往冲突检测 ${icon('arrowRight', 14)}</button></div>
      </div>` : ''}
      ${incomplete.length > 0 ? `<div class="banner banner-warn" style="margin-bottom:12px">
        <span class="banner-icon">${icon('alert', 17)}</span>
        <div class="banner-main"><div class="banner-title">${incomplete.length} 个班级的每周课时尚未排满</div><div class="banner-desc">${esc(incomplete.slice(0, 3).map((c) => `${c.className}（还差 ${c.missing} 节）`).join('、'))}${incomplete.length > 3 ? ' 等' : ''}，可到「自动排课」选择“仅补排未满课时”。</div></div>
        <div class="banner-actions"><button class="btn btn-ghost btn-sm" type="button" id="dash-gap-go">查看班级进度 ${icon('arrowRight', 14)}</button></div>
      </div>` : ''}

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-icon tone-green">${icon('clock', 20)}</div>
          <div class="kpi-body">
            <div class="kpi-label">课时完成度</div>
            <div class="kpi-value">${completed}<small>/ ${required} 节</small></div>
            <div class="kpi-foot ${incomplete.length === 0 ? 'ok' : 'bad'}">${incomplete.length === 0 ? '全部班级达到每周课时' : `${incomplete.length} 个班级尚未排满`}</div>
          </div>
        </div>
        <div class="kpi-card clickable" data-kpi-go="conflicts" role="button" tabindex="0">
          <div class="kpi-icon ${conflicts > 0 ? 'tone-red' : 'tone-green'}">${icon(conflicts > 0 ? 'alert' : 'shield', 20)}</div>
          <div class="kpi-body">
            <div class="kpi-label">当前冲突 <span class="link-muted">查看详情 ${icon('chevronRight', 11)}</span></div>
            <div class="kpi-value">${conflicts}<small>项</small></div>
            <div class="kpi-foot ${conflicts > 0 ? 'bad' : 'ok'}">${conflicts > 0 ? '教师 / 班级 / 场地 / 器材等维度待处理' : '教师、班级、场地、器材等六维全部通过'}</div>
          </div>
        </div>
        <div class="kpi-card clickable" data-kpi-go="data" role="button" tabindex="0">
          <div class="kpi-icon tone-blue">${icon('database', 20)}</div>
          <div class="kpi-body">
            <div class="kpi-label">教学资源 <span class="link-muted">管理 ${icon('chevronRight', 11)}</span></div>
            <div class="kpi-value">${activeClasses.length}<small>个班级</small></div>
            <div class="kpi-foot">${activeTeachers.length} 位教师 · ${activeVenues.length} 块场地 · ${activeActivities.length} 个体育项目</div>
          </div>
        </div>
        <div class="kpi-card">
          <div class="kpi-icon tone-lime">${icon('activity', 20)}</div>
          <div class="kpi-body">
            <div class="kpi-label">年级强度达标</div>
            <div class="kpi-value">${intensityRows.length ? Math.round((compliant / intensityRows.length) * 100) : 100}<small>%</small></div>
            <div class="kpi-foot ${compliant === intensityRows.length ? 'ok' : 'bad'}">${compliant}/${intensityRows.length} 个班级符合高强度与负荷上限</div>
          </div>
        </div>
      </div>

      <div class="dash-grid">
        <section class="card card-pad">
          <div class="card-head">
            <div>
              <div class="card-title">${icon('calendar', 17)} 本周课表速览</div>
              <div class="card-sub">${miniClass ? `${esc(miniClass.name)}${miniGrade ? ` · ${esc(miniGrade.name)}` : ''} · 每周 ${miniClass ? getRequiredHours(miniClass, miniGrade) : 0} 节` : '暂无班级'}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <select class="select select-sm" id="mini-class-select" aria-label="选择速览班级" style="width:154px">${classOptions}</select>
              <button class="link-btn" type="button" id="mini-open-tt">完整课表 ${icon('arrowRight', 13)}</button>
            </div>
          </div>
          <div class="mini-tt-grid" style="--days:${days}">${miniHead}${miniRows}</div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:12px;flex-wrap:wrap">
            <div class="chip-list">
              <span class="chip">${icon('clock', 12)} 每天最多 ${rules.maxDailyPePerClass ?? 1} 节</span>
              <span class="chip">${icon('activity', 12)} ${rules.enforceIntensity ? '强度控制已开启' : '强度控制未开启'}</span>
              <span class="chip">${icon('swap', 12)} 点击课卡可查看详情或调课</span>
            </div>
            <button class="btn btn-soft btn-sm" type="button" id="mini-add-lesson">${icon('plus', 14)} 为这个班加课</button>
          </div>
        </section>

        <div class="dash-side">
          <section class="card card-pad">
            <div class="card-head" style="margin-bottom:6px">
              <div>
                <div class="card-title">${icon('shield', 17)} 排课健康检查</div>
                <div class="card-sub">每次修改后自动重检六个维度</div>
              </div>
              <button class="link-btn" type="button" data-kpi-go="conflicts">查看全部 ${icon('chevronRight', 12)}</button>
            </div>
            <div class="health-list">${healthHtml}</div>
          </section>
          <section class="card card-pad">
            <div class="card-head" style="margin-bottom:4px">
              <div>
                <div class="card-title">${icon('history', 17)} 最近动态</div>
                <div class="card-sub">自动排课、调课与规则变更都会留痕</div>
              </div>
              <button class="link-btn" type="button" data-kpi-go="records">全部记录 ${icon('chevronRight', 12)}</button>
            </div>
            <div class="log-mini-list">${logsHtml}</div>
          </section>
        </div>
      </div>

      <div class="dash-lower">
        <section class="card card-pad">
          <div class="card-head">
            <div>
              <div class="card-title">${icon('graduation', 17)} 各班课时完成情况</div>
              <div class="card-sub">每周课时 = 年级默认课时，可在班级资料中单独覆盖</div>
            </div>
            <button class="link-btn" type="button" data-kpi-go="data-classes">管理班级 ${icon('chevronRight', 12)}</button>
          </div>
          <div class="cp-list">
            <div class="cp-row head"><div>班级</div><div>已排 / 应排</div><div>完成进度</div><div style="text-align:right">状态</div></div>
            ${progressRows || '<div class="muted">暂无班级</div>'}
          </div>
        </section>

        <section class="card card-pad">
          <div class="card-head">
            <div>
              <div class="card-title">${icon('zap', 17)} 快捷操作</div>
              <div class="card-sub">教务日常最常用的入口</div>
            </div>
          </div>
          <div class="quick-grid">
            <button class="quick-tile" type="button" id="quick-add">
              <span class="quick-tile-icon">${icon('plus', 16)}</span>
              <span><span class="quick-tile-title">新增课时</span><span class="quick-tile-desc" style="display:block">手动添加一节课</span></span>
            </button>
            <button class="quick-tile" type="button" id="quick-adjust">
              <span class="quick-tile-icon">${icon('swap', 16)}</span>
              <span><span class="quick-tile-title">调课 / 代课</span><span class="quick-tile-desc" style="display:block">互换课时或换教师</span></span>
            </button>
            <button class="quick-tile" type="button" id="quick-snapshot">
              <span class="quick-tile-icon">${icon('save', 16)}</span>
              <span><span class="quick-tile-title">保存课表存档</span><span class="quick-tile-desc" style="display:block">随时可恢复的快照</span></span>
            </button>
            <button class="quick-tile" type="button" data-kpi-go="scheduler">
              <span class="quick-tile-icon">${icon('sparkles', 16)}</span>
              <span><span class="quick-tile-title">智能排课</span><span class="quick-tile-desc" style="display:block">一键生成无冲突课表</span></span>
            </button>
          </div>
          <div class="quick-stats">
            <div class="qs-item"><div class="qs-num">${dailyAvg}</div><div class="qs-label">日均课时（节）</div></div>
            <div class="qs-item"><div class="qs-num">${firstPeriodCount}</div><div class="qs-label">第 1 节体育课</div></div>
            <div class="qs-item"><div class="qs-num">${usedActivities}</div><div class="qs-label">已开设项目</div></div>
          </div>
        </section>
      </div>
    </div>`;

  // 事件
  root.querySelector('#dash-adjust').addEventListener('click', () => openAdjustModal({ tab: 'swap' }));
  root.querySelector('#quick-adjust').addEventListener('click', () => openAdjustModal({ tab: 'swap' }));
  root.querySelector('#quick-snapshot').addEventListener('click', () => openSnapshotModal());
  root.querySelector('#quick-add').addEventListener('click', () => openLessonForm({}));
  root.querySelector('#mini-add-lesson').addEventListener('click', () => openLessonForm({ defaults: { classId: state.miniClassId } }));
  root.querySelector('#mini-open-tt').addEventListener('click', async () => {
    const { navigate } = await import('../core.js');
    navigate('timetable', { scheduleView: { type: 'class', id: state.miniClassId } });
  });
  root.querySelectorAll('[data-kpi-go]').forEach((el) => {
    const go = async () => {
      const { navigate } = await import('../core.js');
      const target = el.dataset.kpiGo;
      if (target === 'data-classes') navigate('data', { dataTab: 'classes' });
      else if (target === 'records') navigate('records', { recordsTab: 'logs' });
      else navigate(target);
    };
    el.addEventListener('click', go);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        go();
      }
    });
  });
  root.querySelector('#mini-class-select')?.addEventListener('change', (e) => {
    state.miniClassId = e.target.value;
    renderView();
  });
  root.querySelectorAll('[data-mini-lesson]').forEach((el) => el.addEventListener('click', () => openLessonDetail(el.dataset.miniLesson)));
  root.querySelector('#dash-gap-go')?.addEventListener('click', async () => {
    const first = incomplete[0];
    const { navigate } = await import('../core.js');
    if (first) navigate('timetable', { scheduleView: { type: 'class', id: first.classId } });
    else navigate('timetable');
  });
}
