// PackingSolver inside Hew: the package's solver/worker.js (PackingSolver's
// loader plus src/plugin/solver-worker.js, built by tools/plugin-build.ts) runs
// in a nested Worker started from a blob, the one kind Hew's realm allows.
// The plugin reads the .wasm from its package, compiles it once, and hands
// the compiled module to the Worker. Solves run one at a time, in order.

import { SolveCancelled, type Solver } from "../cutlist/nesting.ts";

export type Assets = { bytes(path: string): Promise<ArrayBuffer> };

type Job = { type: string; instance: string; params: string; resolve(text: string): void; reject(e: Error): void };

export class WebSolver {
  private started: Promise<Worker> | null = null;
  /** The Worker once it's made, and its script's URL. */
  private live: { worker: Worker; url: string } | null = null;
  /** Solves not answered yet, oldest first: the first one runs, the others wait here. */
  private jobs: Job[] = [];
  private running: Job | null = null;
  /** The running job is in the Worker (false while the Worker is still loading). */
  private posted = false;

  private readonly assets: Assets;

  constructor(assets: Assets) {
    this.assets = assets;
  }

  /**
   * PackingSolver's `solve`, as nesting.ts calls it, for one command: when `signal`
   * aborts, that command's solves end with SolveCancelled and the other commands' go on.
   */
  solveFor(signal?: AbortSignal): Solver {
    return (type, instance, params) =>
      new Promise<string>((resolve, reject) => {
        if (signal?.aborted) return reject(new SolveCancelled());
        const abort = () => this.settle(job, () => reject(new SolveCancelled()));
        const done = () => signal?.removeEventListener("abort", abort);
        const job: Job = {
          type, instance, params,
          resolve: (text) => (done(), resolve(text)),
          reject: (e) => (done(), reject(e)),
        };
        signal?.addEventListener("abort", abort, { once: true });
        this.jobs.push(job);
        void this.next();
      });
  }

  /** Takes a job off the list, answers it, and goes on with the next. One still running in the Worker can only be ended with it. */
  private settle(job: Job, answer: () => void): void {
    this.jobs = this.jobs.filter((j) => j !== job);
    if (this.running === job) {
      if (this.posted) this.end();
      this.running = null;
      this.posted = false;
    }
    answer();
    void this.next();
  }

  private async next(): Promise<void> {
    const job = this.jobs[0];
    if (this.running || !job) return;
    this.running = job;
    try {
      const worker = await (this.started ??= this.start());
      if (this.running !== job) return; // cancelled while the Worker loaded
      this.posted = true;
      worker.postMessage({ id: 1, type: job.type, instance: job.instance, params: job.params });
    } catch (e) {
      if (this.running === job) this.settle(job, () => job.reject(e as Error));
    }
  }

  /** Ends the Worker; the next solve starts a new one. */
  private end(): void {
    this.live?.worker.terminate();
    if (this.live) URL.revokeObjectURL(this.live.url);
    this.live = null;
    this.started = null;
  }

  private async start(): Promise<Worker> {
    try {
      const [js, wasm] = await Promise.all([this.assets.bytes("solver/worker.js"), this.assets.bytes("solver/packingsolver.wasm")]);
      const module = await WebAssembly.compile(wasm);
      // the URL stays valid while the Worker lives: WebKit may still be loading it after `new Worker`
      const url = URL.createObjectURL(new Blob([js], { type: "text/javascript" }));
      const worker = new Worker(url);
      this.live = { worker, url };
      worker.onmessage = (e: MessageEvent) => {
        const job = this.running;
        if (this.live?.worker !== worker || !job) return;
        const d = e.data;
        this.posted = false; // it answered, so it's free for the next one
        this.settle(job, () => (d.ok ? job.resolve(d.result) : job.reject(new Error(`PackingSolver: ${d.error}`))));
      };
      worker.onerror = (e: ErrorEvent) => {
        e.preventDefault();
        if (this.live?.worker !== worker) return;
        const job = this.running;
        this.posted = false;
        this.end();
        if (job) this.settle(job, () => job.reject(new Error(`PackingSolver stopped: ${e.message || "error in its Worker"}`)));
      };
      worker.postMessage({ module });
      return worker;
    } catch (e) {
      this.started = null;
      throw e;
    }
  }
}
