import { appendFileSync } from "node:fs";

export default class QaProgressReporter {
  file = process.env.QA_PROGRESS_EVENTS;
  timings = new WeakMap();
  lastSteps = new WeakMap();
  active = new Set();
  fixtureState;
  probing = false;
  timer;
  total = 0;
  completed = 0;

  async probeFixture() {
    if (this.probing || !this.active.size) return;
    this.probing = true;
    const response = await fetch("http://127.0.0.1:3000/health", { signal: AbortSignal.timeout(1500) })
      .catch(() => null);
    if (this.active.size) {
      const status = response?.ok ? "ready" : "lost";
      if (status !== this.fixtureState) this.record({ event: "fixture", status, httpStatus: response?.status ?? null });
      this.fixtureState = status;
    }
    void response?.body?.cancel().catch(() => {});
    this.probing = false;
  }

  record(event) {
    const entry = { time: new Date().toISOString(), ...event };
    appendFileSync(this.file, JSON.stringify(entry) + "\n");
    if (event.event === "case-end" || event.event === "fixture") {
      const { timings: _timings, errors: _errors, ...progress } = entry;
      console.log("QA_PROGRESS " + JSON.stringify(progress));
    }
  }

  onBegin(_config, suite) {
    this.total = suite.allTests().length;
    this.record({ event: "playwright-begin", cases: suite.allTests().map(test => test.id) });
    this.timer = setInterval(() => void this.probeFixture(), 5000);
    this.timer.unref();
  }

  onTestBegin(test, result) {
    this.timings.set(result, Object.create(null));
    if (result.workerIndex >= 0) {
      this.active.add(result);
      void this.probeFixture();
    }
    this.record({ event: "case-begin", id: test.id, retry: result.retry, worker: result.workerIndex });
  }

  onStepEnd(_test, result, step) {
    // Record the step category and source position, not user-supplied input values.
    if (!step.error) this.lastSteps.set(result, {category:step.category,location:step.location});
    // Count only outermost steps so calls nested in hooks and test.step are not counted twice.
    if (step.parent) return;
    const timings = this.timings.get(result);
    if (!timings) return;
    const stage = step.category === "hook" || step.category === "test.step" ? step.title : step.category;
    const entry = timings[stage] ??= { count: 0, durationMs: 0 };
    entry.count++;
    entry.durationMs += step.duration;
  }

  onTestEnd(test, result) {
    this.active.delete(result);
    this.record({
      event: "case-end", id: test.id, retry: result.retry, worker: result.workerIndex,
      completed: ++this.completed, pending: Math.max(0,this.total-this.completed), active:this.active.size,
      status: result.status, expectedStatus: test.expectedStatus, durationMs: result.duration,
      timings: this.timings.get(result) ?? {},
      lastCompletedStep: this.lastSteps.get(result) ?? null,
      attachments: result.attachments.filter(a=>a.path).map(a=>({name:a.name,contentType:a.contentType,path:a.path})),
      errors: result.errors.map(error => error.message?.replace(/\x1b\[[0-9;]*m/g, "").split("\n")[0].slice(0, 300)),
    });
  }

  onError(error) {
    this.record({ event: "playwright-error", message: error.message?.split("\n")[0].slice(0, 300) });
  }

  onEnd(result) {
    clearInterval(this.timer);
    this.active.clear();
    this.record({ event: "playwright-end", status: result.status, durationMs: result.duration });
  }
}
