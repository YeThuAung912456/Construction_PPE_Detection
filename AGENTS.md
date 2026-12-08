# Testing, logs, and documentation

- Include a repeatable verification step for every code change. Test the affected component independently and verify the normal application flow when the change crosses component boundaries.
- Add or update a Markdown guide with prerequisites, exact test commands, expected results, and the commands or locations for inspecting failures by component.
- Make failures identifiable in logs. Include the component, operation, and actionable error details without exposing credentials. Reuse existing logging conventions.
- Run the documented checks before reporting a change complete. If a check is blocked, report the specific blocker and the verification still pending.
