import type { IssuesSetup, ProjectSetup } from "@/protocol";

/** How a project's faults are handled before anyone has said: off, and by hand once on. */
export function defaultIssuesSetup(): IssuesSetup {
  return { enabled: false, mode: "manual", github: true, label: "app-report", logs: [], fixer: null, daily_cap: 5, digest_hours: 24, close_on_merge: true, last_digest_at: null };
}

/** How a project's team is run before anyone has said: the balanced limits, no memory, no check. */
export function defaultProjectSetup(done: boolean): ProjectSetup {
  return {
    main_thread: null,
    orchestrator_effort: null,
    memory: null,
    usage: { preset: "balanced", helpers_at_once: 2, model_choice: "cheapest", slow_at_percent: 80 },
    check_command: null,
    app_kind: null,
    run_command: null,
    done,
    issues: defaultIssuesSetup(),
    notify: "all",
    plans: "hands_off",
    helper_loads: { plugins: false, connectors: false, skills: false },
    reviewer: null,
  };
}
