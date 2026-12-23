import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataFile = process.env.DATA_FILE || path.join(ROOT, 'data', 'db.json');

const existed = fs.existsSync(dataFile);
const store = new Store(dataFile);
console.log(existed ? `已加载数据：${dataFile}` : `已生成示例数据：${dataFile}`);
console.log(`当前课表：${store.db.lessons.length} 节课时，${store.db.classes.length} 个班级，${store.db.semesters.length} 个学期`);
