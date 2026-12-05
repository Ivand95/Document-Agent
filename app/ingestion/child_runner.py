"""Run a blocking job in a killable child process, with an idle timeout.

Docling/Whisper calls are blocking and cannot be stopped from a thread, so the
work runs in a `spawn` child that the parent can terminate when it goes silent.
"""
import multiprocessing
from typing import Callable, Iterator

_TERMINATE_GRACE_SECONDS = 5


def _child_main(conn, target: Callable, args: tuple) -> None:
    def send(*message) -> None:
        conn.send(message)

    try:
        target(send, *args)
        conn.send(("end",))
    finally:
        conn.close()


def _stop(process) -> None:
    if process.is_alive():
        process.terminate()
        process.join(_TERMINATE_GRACE_SECONDS)
    if process.is_alive():
        process.kill()
    process.join()


def run_child(target: Callable, args: tuple, idle_timeout: float) -> Iterator[tuple]:
    """Run `target(send, *args)` in a child; yield each message it sends.

    Yields ("timeout",) if the child is silent for `idle_timeout` seconds (it is
    then terminated, or killed if it ignores that), ("crashed", exitcode) if it
    exits without sending ("end",), and ("end",) last on a normal finish.
    """
    ctx = multiprocessing.get_context("spawn")
    parent_conn, child_conn = ctx.Pipe(duplex=False)
    process = ctx.Process(target=_child_main, args=(child_conn, target, args), daemon=True)
    try:
        process.start()
        child_conn.close()  # parent's copy, so the pipe reports EOF when the child dies
        while True:
            if not parent_conn.poll(idle_timeout):
                _stop(process)
                yield ("timeout",)
                return
            try:
                message = parent_conn.recv()
            except EOFError:
                process.join(_TERMINATE_GRACE_SECONDS)  # a child may close its pipe and keep running
                if process.is_alive():
                    _stop(process)
                yield ("crashed", process.exitcode)
                return
            yield message
            if message == ("end",):
                return
    finally:
        _stop(process)
        parent_conn.close()
        if not child_conn.closed:
            child_conn.close()
        process.close()
