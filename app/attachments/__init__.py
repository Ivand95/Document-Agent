"""Files a user attaches to a documents-chat conversation.

- extract.py: checks an upload (type by extension and content, size, zip limits) and turns it into text, or
  keeps an image as is.
- store.py: keeps attachments in memory for their owner, for a limited time. Nothing is written to disk or
  to the database: like the conversations themselves, attachments are gone after a restart.
- context.py: what of the attachments goes to the model for one question (all of it, or the most relevant
  parts when it is long), as untrusted data.
"""
