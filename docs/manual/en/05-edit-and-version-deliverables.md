# 5. Open a result, edit it and go back to an earlier version

This walkthrough shows how to edit text deliverables, inspect differences, restore earlier versions and review files safely in **Focus view**.

## Project editor and managing deliverables

In **Projects**, open the active project's **Production and quality** section:

1. **Project editor:**
   - Open plain text, Markdown, JSON or YAML files inside the project folder.
   - Search for text, validate JSON and YAML syntax before saving and review the diff against the version on disk.
   - Every save keeps history and detects whether the file changed outside ARCONTE before overwriting it.
2. **Deliverables:**
   - Create versioned snapshots of your text deliverables and check their provenance.
   - If the file was changed outside ARCONTE (drift), ARCONTE warns you before you seal or accept the delivery.
   - You can restore an earlier version at any time without losing track of previous versions.
   - Where applicable, it records the ID and result in the associated metric (`F4`), which is kept when you reopen.
3. **Shared artifact log (`E4-9`):** from **Quality and restore** you can look up and index large artifacts by their **SHA-256** hash to reference them without duplicating them.

## Review a document in Focus view

From a task's results in **Projects**, you can open a text file in **Focus view**:

- The protected surface is shown with an **orange frame** in read-only mode to prevent accidental edits while you review.
- If a guided reading or guided control is active, press `Escape`, use the **Take control** button or click outside the guided surface to pause it and take back control right away.

## Current scope and partial or pending features

According to the [requirements traceability](../../plans/requirements-traceability.md):

- **Native PDF viewer (`E4-3`, not implemented):** FORJA currently works on PDF pages (compose, extract and reorder), but a dedicated viewer with search and annotations is still missing.
- **Mediated terminal (`E4-5`, not implemented) and runtime code execution (`E4-7`, not implemented):** there's no integrated terminal with process supervision yet, and no mediated execution from the editor.
- **Office documents (`E4-8`, not implemented):** adapters to open, modify and save Office documents with declared fidelity are still missing.
- **Complete isolated HTML preview (`E4-4`, partial) and control of other desktop apps in Focus view (`E4-6`, partial):** hash-based visual annotations exist in Design studio, and Focus view controls its own protected surface, but the complete isolated browser with a denial test and the adapters for external apps are still missing.

---

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
