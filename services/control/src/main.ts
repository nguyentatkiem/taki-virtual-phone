import path from "node:path";
import { buildControlServer } from "./server.js";

const host = process.env.TAKI_CONTROL_HOST || "127.0.0.1";
const port = Number(process.env.TAKI_CONTROL_PORT || 4010);
const dbPath = process.env.TAKI_SQLITE_PATH || path.resolve(process.cwd(), "data/taki-control.db");

const { app } = await buildControlServer({ dbPath, logger: true });

await app.listen({ host, port });
console.log(`[taki-control] Đang chạy trên http://${host}:${port} (chỉ nghe loopback theo mặc định)`);
