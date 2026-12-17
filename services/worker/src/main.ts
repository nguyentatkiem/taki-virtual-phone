import { buildWorkerServer } from "./server.js";

const host = process.env.TAKI_WORKER_HOST || "127.0.0.1";
const port = Number(process.env.TAKI_WORKER_PORT || 4020);

const { app, workerId, registerWithControl, sendHeartbeat } = await buildWorkerServer({
  host,
  port,
  logger: true,
});

await app.listen({ host, port });
console.log(`[taki-worker:${workerId}] Đang lắng nghe tại http://${host}:${port}`);

try {
  await registerWithControl();
  console.log(`[taki-worker:${workerId}] Đã đăng ký thành công với Control Plane.`);
} catch (err) {
  console.warn(`[taki-worker:${workerId}] Chưa kết nối được Control Plane lúc khởi động:`, err instanceof Error ? err.message : err);
}

setInterval(() => {
  sendHeartbeat().catch(() => {
    registerWithControl().catch(() => {});
  });
}, 15_000);
