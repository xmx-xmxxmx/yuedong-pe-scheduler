import { bootstrap, registerView } from './core.js';
import { renderDashboard } from './views/dashboard.js';
import { renderTimetable } from './views/timetable.js';
import { renderScheduler } from './views/scheduler.js';
import { renderConflicts } from './views/conflicts.js';
import { renderData } from './views/data.js';
import { renderRules } from './views/rules.js';
import { renderRecords } from './views/records.js';

registerView('dashboard', renderDashboard);
registerView('timetable', renderTimetable);
registerView('scheduler', renderScheduler);
registerView('conflicts', renderConflicts);
registerView('data', renderData);
registerView('rules', renderRules);
registerView('records', renderRecords);

bootstrap();
