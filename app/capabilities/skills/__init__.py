"""Skills (WP13): packages of instructions and resources that teach an agent a procedure.

- package.py: reads and checks a skill package (a zip, or a folder for the built-in ones).
- service.py: versions, activation and rollback, built-in skills synced at start-up.
- runtime.py: what an agent sees (the name and description of the skills the user may use) and loading a
  skill's full instructions and files when the agent picks it.
"""
