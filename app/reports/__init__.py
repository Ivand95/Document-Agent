"""Report files (WP11): the report agent's answer rendered as md, csv, xlsx, pdf, html or pptx.

document.py builds one Document from the agent's report (its Markdown, figures, and tables and charts whose
rows are read from the tool outputs, never written by the model); formats/ turns it into bytes; service.py
keeps the file, encrypted, in a private Storage bucket until it expires; generator.py ties them together and
is registered as the report agent's renderer (agents/reports/render.py).
"""
