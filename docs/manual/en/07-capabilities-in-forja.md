# 7. Adapt external tools in FORJA

## Create a tool for the chat

1. Open **FORJA** and use **What tool do you need?** to say what you want to achieve. If you already have something similar, it appears below.
2. Choose the project and click **Create it with an agent**. Check what will be sent, ask for the draft and apply the changes you want. With **I'll write it** you write it by hand, with no agent.
3. Correct the name, what it's for and the instructions. Click **Review and install**: an agent reviews the text with your permission and you confirm the installation.
4. Click **Use in chat**. The command is left written in the project's chat and you decide when to send it.

You can also type `/forja` in the chat. Everything else in this guide is under **Advanced**, on the same screen.

## Adapt an external tool

Under **Advanced**, choose **Adapt a tool**. You can start from the idea of any tool you want to use locally. Where you begin depends on what you already have.

| What do you have? | Where do you start? | What do you get? |
| --- | --- | --- |
| A tool, a repository or an idea | **Prepare adaptation** | A brief with the goal, the source and a reproducible test. |
| A PowerShell adapter | **Choose adapter and create package** | A v1 package in your project, ready to review without running the script. |
| A FORJA v1 package in your project | **Test package** | A review of the file and, if it matches the compatible example, a local CSV-to-JSON test. |
| A tool from the catalog | **Review catalog** | The option to review, test and activate the compatible version for a project. |

## Find, add and try tools in the workshop

In **What tool do you need?**, describe a task or paste a public MCP server address. Under **Advanced** there are four spaces.

| Space | What it is for |
| --- | --- |
| **For you** | Shortcuts to **Add a tool**, **Work with PDFs** and **Optimize an image**. |
| **Find tools** | Brings in a tool from outside. Select a source: **Import skills**, **Import plugins** or **Connect HTTPS server**. |
| **Library** | Brings together the tools built into FORJA, local and remote MCP servers, plugins and skills. Search by name or function, filter by type and use **Open tool**, **Manage** or **Manage server**. |
| **Consoles** | Try a tool with **Open console**. The result stays in that view and does not go to the chat. |

The box at the top only searches your library. To connect a server, paste a public HTTPS address for MCP without keys or parameters, check the destination and choose **Set up MCP connection**. Nothing is sent before that step.

With your permission, an agent can review third-party content. The review may use your quota. For a remote catalog it does not check the server's code. Only you confirm installation in ARCONTE.

Tools available in the selected scope show their command. Type `/` in chat to use them. Requests to a remote MCP server go to the server shown, and its entry states whether ARCONTE asks every time or you chose to always allow it in this profile. If you changed something outside this view, use **Refresh**.

## Practice without changing your brief

Click **Start** and open the CSV-to-JSON example. If you already have a draft, you can resume it or choose **Use CSV-to-JSON example** in **Prepare adaptation**. Check that the example proposes turning three rows into three objects. Leave anything you don't know blank, review the to-dos and click **Copy brief** if you want to keep it.

**Back to my brief** brings back your work from this session. The practice doesn't download or run tools. It also doesn't activate capabilities or share the example with an agent. In **Help** you'll find other practice exercises about the chat, tests and activation.

## Prepare an adaptation brief

You can prepare and check the brief even if you haven't chosen a project. The draft is temporary. Copy the result before you leave FORJA.

1. Enter the tool's name and the goal. For example, converting CSV tables to JSON on your computer without changing the original files.
2. Choose the source. For Git, enter the repository and the commit. For a packaged file, note its name and its hash. For a local project, use a reference name and the revision. If the material comes from someone else and isn't verified, also keep the authorship. For your own development, you can enter an internal FORJA reference.
3. Confirm the suggested ID and the adapter version. Click **Define tests and license**. Describe an input, the expected result and how to check it. For a three-row table, you could check that three objects were generated with the same values.
4. When you know the license, enter its SPDX identifier and keep the original notice. Mark it as compatible only if you've verified that and can justify it.
5. Click **Check brief locally**. Review the missing items and use **Back** to fix them. You can choose **Copy brief** even if some information is still missing.

The brief contains descriptions. FORJA doesn't clone repositories, open files, install programs or run code while you prepare it. Avoid including private paths, credentials, code or real customer data.

To edit with help from **FORJA chat**, choose a project first. Ask for a specific change, for example “Change the test to include empty rows”. Review the proposal before you apply it. The chat can change the name, the goal and the test fields. You review the source, rights and permissions yourself.

## From brief to package

Choose a project and complete the brief and the license review. Click **Choose adapter and create package**. Select a UTF-8 PowerShell `.ps1` file and save the package to a new `.json` file in the same project. You need read permission on the adapter and write permission on the destination. FORJA keeps the original. The package includes the complete code, the ID and the brief's version. Check the contents before you share it.

