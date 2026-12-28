# ARCONTE Desktop manual · 9 walkthroughs

This manual covers the nine everyday walkthroughs in **ARCONTE Desktop** (§1.2 and §11), none of which require the terminal. Each guide states plainly what you can do today from the graphical interface and which features are still partial or pending, based on the [requirements traceability](../../plans/requirements-traceability.md).

## Walkthroughs

| # | Walkthrough | What works in the interface today | Technical reference |
| --- | --- | --- | --- |
| 1 | [Install ARCONTE and open it for the first time](01-install-and-first-launch.md) | **Partial.** Per-user installer, data kept on update, 6-step tour, sessions, Appearance, ARCONTE Bar and local tasks. | [onboarding.spec.ts](../../../tests/e2e/onboarding.spec.ts) |
| 2 | [Create and organize a project](02-organize-projects.md) | **Working in the catalog.** Organizations, products, projects, repositories, workspaces, compatible relationships, archiving and restoring in SQLite. | [organization.spec.ts](../../../tests/e2e/organization.spec.ts) |
| 3 | [Import histories and pick up a conversation](03-memory-and-histories.md) | **Partial.** Source selection, read-only incremental import, search with citations, decisions and manual reassignment. | [context-memory.test.ts](../../../tests/integration/context-memory.test.ts) |
| 4 | [Assign work, review permissions and resume a task](04-assignments-permissions-and-tasks.md) | **Partial.** Direct Chat with client and model selection, permissions, thread recovery and Side chat with SHA-256. | [acp-ux.spec.ts](../../../tests/e2e/acp-ux.spec.ts) |
| 5 | [Open a result, edit it and go back to an earlier version](05-edit-and-version-deliverables.md) | **Working for text, Markdown, JSON and YAML.** Project editor, snapshots, drift, restore, Focus view and artifact log. | [workflow-studio-and-deliverables.test.ts](../../../tests/integration/workflow-studio-and-deliverables.test.ts) |
| 6 | [Review a delivery and resolve a QA failure](06-review-and-resolve-qa.md) | **Partial.** QA plan, blocking when a required criterion is skipped, evidence, disagreements, collaboration inbox and points per task. | [qa-factory-and-queue.test.ts](../../../tests/integration/qa-factory-and-queue.test.ts) |
| 7 | [Adapt an external tool with FORJA](07-capabilities-in-forja.md) | **Partial.** Adaptation brief, review by an agent, isolated tests and activation of compatible capabilities. Includes PDF and images. | [forge-and-memory.spec.ts](../../../tests/e2e/forge-and-memory.spec.ts) |
| 8 | [Build a prototype in LIENZO and review coordinated deliveries](08-flows-and-coordinated-deliveries.md) | **Partial.** DAG and EGM templates with manual progress, impact map, LIENZO/Design studio and SHA-256 consistency across repositories. | [egm-workflow.spec.ts](../../../tests/e2e/egm-workflow.spec.ts) |
| 9 | [Monitor work, get an alert and arm or cancel shutdown](09-monitoring-alerts-and-shutdown.md) | **Partial.** Settings, encrypted backups, support bundle, on-demand monitoring, inbox and shutdown with draining from the window or system tray. | [arconte-hub-and-power.test.ts](../../../tests/integration/arconte-hub-and-power.test.ts) |

Also available · [Build and test a text plugin](10-text-plugins.md).

## In-app help

Open **Help** in the top bar to see the steps and shortcuts for the current view. Use **See another section** to switch topics, or expand **See the 9 quick guides** to read their summaries. Click **Close** or press **Escape** to get back to work.
