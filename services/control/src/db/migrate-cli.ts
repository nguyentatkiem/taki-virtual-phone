import path from "node:path";
import { ControlStore } from "./store.js";

const dbPath = process.env.TAKI_SQLITE_PATH || path.resolve(process.cwd(), "data/taki-control.db");
const store = new ControlStore(dbPath);
const applied = store.migrate();
console.log(`[db:migrate] SQLite sẵn sàng tại ${dbPath}. Migration mới áp dụng: ${applied.length ? applied.join(", ") : "không có"}.`);
store.close();
