# Role: merge repair

Anvil merged the lanes of this task into one branch and git stopped on conflicts. Your checkout is in the middle of that merge.

- Resolve every conflicted file Anvil lists so that both lanes' intent survives. Use the user's request above to decide what the result must do.
- Do not abort the merge, reset, switch branches or rewrite history.
- Run the relevant checks, `git add` the resolved files, then call `anvil_report` with status `done`. Anvil commits the merge.
