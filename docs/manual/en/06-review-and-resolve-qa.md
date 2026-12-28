# 6. Review a delivery and resolve a QA failure

This walkthrough describes how to manage quality plans, record verifiable evidence, resolve disagreements between positions and approve exact versions from the ARCONTE Desktop graphical interface.

## Find deliverables and check files

1. In **Projects → Production and quality**, expand **Project assets**. Search for deliverables or mockups by name or status. Use **Refresh summary** if you changed a document.
2. In **Quality and restore → Registered files**, you can search the copies by name, type or SHA-256 hash. The inventory only covers what has been registered. To add a copy, enter its path relative to the project, choose the type and click **Register file**.
3. **Verify integrity** compares the copy with its hash. Before you delete a record, check the project and the name. The original file is kept. If no other record uses the copy, the copy is deleted.
4. To review files from several projects, go to **FORJA → Design studio and global queue → Registered files**. Cleanup of unregistered copies only appears when you select **All projects and no project**. It affects every project and can't be undone. You can cancel in the confirmation dialog.

## QA plan and required criteria

In **Projects**, open **Production and quality** and select the **Quality and restore** tab:

1. **Create or review the QA plan:** define the verification goal and add the acceptance criteria with their checking method.
2. **Record evidence per criterion:** select the plan and the criterion, then enter the run ID, the snapshot, the result (`passed`, `failed`, `blocked`, `skipped`, `flaky` or `inconclusive`), the check you performed and a verifiable excerpt of the result.
3. **Automatic block on skipped items (`MVP C10`):** if a required test or criterion is marked as skipped, ARCONTE blocks acceptance of the plan until there is a passing run.

## Disagreements, collaboration inbox and restore points

- **Record and resolve disagreements:** when two agents or reviewers hold opposing claims about a deliverable, record both positions and resolve the disagreement by stating the verified run and the evidence that backs it.
- **Collaboration inbox (`Collaboration and decisions`):** open the archived evidence, verify there's no drift or byte loss compared with the expected version (`F2`) and seal only the exact version you reviewed.
- **Restore points per task:** create local backup points before you apply major changes, and restore local files by comparing their hashes when you need to go back.
- **Evaluation and work queue:** in the same view you can look at evaluation sets kept separate from development, versioned rubrics (`E5-5`) and the prioritized work queue.

## Current scope and partial or pending features

According to the [requirements traceability](../../plans/requirements-traceability.md):

- **Automatic QA plan runner (`E5-1`, partial):** results and evidence excerpts are currently recorded from the run or the review flow; an integrated automatic runner that produces runs directly from the plan and validates that they're current is still missing.
- **QA session with specialists and automatic reproduction (`E5-2`, not implemented):** there's no automated QA session yet that reproduces a failure with specialist reviewers.
- **Automatic repair and rerun with a cycle limit (`E5-3`, not implemented):** automatically linking a failure to a repair task, rerunning what's affected and limiting it to two cycles is still missing.
- **Lab profiles (`E5-4`, partial) and evaluations with real models (`E5-5` / `E5-6`, tested with test doubles):** static contrast and accessibility checks exist in Design, but the eight complete profiles still need to be proven and live comparisons still need to be run with active accounts.

---

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
