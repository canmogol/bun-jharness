import { QuickBox } from "./quickjs.ts";
declare const self: { onmessage: ((e: { data: string }) => void) | null; postMessage(v: unknown): void };
self.onmessage = async (e) => {
  const q = await QuickBox.create({ heap: 256 << 20, cpuMs: 2000 });
  self.postMessage(q.run(e.data, () => '{"error":"no"}'));
};
