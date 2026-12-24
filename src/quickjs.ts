// The comparison engine and fallback: quickjs-ng in WebAssembly through quickjs-emscripten, with its own limits. It runs in
// the thread that calls it. Not part of the drop-in.
import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline, type QuickJSWASMModule } from "quickjs-emscripten-core";
import shimText from "./worker/shim.txt" with { type: "text" };

export interface QuickResult { status: string; value: string | null; error: string; ms: number }

export class QuickBox {
  private constructor(private readonly module: QuickJSWASMModule, private readonly o: { heap: number; cpuMs: number }) {}

  static async create(o: { heap: number; cpuMs: number }): Promise<QuickBox> {
    return new QuickBox(await newQuickJSWASMModuleFromVariant(variant), o);
  }

  run(js: string, host: (method: string, path: string) => string): QuickResult {
    const t = performance.now(), rt = this.module.newRuntime();
    rt.setMemoryLimit(this.o.heap);
    rt.setMaxStackSize(1 << 20);
    let printed = 0, over = false;
    const late = shouldInterruptAfterDeadline(Date.now() + this.o.cpuMs);
    rt.setInterruptHandler((r) => over || late(r) === true);
    const vm = rt.newContext();
    const r: QuickResult = { status: "ok", value: null, error: "", ms: 0 };
    try {
      const call = vm.newFunction("call", (m, p) => vm.newString(host(vm.getString(m), p && vm.typeof(p) === "string" ? vm.getString(p) : "")));
      const print = vm.newFunction("print", (s) => { printed += vm.getString(s).length; if (printed > 256 << 10) over = true; });
      vm.setProp(vm.global, "__call", call); vm.setProp(vm.global, "__print", print);
      call.dispose(); print.dispose();
      const setup = `(() => { const call = __call, print = __print; delete globalThis.__call; delete globalThis.__print;
        const [api, text] = (${shimText.trim()})(new Proxy({}, {get: (_, m) => (...a) => call(m, a[0])})); globalThis.api = api; globalThis.console = {log: (...a) => print(a.map(String).join(' ') + '\\n')}; return text; })()`;
      const text = vm.unwrapResult(vm.evalCode(setup, "shim.js"));
      const v = vm.evalCode(js, "agent.js");
      if (v.error) { const e = vm.dump(v.error) as { name?: string; message?: string }; v.error.dispose(); r.status = "error"; r.error = over ? "the output limit" : `${e?.name}: ${e?.message}`; } else {
        const s = vm.callFunction(text, vm.undefined, v.value);
        if (s.error) { r.status = "error"; r.error = JSON.stringify(vm.dump(s.error)); s.error.dispose(); } else { r.value = vm.typeof(s.value) === "string" ? vm.getString(s.value) : null; s.value.dispose(); }
        v.value.dispose();
      }
      text.dispose();
    } catch (e) { r.status = "error"; r.error = String(e); }
    r.ms = performance.now() - t;
    try { vm.dispose(); rt.dispose(); } catch (e) { r.error += " (not freed: " + String(e).slice(0, 80) + ")"; }
    return r;
  }
}
