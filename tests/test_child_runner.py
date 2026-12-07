"""The killable child-process runner. Targets live at module level so `spawn` can import them."""
import multiprocessing
import os
import sys
import time

os.environ.setdefault("APP_ENV", "test")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
sys.path.insert(0, os.path.dirname(__file__))

from ingestion.child_runner import run_child  # noqa: E402


def _talker(send, count):
    for i in range(count):
        send("item", i)


def _hang(send):
    send("start", "a")
    time.sleep(30)


def _stubborn(send):
    import signal

    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    send("start", "a")
    time.sleep(30)


def _slow_talker(send):
    for i in range(3):
        time.sleep(0.4)
        send("tick", i)


def _boom(send):
    send("start", "a")
    raise RuntimeError("boom")


def _big(send):
    send("blob", "x" * 5_000_000)


def _closes_pipe_keeps_running(send):
    send("start", "a")
    # close the pipe (send's closed-over connection) so the parent sees EOF while this process lives on
    send.__closure__[0].cell_contents.close()
    time.sleep(30)


def _no_active_children():
    deadline = time.time() + 5
    while multiprocessing.active_children() and time.time() < deadline:
        time.sleep(0.05)
    return not multiprocessing.active_children()


def test_messages_arrive_in_order_and_end():
    out = list(run_child(_talker, (3,), 10))
    assert out == [("item", 0), ("item", 1), ("item", 2), ("end",)]
    assert _no_active_children()


def test_silence_longer_than_timeout_kills_child_and_yields_timeout():
    started = time.time()
    out = list(run_child(_hang, (), 0.5))
    assert time.time() - started < 5 + 3  # spawn startup included
    assert out == [("start", "a"), ("timeout",)]
    assert _no_active_children()


def test_child_ignoring_terminate_is_killed():
    out = list(run_child(_stubborn, (), 0.5))
    assert out[-1] == ("timeout",)
    assert _no_active_children()


def test_each_message_resets_the_idle_timer():
    out = list(run_child(_slow_talker, (), 0.9))
    assert out == [("tick", 0), ("tick", 1), ("tick", 2), ("end",)]


def test_child_exception_yields_crashed():
    out = list(run_child(_boom, (), 10))
    assert out[0] == ("start", "a")
    assert out[1][0] == "crashed" and out[1][1] not in (0, None)
    assert len(out) == 2
    assert _no_active_children()


def test_large_message_and_flood_do_not_deadlock():
    assert list(run_child(_big, (), 20))[0][1] == "x" * 5_000_000
    out = list(run_child(_talker, (5000,), 20))
    assert len(out) == 5001 and out[-1] == ("end",)


def test_abandoning_the_iterator_cleans_up_the_child():
    it = run_child(_hang, (), 30)
    assert next(it) == ("start", "a")
    it.close()
    assert _no_active_children()


def test_child_closing_pipe_but_running_does_not_hang_the_parent(monkeypatch):
    from ingestion import child_runner

    monkeypatch.setattr(child_runner, "_TERMINATE_GRACE_SECONDS", 1)
    start = time.time()
    messages = list(run_child(_closes_pipe_keeps_running, (), idle_timeout=10))
    assert messages[0] == ("start", "a") and messages[-1][0] == "crashed"
    assert time.time() - start < 8
    _no_active_children()
