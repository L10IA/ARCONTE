# 10. Create a plugin to sort a list

Open **/plugins** in chat to remove duplicates without sharing your list with an agent. A text code v1 plugin runs a sequence of steps on your computer. Each time you run it, you choose the input and what to do with the result.

## Create and enable

1. Click **Create plugin** and choose **Text code v1 · Runs locally** under **Plugin type**.
2. Enter `Sort` as the name and `Clean and sort lines` as the description.
3. Use the built-in example or paste the following list in **JSON code**.

```json
["trim-lines", "nonempty-lines", "unique-lines", "sort-lines"]
```

4. Configure the scope for the project where you need it. Chat without a project requires global scope.
5. Click **Install plugin**. Check what you will share with the reviewing agent. This review needs your permission and may use quota. If the agent reports low risk, decide whether to apply the changes. A favorable review can still miss deceptive transformations.
6. Open **View code** in the library and check each step. The saved copy starts disabled. Click **Turn on plugin** when ready.

## Try it without sending

Open `/sort` in the chosen project. If the name is taken, use the suffix shown in the menu. Enter three lines containing `pear`, `mango` and `pear`. Click **Run on this device**. The preview should show `mango` and `pear` once each, in that order.

**Close** keeps your previous draft. **Insert into draft** puts the reviewed text and command name in the composer. Sending the draft to an agent is a separate decision. You can disable or remove the plugin in the library. Editing, updating or restoring a different version requires a fresh review and activation.

## Import a folder

Save this UTF-8 file as `plugin.json` in an empty folder. Choose the folder under **Import plugins → Add folder**, review the code and select the plugin.

```json
{
  "name": "Sort",
  "description": "Clean and sort lines",
  "version": "1.0.0",
  "arconteTextV1": ["trim-lines", "nonempty-lines", "unique-lines", "sort-lines"]
}
```

ARCONTE runs only the reviewed copy. To use changes made to the original, choose **Review updates**.

## Supported steps

| Code | Effect |
| --- | --- |
| `"trim"`, `"trim-lines"` | Strip whitespace from both ends of the text or each line. |
| `"lower"`, `"upper"` | Convert to lowercase or uppercase. |
| `"nonempty-lines"` | Drop blank and whitespace-only lines. |
| `"unique-lines"` | Keep the first occurrence of each exact line. |
| `"sort-lines"` | Sort by UTF-16 code units. Case and accents affect the order. |
| `["replace", "yesterday", "today"]` | Replace all literal matches. The search string must have at least one character. |
| `["prepend", "Start "]`, `["append", "."]` | Add text at the beginning or end of the result. |

## Current scope and limitations

The plugin only processes text entered for that command. ARCONTE keeps the program out of automatic agent context. Local execution has no access to files, networks or processes. JavaScript, executables, external calls and regular expressions are unsupported. Avoid sensitive data. ARCONTE blocks potential private data in the input or result and mentions that could turn into assignments.

Use 1 to 16 steps, up to 8192 characters of code, 128 per literal, and 4000 for the input or result of each step. Characters are counted as UTF-16 code units. Use visible characters instead of Unicode escapes. The interpreter checks its 50 ms budget before and after each step and discards the result if it runs over.

[Back to the manual](README.md)
