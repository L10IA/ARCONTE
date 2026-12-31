# 2. Create and organize a project

To start working with a folder, just open the **chat**, click **Add a project** in the project menu and confirm the folder and name. In **Organize projects** you can hide several at once, bring them back, rename them and pin the ones you use most. Hiding deletes nothing. You can leave the organizing for later.

## Find your project

In **Projects**, click **Search projects**. Search by name or folder. If two projects called Store show up, check the path before you choose. Select **Favorite** to keep it close at hand. You can also filter by **Recent**, **Favorites** or **By organization**.

Open **Agent activity** to review jobs and the actions that need your decision. If an assignment is pending, **Review assignment in chat** takes you to its proposals.

## Group projects

Click **Organize projects** or open **Organization** from the menu. Open the Store record, choose **Create organization**, type “Amber Studio” and click **Save item**. Check that the preview says Amber Studio will include Store, then confirm with **Link item**. You'll be able to move from one record to the other. The files stay in their folder.

## What you can organize today

In **Organization**, click **See an example with all five types** to explore the options without creating records.

- An **organization** groups projects. A project can belong to several organizations.
- **Product:** groups one or more related projects.
- **Project:** represents an initiative or delivery and can contain repositories and workspaces.
- **Repository:** points to a local folder by absolute path, or to an HTTPS address with no embedded credentials.
- **Workspace:** records a specific working copy or folder linked to a project or repository.

## Create, search and link items

1. Click **New item**, choose the type and enter the name. For a repository or workspace, you can enter its location. Click **Save item**.
2. **Filter and search:** use the type filters or the search box to find any item quickly. Select the checkbox to show archived items when you need to recover one.
3. To add a project to an organization or product, select the group. Choose the project in **Add related item** and click **Link item**. In a project's details, you can link its repositories and workspaces.
4. **Edit conflict protection:** if a record changed since you opened it, ARCONTE keeps your draft safe and asks you to refresh the list before overwriting.
5. **Linked tasks and direct jump:** in the details you can see the tasks tied to the context and its descendants, add quick references, or open the project directly in **Agent projects**.
6. **Archive and restore:** you can archive items that are no longer active without losing their history or relationships, and restore them before editing them again.

## Remove a project

1. In **Agent projects**, choose the project, click **Remove project** and confirm.
2. ARCONTE stops showing it and archives it in **Organization**. Its folder and files stay on your computer. If it has work in progress or queued, wait for that to finish or cancel it first.
3. Automatic migration won't add it back, or any of the folders inside it. To recover it along with its conversations, click **New project** and choose the same folder.

## Current scope and partial or pending features

According to the [requirements traceability](../../plans/requirements-traceability.md):

- **Organization catalog:** creating items, shared relationships, archiving, restoring and reopening work today on local SQLite storage.
- **Extended task planning (`E3-2`, partial):** although SQLite recovers runs and prevents duplicate events, tasks don't yet fully include fields for acceptance criteria, priority, owner and dependencies between tasks.
- **Pilot with three real, authorized projects (`MVP C1` / `E2-8`, partial):** current automated validation uses synthetic folders and histories; the qualification run on three real, authorized projects still has to be documented.

---

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