You can prepare a brief and a review request for other tools. If a package is marked **Review only**, FORJA doesn't have a built-in adapter for those bytes. Changing the ID, copying the version number or signing the file doesn't give it access to the runner.

From **Local package test**, click **Create CSV-to-JSON example**. Save the package in the project. Write permission is required. If you already have a package, click **Review existing package** and grant read access to that file. Both actions prepare the review without starting the test.

## Request and import verification

1. Review the version, the SHA-256 and the permissions that will be declared. If the package has external sources, review the addresses before you share them.
2. Click **Save verification request**. Choose a new name inside the project. The request contains IDs, hashes, differences and permissions. It leaves out the code, local paths and input data. For the catalog, use the button next to the SheetJS version.
3. Hand the request to whoever does the independent verification, along with the original package and the test report, through an agreed channel. For the catalog, the verifier must compare it against the version built into ARCONTE. The request doesn't certify that the tests passed.
4. Use **Import attestation** to choose the signed public JSON. Check the hashes of the package and the local adapter (`adapter.wasm`) and click **Verify and import signature**. If you have an earlier signature without the adapter, generate a new request for the local version. Only current signatures from an identity trusted by the build are accepted. Setting up run permissions doesn't make up for a missing signature.
5. If the file changes, review it again and request the matching verification. Every run requires its own permissions and authorization. A valid signature on its own doesn't activate a tool.

## What you can run

FORJA uses built-in WebAssembly adapters for the catalog's **CSV to JSON 1.0.0** conversion and **CRC-32 1.2.0** calculation. It checks the package's exact hash and requires a current signature and the project's permissions. The adapter receives only the data you chose. It works in memory with no access to other files, accounts, commands or the network. FORJA doesn't run the script included in the package or download its dependencies.

The person who verifies the package keeps their private key outside ARCONTE. Desktop checks the signature with the trusted public key included in its build. If there's no confirmed public key, the signature has expired or the content differs from what was reviewed, the run is blocked. Don't paste private keys into FORJA or the chat.

## Test a package you already have

Select **FORJA project**. If the list is empty, register the folder in **Projects**. Click **Test package** and review **What you need to test CSV to JSON**.

1. Review a FORJA v1 package (`.json`, up to 256 KiB) inside the project, or create the example. Check that **Compatible with local run** is shown. If the signature is missing, follow the verification steps.
2. In **Permissions in Settings**, choose the project and the `forja` agent. Authorize reading the chosen files. The process run permission is still required for ARCONTE to authorize the operation. The adapter has no access to the command system.
3. Prepare a UTF-8 CSV table with unique headers, comma-separated values and at least one data row. The input file and the JSON output can each be up to 64 KiB.
4. Select **Use an input file**. Click **Test reviewed package**, choose the project's CSV and confirm only if the project and the hashes match. To choose a different version, go back to **Review existing package**.

Before the test, you can enter an **Exact expected output** to compare the text, including spaces and line breaks. If you use a table with these two lines, you should get `[{"fruit":"pear","quantity":"2"}]`.

```csv
fruit,quantity
pear,2
```

You can use **Cancel test** while it runs. The conversion shows the output and leaves the CSV untouched. The result doesn't activate the package.

## Review and activate a compatible capability

Click **Review catalog**. The external catalog offers **SheetJS CRC-32** to calculate a checksum. Review its source, license, hashes and functional test. If the run permission is missing, see **Authorize in Settings** and review which project you'd be granting it to.

Choose **Test in isolation**. The local adapter must produce `CBF43926` for the text `123456789`. Once the version passes the test, you can click **Review and activate**. The approval applies only to the chosen project. In **Input text**, enter up to 8192 bytes of UTF-8 and click **Run capability**. To remove the activation from that project, use **Revert addition**.

## Use the included tools and review suggestions

**PDF composer** and **Image optimizer** have their own controls. In the corresponding tab, use **Run local tests** and review the result before you click **Approve and activate**. The chat can suggest page, format or dimension adjustments. Choose the files and destination in the tool's controls. You can merge PDFs, extract or reorder pages, and preview an image before converting it.

In **Flow and comparison templates** and **Design studio and global queue** you'll find other workspaces. At the bottom of the view you can also review suggestions from authorized projects, snooze them or mute them.

## Current scope and partial or pending features

The local check analyzes the declared provenance and license data. The code, its dependencies and how it actually behaves still need to be evaluated before an adaptation is distributed.

**Evaluation with configured runners** lets you send the request if your installation has prototype and test runners. The standard installation doesn't include them. This request uses a read-only template for Node.js 24 or later on Windows x64. It doesn't guarantee compatibility with every program.

**Independent verification and approval** applies to proposals with a signed verification. It requires a configured trusted public key and confirmation of the rollback plan. Activation of these proposals stays blocked by default.

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
