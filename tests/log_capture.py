"""WP16: everything logged while a block runs (every logger, DEBUG and up, tracebacks included), so a test
can check that no secret, question or returned data is written to the logs."""
import logging
from contextlib import contextmanager


class _Collector(logging.Handler):
    def __init__(self):
        super().__init__(level=logging.DEBUG)
        self.lines: list[str] = []
        self.setFormatter(logging.Formatter("%(name)s %(levelname)s %(message)s"))

    def emit(self, record):
        try:
            self.lines.append(self.format(record))
        except Exception as e:  # a record that can't be formatted is still worth seeing
            self.lines.append(f"<unformattable {record.name}: {e}>")

    @property
    def text(self) -> str:
        return "\n".join(self.lines)


@contextmanager
def captured_logs():
    root = logging.getLogger()
    collector, level = _Collector(), root.level
    root.addHandler(collector)
    root.setLevel(logging.DEBUG)
    try:
        yield collector
    finally:
        root.removeHandler(collector)
        root.setLevel(level)


def assert_nothing_leaked(testcase, collector, *secrets, audit=()):
    """None of the values in the logs, nor (when given) in the audit entries."""
    audit_text = repr(list(audit))
    for value in secrets:
        testcase.assertNotIn(value, collector.text, f"{value!r} was logged")
        testcase.assertNotIn(value, audit_text, f"{value!r} is in the audit log")
