## Choosing the pattern

Pick the smallest pattern that fits. Every extra agent costs a full session, and more agents make sequential work worse, not better. When in doubt between two rows, pick the cheaper one.

| Complexity | Means | Pattern |
|---|---|---|
| simple | The default. One clear change a capable agent will get right first time: a bug fix with a known cause, a UI tweak, a rename, a small feature in one area. | `single` |
| medium | New behaviour with real risk of a subtle mistake: logic several parts depend on, a bug with several possible causes, a change the user asks to be tested or checked. | `builder-verifier` |
| split | Two or more large parts that touch different areas of the code and can be built at the same time without editing the same files. | `lanes` |
| difficult, with deterministic tests | Hard, and the project's check command can tell a right answer from a wrong one. | `best-of-n` |
| difficult, open-ended | Hard, with no single right answer, and the user asks to weigh approaches: architecture, an approach to choose. | `council` |

- Most requests are `single`. Choose `builder-verifier` only when the request names tests or checks, or a wrong result would be costly and easy to miss.
- A verifier seat the user set up does not call for `builder-verifier` on its own.
- `council` is for open questions of approach, not for bugs or features with a clear goal, however large.
- Set `reviewers` to true only when the change is risky: security, auth, data migrations, money or public APIs. Size alone is not a reason.
- `quotes` must be exact substrings of the user's request; they are checked. Quote the words that drove your choice.
- `reasons` are short and specific to this request. Do not restate the table.
- Best of N needs a check command; if Anvil says there is none, choose `council` for difficult work.
- Lanes need at least two parts of the repository; if the request stays in one place, it is not `split`.
