"""Delayed display trigger for Zoe Engine.

Phase 5 separates *queueing* a verse from *displaying* it.  When a reference
passes the confidence gate the engine queues it in Zoe Studio and arms this
timer.  If the pastor keeps talking and a new reference is detected, the timer
is cancelled and restarted for the new verse.  When the line goes quiet for
``AUTO_TRIGGER_DELAY_SECONDS`` the queued verse is pushed live.

The timer runs on a daemon thread so it never keeps the process alive, and a
generation counter makes a late-firing old timer harmless.
"""

from __future__ import annotations

import logging
import threading
from typing import Callable, Optional

from config import AUTO_TRIGGER_DELAY_SECONDS
from zoe_client import trigger_display

LOGGER = logging.getLogger("zoe.trigger")


class AutoTrigger:
    """One-shot, restartable timer that pushes the latest queued verse live."""

    def __init__(
        self,
        delay: float = AUTO_TRIGGER_DELAY_SECONDS,
        trigger_sender: Optional[Callable[[], bool]] = None,
    ) -> None:
        self._delay = max(0.0, float(delay))
        self._trigger_sender = trigger_sender or trigger_display
        self._lock = threading.Lock()
        self._timer: Optional[threading.Timer] = None
        self._generation = 0
        self._pending = False
        self._settled = threading.Event()
        self._settled.set()

    @property
    def delay(self) -> float:
        return self._delay

    @property
    def pending(self) -> bool:
        with self._lock:
            return self._pending

    def arm(self) -> None:
        """(Re)start the countdown for the most recently queued verse."""
        with self._lock:
            self._generation += 1
            generation = self._generation
            if self._timer is not None:
                self._timer.cancel()
            self._pending = True
            self._settled.clear()
            timer = threading.Timer(self._delay, self._fire, args=(generation,))
            timer.daemon = True
            self._timer = timer
            timer.start()
        LOGGER.info(
            "Queued verse will auto-display in %.1f s unless a new reference arrives.",
            self._delay,
        )

    def _fire(self, generation: int) -> None:
        with self._lock:
            if generation != self._generation or not self._pending:
                # A newer reference arrived (or the queue was cleared).
                return
            self._pending = False
            self._timer = None
        try:
            LOGGER.info("Auto-display timer elapsed; pushing the queued verse live.")
            if self._trigger_sender():
                LOGGER.info("Auto-display completed.")
            else:
                LOGGER.warning("Auto-display request failed.")
        finally:
            self._settled.set()

    def trigger_now(self) -> bool:
        """Cancel the countdown and trigger immediately (tests/text mode)."""
        with self._lock:
            self._generation += 1
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            was_pending = self._pending
            self._pending = False
        if not was_pending:
            self._settled.set()
            return False
        try:
            return bool(self._trigger_sender())
        finally:
            self._settled.set()

    def cancel(self) -> None:
        """Cancel a pending auto-display without triggering it."""
        with self._lock:
            self._generation += 1
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            was_pending = self._pending
            self._pending = False
        self._settled.set()
        if was_pending:
            LOGGER.info("Auto-display cancelled; the verse stays queued for the operator.")

    def wait(self, timeout: Optional[float] = None) -> bool:
        """Block until the pending timer fires or is cancelled.

        Returns ``True`` when the timer settled, ``False`` on timeout.
        """
        return self._settled.wait(timeout)
