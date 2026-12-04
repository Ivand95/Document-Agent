"""Chat conversations that outlive the WebSocket (documents, calls and reports chats).

- service.py: the `conversations` table (title and state encrypted with CAPABILITY_SECRET_KEY) and the
  settings (per-agent limit, sleep and delete times).
- files.py: the conversations' attachments, encrypted, in a private Supabase Storage bucket.
- requirements.py: what a conversation used (models, capabilities and their versions, features); a
  reconnect needs them again.
- manager.py: conversations in memory (awake), sleeping them, waking them, deleting expired ones.
"""
